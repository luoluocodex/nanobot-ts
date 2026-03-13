import path from 'node:path';
import { readFile } from 'node:fs/promises';

import { logError, logWarn } from '../utils/logger.js';

/**
 * Groq 转写 Provider 可选参数。
 */
export interface GroqTranscriptionProviderOptions {
  apiKey?: string;
  apiUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Groq 语音转写 Provider（对齐上游 `providers/transcription.py`）。
 */
export class GroqTranscriptionProvider {
  private static readonly DEFAULT_TIMEOUT_MS = 60_000;

  private readonly apiKey: string;
  private readonly apiUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(apiKeyOrOptions?: string | GroqTranscriptionProviderOptions) {
    const options: GroqTranscriptionProviderOptions =
      typeof apiKeyOrOptions === 'string'
        ? { apiKey: apiKeyOrOptions }
        : (apiKeyOrOptions ?? {});

    this.apiKey = (options.apiKey ?? process.env.GROQ_API_KEY ?? '').trim();
    this.apiUrl = options.apiUrl ?? 'https://api.groq.com/openai/v1/audio/transcriptions';
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? GroqTranscriptionProvider.DEFAULT_TIMEOUT_MS;
  }

  /**
   * 调用 Groq OpenAI-compatible 转写接口。
   */
  async transcribe(filePath: string): Promise<string> {
    if (!this.apiKey) {
      logWarn({
        module: 'providers.transcription',
        action: 'transcription_skipped',
        detail: 'reason=missing_groq_api_key',
      });
      return '';
    }

    try {
      const content = await readFile(filePath);
      const form = new FormData();
      form.append('model', 'whisper-large-v3');
      form.append('file', new Blob([content]), path.basename(filePath));

      const response = await this.fetchImpl(this.apiUrl, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.apiKey}`,
        },
        body: form,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) {
        logWarn({
          module: 'providers.transcription',
          action: 'transcription_failed',
          errorType: `HTTP_${response.status}`,
          detail: `file=${filePath}`,
        });
        return '';
      }

      const payload = (await response.json()) as { text?: unknown };
      if (typeof payload.text !== 'string') {
        return '';
      }
      return payload.text.trim();
    } catch (error) {
      logError({
        module: 'providers.transcription',
        action: 'transcription_exception',
        errorType: error instanceof Error ? error.name : 'UnknownError',
        detail: `file=${filePath}`,
      });
      return '';
    }
  }
}
