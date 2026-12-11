import * as fs from 'fs';
import OpenCC from 'opencc-js';

export const TRANSCRIBE_URL = 'http://mac.local:4123/v1/audio/transcriptions';
export const TRANSCRIBE_MODEL = 'sensevoice';

const toSimplified = OpenCC.Converter({ from: 'twp', to: 'cn' });

export async function transcribeFile(file: string): Promise<string> {
  const bytes = await fs.promises.readFile(file);
  const body = new FormData();
  body.append('file', new Blob([bytes], { type: 'audio/wav' }), 'audio.wav');
  body.append('model', TRANSCRIBE_MODEL);

  const response = await fetch(TRANSCRIBE_URL, {
    method: 'POST',
    body,
    signal: AbortSignal.timeout(120_000),
  });
  const raw = await response.text();
  if (!response.ok) {
    throw new Error(cleanError(raw) || `识别失败 (${response.status})`);
  }
  return toSimplified(extractText(raw)).trim();
}

function extractText(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return '';
  }
  try {
    const data = JSON.parse(trimmed) as { text?: unknown };
    if (typeof data.text === 'string') {
      return data.text;
    }
  } catch {
    return trimmed;
  }
  return trimmed;
}

function cleanError(raw: string): string {
  const line = raw
    .split('\n')
    .map((item) => item.trim())
    .filter(Boolean)
    .pop();
  return line ?? '';
}
