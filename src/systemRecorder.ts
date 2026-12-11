import { ChildProcess, spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

interface RecorderCommand {
  bin: string;
  args: (file: string) => string[];
}

interface Session {
  child: ChildProcess;
  file: string;
  stderr: string;
  stopped: boolean;
}

const RECORDERS: RecorderCommand[] = [
  {
    bin: 'pw-record',
    args: (file) => ['--rate', '16000', '--channels', '1', '--format', 's16', file],
  },
  {
    bin: 'ffmpeg',
    args: (file) => ['-loglevel', 'error', '-f', 'pulse', '-i', 'default', '-ac', '1', '-ar', '16000', '-y', file],
  },
  {
    bin: 'parecord',
    args: (file) => ['--file-format=wav', '--rate=16000', '--channels=1', '--format=s16le', file],
  },
];

export class SystemRecorder {
  private session: Session | null = null;

  get isRecording(): boolean {
    return this.session !== null && !this.session.stopped;
  }

  async start(): Promise<void> {
    if (this.session && !this.session.stopped) {
      throw new Error('已经在录音。');
    }
    const command = findRecorder();
    const file = path.join(os.tmpdir(), `vsspeech-${Date.now()}.wav`);
    const child = spawn(command.bin, command.args(file), {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    const session: Session = { child, file, stderr: '', stopped: false };
    this.session = session;
    child.stderr?.on('data', (chunk: Buffer) => {
      session.stderr += chunk.toString();
      if (session.stderr.length > 4000) {
        session.stderr = session.stderr.slice(-4000);
      }
    });

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => resolve(), 250);
      child.once('error', (error) => {
        clearTimeout(timer);
        if (this.session === session) {
          this.session = null;
        }
        reject(error);
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        if (session.stopped) {
          resolve();
          return;
        }
        if (this.session === session) {
          this.session = null;
        }
        reject(new Error(session.stderr.trim() || `录音进程退出 (${code ?? '未知'})`));
      });
    });
  }

  async stop(): Promise<string> {
    const session = this.session;
    if (!session || session.stopped) {
      throw new Error('没有正在进行的录音。');
    }
    session.stopped = true;
    this.session = null;
    const { child, file } = session;
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
        }, 3000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
      child.kill('SIGINT');
      await exited;
    }
    const stat = await fs.promises.stat(file).catch(() => null);
    if (!stat || stat.size <= 44) {
      await fs.promises.unlink(file).catch(() => undefined);
      throw new Error(session.stderr.trim() || '没有录到声音。');
    }
    return file;
  }
}

function findRecorder(): RecorderCommand {
  for (const command of RECORDERS) {
    if (commandExists(command.bin)) {
      return command;
    }
  }
  throw new Error('没有找到 pw-record、ffmpeg 或 parecord，无法录音。');
}

function commandExists(bin: string): boolean {
  const result = spawnSync('which', [bin], { encoding: 'utf8' });
  return result.status === 0;
}
