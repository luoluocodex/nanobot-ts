import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { logWarn } from '../utils/logger.js';

/**
 * 语音转写参数。
 */
export interface AudioTranscriptionOptions {
  filePath: string;
  apiKey: string;
  model?: string;
  endpoint?: string;
}

/**
 * 调用 Groq OpenAI-compatible 音频转写接口。
 */
export async function transcribeAudio(options: AudioTranscriptionOptions): Promise<string | null> {
  const apiKey = options.apiKey.trim();
  if (!apiKey) {
    return null;
  }

  const endpoint = options.endpoint ?? 'https://api.groq.com/openai/v1/audio/transcriptions';
  const model = options.model ?? 'whisper-large-v3-turbo';

  try {
    const content = await readFile(options.filePath);
    const fileName = path.basename(options.filePath);
    const form = new FormData();
    form.append('model', model);
    form.append('file', new Blob([content]), fileName);

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
      },
      body: form,
    });

    if (!response.ok) {
      return null;
    }

    const payload = (await response.json()) as { text?: unknown };
    if (typeof payload.text !== 'string') {
      return null;
    }
    const text = payload.text.trim();
    return text.length > 0 ? text : null;
  } catch (error) {
    logWarn({
      module: 'channels.transcription',
      action: 'transcribe_failed',
      errorType: error instanceof Error ? error.name : 'UnknownError',
      detail: `file=${options.filePath}`,
    });
    return null;
  }
}
