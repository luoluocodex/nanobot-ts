import { ProxyAgent, type Dispatcher } from 'undici';

import { logWarn } from '../utils/logger.js';

const proxyDispatcherCache = new Map<string, Dispatcher>();

/**
 * 简单 JSON 请求结果。
 */
export interface JsonRequestResult {
  ok: boolean;
  status: number;
  body: unknown;
}

/**
 * 解析代理配置并复用对应的请求分发器。
 *
 * 说明：
 * 1. `undici` 的 `ProxyAgent` 可直接接入 Node 22 的 fetch 请求链路。
 * 2. 做缓存是为了避免每次请求都重复创建连接池，保持与上游长连接语义一致。
 */
export function getRequestDispatcher(proxy?: string | null): Dispatcher | undefined {
  const normalized = typeof proxy === 'string' ? proxy.trim() : '';
  if (!normalized) {
    return undefined;
  }

  const cached = proxyDispatcherCache.get(normalized);
  if (cached) {
    return cached;
  }

  const dispatcher = new ProxyAgent(normalized);
  proxyDispatcherCache.set(normalized, dispatcher);
  return dispatcher;
}

/**
 * 为 fetch 请求注入代理分发器。
 *
 * 说明：
 * 1. DOM 标准 `RequestInit` 不认识 `dispatcher`，这里通过交叉类型显式补齐。
 * 2. 未配置代理时保持原始请求参数不变，避免影响其它通道。
 */
export function withRequestDispatcher(init: RequestInit, proxy?: string | null): RequestInit & { dispatcher?: Dispatcher } {
  const dispatcher = getRequestDispatcher(proxy);
  if (!dispatcher) {
    return init as RequestInit & { dispatcher?: Dispatcher };
  }
  return {
    ...init,
    dispatcher,
  };
}

/**
 * 发送带超时控制的 JSON POST 请求。
 */
export async function postJson(options: {
  url: string;
  headers?: Record<string, string>;
  body: Record<string, unknown>;
  timeoutMs?: number;
  proxy?: string | null | undefined;
}): Promise<JsonRequestResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, options.timeoutMs ?? 10000);

  try {
    const response = await fetch(
      options.url,
      withRequestDispatcher(
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(options.headers ?? {}),
          },
          body: JSON.stringify(options.body),
          signal: controller.signal,
        },
        options.proxy,
      ),
    );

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
