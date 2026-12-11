import * as fs from 'fs';
import * as path from 'path';

export type ClipState = 'recognizing' | 'done' | 'error';

export interface ClipRecord {
  id: string;
  text: string;
  createdAt: number;
  fileName: string;
  state: ClipState;
  error?: string;
}

const MAX_CLIPS = 30;

export class ClipStore {
  private clips: ClipRecord[] = [];
  private removedIds: string[] = [];
  private readonly clipsDir: string;
  private readonly historyPath: string;

  constructor(storagePath: string) {
    this.clipsDir = path.join(storagePath, 'clips');
    this.historyPath = path.join(storagePath, 'history.json');
  }

  get directory(): string {
    return this.clipsDir;
  }

  async load(): Promise<ClipRecord[]> {
    await fs.promises.mkdir(this.clipsDir, { recursive: true });
    try {
      const raw = await fs.promises.readFile(this.historyPath, 'utf8');
      const parsed = JSON.parse(raw) as ClipRecord[];
      this.clips = Array.isArray(parsed)
        ? parsed.filter((clip) => clip && typeof clip.id === 'string' && typeof clip.fileName === 'string')
        : [];
    } catch {
      this.clips = [];
    }
    let changed = false;
    for (const clip of this.clips) {
      if (clip.state === 'recognizing') {
        clip.state = 'error';
        clip.error = '上次识别未完成。';
        changed = true;
      }
    }
    if (changed) {
      await this.save();
    }
    return this.clips;
  }

  list(): ClipRecord[] {
    return this.clips;
  }

  get(id: string): ClipRecord | undefined {
    return this.clips.find((clip) => clip.id === id);
  }

  filePath(record: ClipRecord): string {
    return path.join(this.clipsDir, record.fileName);
  }

  async addFromFile(id: string, sourceFile: string): Promise<ClipRecord> {
    const fileName = `${id}.wav`;
    const target = path.join(this.clipsDir, fileName);
    try {
      await fs.promises.rename(sourceFile, target);
    } catch {
      await fs.promises.copyFile(sourceFile, target);
      await fs.promises.unlink(sourceFile).catch(() => undefined);
    }
    const record: ClipRecord = {
      id,
      text: '',
      createdAt: Date.now(),
      fileName,
      state: 'recognizing',
    };
    this.clips.push(record);
    const removed = await this.trim();
    await this.save();
    for (const id of removed) {
      this.removedIds.push(id);
    }
    return record;
  }

  takeRemoved(): string[] {
    const ids = this.removedIds;
    this.removedIds = [];
    return ids;
  }

  async update(id: string, patch: Partial<Pick<ClipRecord, 'text' | 'state' | 'error'>>): Promise<ClipRecord | undefined> {
    const record = this.get(id);
    if (!record) {
      return undefined;
    }
    if (patch.text !== undefined) {
      record.text = patch.text;
    }
    if (patch.state !== undefined) {
      record.state = patch.state;
    }
    if (patch.error !== undefined) {
      record.error = patch.error;
    } else if (patch.state === 'done') {
      delete record.error;
    }
    await this.save();
    return record;
  }

  async remove(id: string): Promise<void> {
    const record = this.get(id);
    if (!record) {
      return;
    }
    this.clips = this.clips.filter((clip) => clip.id !== id);
    await fs.promises.unlink(this.filePath(record)).catch(() => undefined);
    await this.save();
  }

  private async trim(): Promise<string[]> {
    const removed: string[] = [];
    while (this.clips.length > MAX_CLIPS) {
      const index = this.clips.findIndex((clip) => clip.state !== 'recognizing');
      const target = index >= 0 ? index : 0;
      const oldest = this.clips.splice(target, 1)[0];
      if (!oldest) {
        break;
      }
      removed.push(oldest.id);
      await fs.promises.unlink(this.filePath(oldest)).catch(() => undefined);
    }
    return removed;
  }

  private async save(): Promise<void> {
    await fs.promises.mkdir(this.clipsDir, { recursive: true });
    await fs.promises.writeFile(this.historyPath, JSON.stringify(this.clips), 'utf8');
  }
}
