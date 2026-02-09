import { logWarn } from '../utils/logger.js';

/**
 * 简单 JSON 请求结果。
 */
export interface JsonRequestResult {
  ok: boolean;
  status: number;
  body: unknown;
}

/**
 * 发送带超时控制的 JSON POST 请求。
 */
export async function postJson(options: {
  url: string;
  headers?: Record<string, string>;
  body: Record<string, unknown>;
  timeoutMs?: number;
}): Promise<JsonRequestResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, options.timeoutMs ?? 10000);

  try {
    const response = await fetch(options.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(options.headers ?? {}),
      },
      body: JSON.stringify(options.body),
      signal: controller.signal,
    });

    let parsed: unknown;
    try {
      parsed = (await response.json()) as unknown;
    } catch {
      parsed = null;
    }

    return {
      ok: response.ok,
      status: response.status,
      body: parsed,
    };
  } catch (error) {
    logWarn({
      module: 'channels.http',
      action: 'post_json_failed',
      errorType: error instanceof Error ? error.name : 'UnknownError',
      detail: `url=${options.url}`,
    });
    return {
      ok: false,
      status: 0,
      body: {
        error: error instanceof Error ? error.message : 'unknown_error',
      },
    };
  } finally {
    clearTimeout(timer);
  }
}
