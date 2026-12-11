import * as crypto from 'crypto';
import * as vscode from 'vscode';
import { ClipRecord, ClipStore } from './clips';

export interface PanelHandlers {
  onToggle(): void;
  onInsert(id: string): void;
  onDelete(id: string): void;
}

interface Inbound {
  type?: string;
  id?: string;
}

interface ClipView {
  id: string;
  text: string;
  state: ClipRecord['state'];
  error: string;
  audioUri: string;
}

export class VsSpeechViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewId = 'vsspeech.view';

  private view?: vscode.WebviewView;
  private recording = false;
  private status = '按空格开始。';

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly store: ClipStore,
    private readonly handlers: PanelHandlers
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.file(this.store.directory),
        vscode.Uri.joinPath(this.context.extensionUri, 'media'),
      ],
    };
    view.webview.html = this.html(view.webview);
    view.webview.onDidReceiveMessage((message: Inbound) => {
      if (message.type === 'ready') {
        this.postInit();
        return;
      }
      if (message.type === 'toggle') {
        this.handlers.onToggle();
        return;
      }
      if (message.type === 'insert' && message.id) {
        this.handlers.onInsert(message.id);
        return;
      }
      if (message.type === 'delete' && message.id) {
        this.handlers.onDelete(message.id);
      }
    });
    view.onDidChangeVisibility(() => {
      if (view.visible) {
        this.postInit();
      }
    });
  }

  refresh(): void {
    this.postInit();
  }

  setRecording(recording: boolean, status: string): void {
    this.recording = recording;
    this.status = status;
    this.post({ type: 'recording', recording, status });
  }

  upsert(record: ClipRecord): void {
    this.post({ type: 'upsert', clip: this.toView(record) });
  }

  remove(id: string): void {
    this.post({ type: 'remove', id });
  }

  private postInit(): void {
    this.post({
      type: 'init',
      recording: this.recording,
      status: this.status,
      clips: this.store.list().map((clip) => this.toView(clip)),
    });
  }

  private toView(record: ClipRecord): ClipView {
    const uri = this.view?.webview.asWebviewUri(vscode.Uri.file(this.store.filePath(record)));
    return {
      id: record.id,
      text: record.text,
      state: record.state,
      error: record.error ?? '',
      audioUri: uri?.toString() ?? '',
    };
  }

  private post(message: unknown): void {
    void this.view?.webview.postMessage(message);
  }

  private html(webview: vscode.Webview): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    const csp = webview.cspSource;
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${csp} 'unsafe-inline'; script-src 'nonce-${nonce}'; media-src ${csp};" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>VSSpeech</title>
<style>
  html, body {
    height: 100%;
    margin: 0;
    padding: 0;
  }
  body {
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    height: 100vh;
    overflow: hidden;
    color: var(--vscode-foreground);
    background: var(--vscode-sideBar-background);
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
  }
  body.focused #record {
    box-shadow:
      0 0 0 2px var(--vscode-sideBar-background),
      0 0 0 5px var(--vscode-focusBorder);
  }
  .status, .hint, .clip-status {
    height: 1.4em;
    line-height: 1.4em;
    margin: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .status, .hint {
    padding: 0 12px;
  }
  .hint {
    color: var(--vscode-descriptionForeground);
  }
  .list {
    flex: 1 1 auto;
    min-height: 0;
    overflow-x: hidden;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    padding: 0 12px;
  }
  .spacer {
    flex: 1 0 0;
    min-height: 0;
  }
  .clip {
    flex: 0 0 auto;
    margin-top: 10px;
    padding-top: 8px;
    border-top: 1px solid var(--vscode-widget-border, transparent);
  }
  .clip-text {
    min-height: 1.4em;
    margin: 0;
    white-space: pre-wrap;
    word-break: break-word;
    user-select: text;
  }
  .clip-text.empty {
    color: var(--vscode-descriptionForeground);
  }
  .clip-actions {
    display: flex;
    gap: 6px;
    height: 26px;
    margin: 4px 0 2px;
  }
  .bar {
    flex: 0 0 auto;
    padding: 8px 12px 12px;
  }
  button {
    font-family: inherit;
    font-size: inherit;
    color: var(--vscode-button-foreground);
    background: var(--vscode-button-background);
    border: none;
    border-radius: 2px;
    padding: 4px 10px;
    outline: none;
  }
  button:focus,
  button:focus-visible {
    outline: none;
  }
  button:disabled {
    opacity: 0.45;
  }
  button.secondary {
    color: var(--vscode-button-secondaryForeground);
    background: var(--vscode-button-secondaryBackground);
  }
  .bar button {
    width: 100%;
    height: 2em;
  }
  .clip-status {
    color: var(--vscode-descriptionForeground);
  }
</style>
</head>
<body>
  <p class="status" id="status"></p>
  <p class="hint" title="点击此页面，出现高亮后按空格开始，再按空格结束。识别这一句时可以按空格录下一句。">点击此页面，出现高亮后按空格开始，再按空格结束。识别这一句时可以按空格录下一句。</p>
  <div class="list" id="list">
    <div class="spacer"></div>
  </div>
  <div class="bar">
    <button id="record" type="button" tabindex="-1">开始录音</button>
  </div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const statusEl = document.getElementById('status');
    const listEl = document.getElementById('list');
    const recordBtn = document.getElementById('record');
    const player = document.createElement('audio');
    const cards = new Map();
    let playingId = '';

    function syncFocus() {
      document.body.classList.toggle('focused', document.hasFocus());
    }
    window.addEventListener('focus', syncFocus);
    window.addEventListener('blur', syncFocus);
    syncFocus();

    function blurControl() {
      const active = document.activeElement;
      if (active && active !== document.body) {
        active.blur();
      }
    }

    recordBtn.addEventListener('mousedown', (event) => {
      event.preventDefault();
    });
    recordBtn.addEventListener('click', () => {
      vscode.postMessage({ type: 'toggle' });
      blurControl();
    });

    window.addEventListener('keydown', (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      if (event.key === 'r' || event.key === 'R') {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) {
          replayLatest();
        }
        return;
      }
      if (event.code !== 'Space' && event.key !== ' ') {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) {
        vscode.postMessage({ type: 'toggle' });
      }
    }, true);
    window.addEventListener('keyup', (event) => {
      if (event.code === 'Space' || event.key === ' ') {
        event.preventDefault();
        event.stopPropagation();
      }
    }, true);

    player.addEventListener('ended', () => setPlaying(''));

    function setPlaying(id) {
      playingId = id;
      for (const [cardId, card] of cards) {
        card.play.textContent = cardId === id ? '停止' : '播放';
      }
    }

    function setRecording(recording, status) {
      statusEl.textContent = status || '';
      statusEl.title = status || '';
      recordBtn.textContent = recording ? '结束录音' : '开始录音';
    }

    function clipStatus(clip) {
      if (clip.state === 'recognizing') {
        return '正在识别…';
      }
      if (clip.state === 'error') {
        return clip.error || '识别失败';
      }
      return clip.text ? '已识别' : '没有识别到文字';
    }

    function upsert(clip, scroll) {
      let card = cards.get(clip.id);
      const created = !card;
      if (!card) {
        card = createCard(clip.id);
        cards.set(clip.id, card);
        listEl.appendChild(card.root);
      }
      const stick = created || listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 80;
      card.text.textContent = clip.text || (clip.state === 'recognizing' ? '正在识别…' : '');
      card.text.classList.toggle('empty', !clip.text);
      const status = clipStatus(clip);
      card.status.textContent = status;
      card.status.title = status;
      card.audioUri = clip.audioUri || '';
      card.insertBtn.disabled = !clip.text;
      if (stick && scroll) {
        listEl.scrollTop = listEl.scrollHeight;
      }
    }

    function createCard(id) {
      const root = document.createElement('article');
      root.className = 'clip';
      const text = document.createElement('p');
      text.className = 'clip-text';
      const status = document.createElement('p');
      status.className = 'clip-status';
      const actions = document.createElement('div');
      actions.className = 'clip-actions';
      const play = makeButton('播放');
      const insertBtn = makeButton('插入');
      const removeBtn = makeButton('删除');
      actions.append(play, insertBtn, removeBtn);
      root.append(text, status, actions);
      const card = { root, text, status, play, insertBtn, audioUri: '' };
      for (const el of [play, insertBtn, removeBtn]) {
        el.addEventListener('mousedown', (event) => event.preventDefault());
      }
      play.addEventListener('click', () => {
        togglePlay(id, card);
        blurControl();
      });
      insertBtn.addEventListener('click', () => {
        vscode.postMessage({ type: 'insert', id });
        blurControl();
      });
      removeBtn.addEventListener('click', () => {
        if (playingId === id) {
          player.pause();
          setPlaying('');
        }
        vscode.postMessage({ type: 'delete', id });
        blurControl();
      });
      return card;
    }

    function makeButton(label) {
      const el = document.createElement('button');
      el.type = 'button';
      el.tabIndex = -1;
      el.className = 'secondary';
      el.textContent = label;
      return el;
    }

    function togglePlay(id, card) {
      if (!card.audioUri) {
        return;
      }
      if (playingId === id) {
        player.pause();
        setPlaying('');
        return;
      }
      player.src = card.audioUri;
      const pending = player.play();
      if (pending && typeof pending.catch === 'function') {
        pending.catch(() => setPlaying(''));
      }
      setPlaying(id);
    }

    function replayLatest() {
      let latestId = '';
      let latestCard = null;
      for (const [id, card] of cards) {
        if (card.audioUri) {
          latestId = id;
          latestCard = card;
        }
      }
      if (!latestCard) {
        return;
      }
      if (playingId === latestId) {
        player.currentTime = 0;
        const pending = player.play();
        if (pending && typeof pending.catch === 'function') {
          pending.catch(() => setPlaying(''));
        }
        return;
      }
      togglePlay(latestId, latestCard);
    }

    function removeCard(id) {
      const card = cards.get(id);
      if (!card) {
        return;
      }
      if (playingId === id) {
        player.pause();
        setPlaying('');
      }
      card.root.remove();
      cards.delete(id);
    }

    function reset(clips) {
      if (playingId) {
        player.pause();
        setPlaying('');
      }
      for (const id of Array.from(cards.keys())) {
        const card = cards.get(id);
        card.root.remove();
        cards.delete(id);
      }
      for (const clip of clips) {
        upsert(clip, false);
      }
      listEl.scrollTop = listEl.scrollHeight;
    }

    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (!msg || typeof msg.type !== 'string') {
        return;
      }
      if (msg.type === 'init') {
        setRecording(!!msg.recording, msg.status || '');
        reset(Array.isArray(msg.clips) ? msg.clips : []);
        return;
      }
      if (msg.type === 'recording') {
        setRecording(!!msg.recording, msg.status || '');
        return;
      }
      if (msg.type === 'upsert' && msg.clip) {
        upsert(msg.clip, true);
        return;
      }
      if (msg.type === 'remove' && msg.id) {
        removeCard(msg.id);
      }
    });

    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
  }
}
