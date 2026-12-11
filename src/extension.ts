import * as crypto from 'crypto';
import * as vscode from 'vscode';
import { ClipRecord, ClipStore } from './clips';
import { VsSpeechViewProvider } from './panel';
import { SystemRecorder } from './systemRecorder';
import { transcribeFile } from './transcribe';

const MAX_MS = 60_000;

type Phase = 'idle' | 'starting' | 'recording' | 'stopping';

let store: ClipStore;
let recorder: SystemRecorder;
let provider: VsSpeechViewProvider;
let phase: Phase = 'idle';
let stopTimer: ReturnType<typeof setTimeout> | undefined;
let startAfterStop = false;
let recognizing = 0;
let notice = '';
let flushChain: Promise<void> = Promise.resolve();
const insertQueue: string[] = [];
const readyText = new Map<string, string>();
const dropped = new Set<string>();

export function activate(context: vscode.ExtensionContext): void {
  store = new ClipStore(context.globalStorageUri.fsPath);
  recorder = new SystemRecorder();
  provider = new VsSpeechViewProvider(context, store, {
    onToggle: () => {
      void toggle();
    },
    onInsert: (id) => {
      void insertExisting(id);
    },
    onDelete: (id) => {
      void deleteClip(id);
    },
  });

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(VsSpeechViewProvider.viewId, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand('vsspeech.open', async () => {
      await vscode.commands.executeCommand(`${VsSpeechViewProvider.viewId}.focus`);
    }),
    new vscode.Disposable(() => {
      clearTimeout(stopTimer);
      if (recorder.isRecording) {
        void recorder.stop().catch(() => undefined);
      }
    })
  );

  void store.load().then(() => provider.refresh());
}

export function deactivate(): void {
  clearTimeout(stopTimer);
}

async function toggle(): Promise<void> {
  if (phase === 'starting') {
    return;
  }
  if (phase === 'recording') {
    await finishRecording();
    return;
  }
  if (phase === 'stopping') {
    startAfterStop = true;
    return;
  }
  await beginRecording();
}

async function beginRecording(): Promise<void> {
  if (phase !== 'idle') {
    return;
  }
  notice = '';
  phase = 'starting';
  publishStatus();
  try {
    await recorder.start();
  } catch (error) {
    phase = 'idle';
    notice = errorMessage(error);
    publishStatus();
    return;
  }
  if (phase !== 'starting') {
    return;
  }
  phase = 'recording';
  publishStatus();
  stopTimer = setTimeout(() => {
    void finishRecording();
  }, MAX_MS);
}

async function finishRecording(): Promise<void> {
  if (phase !== 'recording') {
    return;
  }
  clearTimeout(stopTimer);
  stopTimer = undefined;
  phase = 'stopping';
  publishStatus();

  let source: string;
  try {
    source = await recorder.stop();
  } catch (error) {
    phase = 'idle';
    notice = errorMessage(error);
    publishStatus();
    await maybeStartQueued();
    return;
  }

  const id = crypto.randomUUID();
  let record: ClipRecord;
  try {
    record = await store.addFromFile(id, source);
  } catch (error) {
    phase = 'idle';
    notice = errorMessage(error);
    publishStatus();
    await maybeStartQueued();
    return;
  }

  insertQueue.push(id);
  recognizing += 1;
  phase = 'idle';
  for (const removedId of store.takeRemoved()) {
    provider.remove(removedId);
  }
  provider.upsert(record);
  publishStatus();
  void recognize(record);
  await maybeStartQueued();
}

async function maybeStartQueued(): Promise<void> {
  if (!startAfterStop || phase !== 'idle') {
    return;
  }
  startAfterStop = false;
  await beginRecording();
}

async function recognize(record: ClipRecord): Promise<void> {
  try {
    const text = await transcribeFile(store.filePath(record));
    if (dropped.has(record.id)) {
      return;
    }
    const updated = await store.update(record.id, { text, state: 'done' });
    if (updated) {
      provider.upsert(updated);
    }
    readyText.set(record.id, text);
  } catch (error) {
    if (dropped.has(record.id)) {
      return;
    }
    const message = errorMessage(error);
    const updated = await store.update(record.id, { state: 'error', error: message });
    if (updated) {
      provider.upsert(updated);
    }
    readyText.set(record.id, '');
  } finally {
    if (!readyText.has(record.id) && insertQueue.includes(record.id)) {
      readyText.set(record.id, '');
    }
    dropped.delete(record.id);
    recognizing = Math.max(0, recognizing - 1);
    publishStatus();
    enqueueFlush();
  }
}

function enqueueFlush(): void {
  flushChain = flushChain.then(() => flushInserts()).catch(() => undefined);
}

async function flushInserts(): Promise<void> {
  while (insertQueue.length > 0 && readyText.has(insertQueue[0])) {
    const id = insertQueue.shift();
    if (!id) {
      return;
    }
    const text = readyText.get(id) ?? '';
    readyText.delete(id);
    if (!text) {
      continue;
    }
    const inserted = await insertText(text);
    if (inserted) {
      notice = '';
    } else {
      notice = '没有打开的编辑器，文字留在列表里。';
    }
    publishStatus();
  }
}

async function insertExisting(id: string): Promise<void> {
  const record = store.get(id);
  if (!record?.text) {
    return;
  }
  const inserted = await insertText(record.text);
  notice = inserted ? '' : '没有打开的编辑器，文字留在列表里。';
  publishStatus();
}

async function insertText(text: string): Promise<boolean> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    return false;
  }
  const line = `${text.replace(/\s+$/u, '')}\n`;
  const pos = editor.selection.active;
  const ok = await editor.edit((builder) => {
    builder.insert(pos, line);
  });
  if (!ok) {
    return false;
  }
  const next = editor.document.positionAt(editor.document.offsetAt(pos) + line.length);
  editor.selection = new vscode.Selection(next, next);
  return true;
}

async function deleteClip(id: string): Promise<void> {
  dropped.add(id);
  const index = insertQueue.indexOf(id);
  if (index >= 0) {
    insertQueue.splice(index, 1);
  }
  readyText.delete(id);
  await store.remove(id);
  provider.remove(id);
  enqueueFlush();
}

function publishStatus(): void {
  if (phase === 'recording' || phase === 'starting') {
    provider.setRecording(true, '正在录音，再按空格结束。');
    return;
  }
  if (phase === 'stopping' || recognizing > 0) {
    provider.setRecording(false, '正在识别… 按空格可以录下一句。');
    return;
  }
  provider.setRecording(false, notice || '按空格开始。');
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return '录音失败。';
}
