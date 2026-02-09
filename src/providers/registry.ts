import type { NanobotConfig } from '../config/schema.js';
import { logInfo } from '../utils/logger.js';
import type { ProviderConfigEntry, ProviderKey, ProviderSpec, ResolvedProvider } from './types.js';

const PROVIDER_SPECS: ProviderSpec[] = [
  {
    name: 'openrouter',
    logicalName: 'openrouter',
    keywords: ['openrouter'],
    isGateway: true,
    defaultApiBase: 'https://openrouter.ai/api/v1',
    detectByApiKeyPrefix: 'sk-or-',
    detectByApiBaseKeyword: 'openrouter',
  },
  {
    name: 'dashscope',
    logicalName: 'dashscope_qwen',
    keywords: ['qwen', 'dashscope'],
    defaultApiBase: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  },
  {
    name: 'vllm',
    logicalName: 'vllm',
    keywords: ['vllm'],
    isLocal: true,
    defaultApiBase: 'http://localhost:8000/v1',
  },
  {
    name: 'aihubmix',
    logicalName: 'local_gateway',
    keywords: ['aihubmix'],
    isGateway: true,
    defaultApiBase: 'https://aihubmix.com/v1',
    detectByApiBaseKeyword: 'aihubmix',
  },
  {
    name: 'openai',
    logicalName: 'openai',
    keywords: ['gpt', 'openai'],
  },
  {
    name: 'anthropic',
    logicalName: 'anthropic',
    keywords: ['claude', 'anthropic'],
  },
  {
    name: 'deepseek',
    logicalName: 'deepseek',
    keywords: ['deepseek'],
  },
  {
    name: 'gemini',
    logicalName: 'gemini',
    keywords: ['gemini'],
  },
  {
    name: 'moonshot',
    logicalName: 'moonshot',
    keywords: ['moonshot', 'kimi'],
  },
  {
    name: 'zhipu',
    logicalName: 'zhipu',
    keywords: ['zhipu', 'glm', 'zai'],
  },
  {
    name: 'groq',
    logicalName: 'groq',
    keywords: ['groq'],
  },
];

function isConfiguredProvider(entry: ProviderConfigEntry | undefined): entry is ProviderConfigEntry {
  return !!entry && typeof entry.apiKey === 'string' && entry.apiKey.trim().length > 0;
}

function isLocalGatewayBase(apiBase: string | null | undefined): boolean {
  if (!apiBase) {
    return false;
  }
  const lower = apiBase.toLowerCase();
  return (
    lower.includes('localhost') ||
    lower.includes('127.0.0.1') ||
    lower.includes('.local') ||
    lower.includes('0.0.0.0')
  );
}

function normalizeBaseURL(baseURL: string): string {
  return baseURL.replace(/\/$/, '');
}

function buildHeaders(entry: ProviderConfigEntry): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${entry.apiKey}`,
  };
  if (entry.extraHeaders && typeof entry.extraHeaders === 'object') {
    Object.assign(headers, entry.extraHeaders);
  }
  return headers;
}

function getProviderEntry(
  config: NanobotConfig,
  key: ProviderKey,
): ProviderConfigEntry | undefined {
  const entry = config.providers[key] as ProviderConfigEntry | undefined;
  return entry;
}

/**
 * Provider 解析器：将配置与模型解析为可直接调用 OpenAI-compatible API 的连接参数。
 */
export class ProviderRegistry {
  private readonly config: NanobotConfig;

  /**
   * 初始化 Provider 解析器。
   */
  constructor(config: NanobotConfig) {
    this.config = config;
  }

  /**
   * 返回当前默认模型。
   */
  getDefaultModel(): string {
    return this.config.agents.defaults.model;
  }

  private resolveModel(model?: string): string {
    return model ?? this.getDefaultModel();
  }

  private detectGateway(model: string): ResolvedProvider | null {
    for (const spec of PROVIDER_SPECS) {
      if (!spec.isGateway) {
        continue;
      }
      const entry = getProviderEntry(this.config, spec.name);
      if (!isConfiguredProvider(entry)) {
        continue;
      }
      const byKeyPrefix = spec.detectByApiKeyPrefix && entry.apiKey.startsWith(spec.detectByApiKeyPrefix);
      const byBaseKeyword =
        spec.detectByApiBaseKeyword &&
        typeof entry.apiBase === 'string' &&
        entry.apiBase.toLowerCase().includes(spec.detectByApiBaseKeyword);

      if (byKeyPrefix || byBaseKeyword) {
        const baseURL = normalizeBaseURL(entry.apiBase ?? spec.defaultApiBase ?? '');
        if (!baseURL) {
          continue;
        }
        return {
          name: spec.name,
          logicalName: spec.logicalName,
          model,
          apiKey: entry.apiKey,
          baseURL,
          headers: buildHeaders(entry),
          configKey: spec.name,
          source: 'gateway_detect',
        };
      }
    }
    return null;
  }

  private resolveLocalGateway(model: string): ResolvedProvider | null {
    for (const spec of PROVIDER_SPECS) {
      const entry = getProviderEntry(this.config, spec.name);
      if (!isConfiguredProvider(entry)) {
        continue;
      }
      if (!isLocalGatewayBase(entry.apiBase)) {
        continue;
      }
      return {
        name: spec.name,
        logicalName: 'local_gateway',
        model,
        apiKey: entry.apiKey,
        baseURL: normalizeBaseURL(entry.apiBase!),
        headers: buildHeaders(entry),
        configKey: spec.name,
        source: 'local_gateway',
      };
    }
    return null;
  }

  private resolveByModel(model: string): ResolvedProvider | null {
    const lower = model.toLowerCase();
    for (const spec of PROVIDER_SPECS) {
      const entry = getProviderEntry(this.config, spec.name);
      if (!isConfiguredProvider(entry)) {
        continue;
      }
      if (!spec.keywords.some((keyword) => lower.includes(keyword))) {
        continue;
      }
      const baseURL = normalizeBaseURL(entry.apiBase ?? spec.defaultApiBase ?? '');
      if (!baseURL) {
        continue;
      }
      return {
        name: spec.name,
        logicalName: spec.logicalName,
        model,
        apiKey: entry.apiKey,
        baseURL,
        headers: buildHeaders(entry),
        configKey: spec.name,
        source: 'model_match',
      };
    }
    return null;
  }

  private resolveFallback(model: string): ResolvedProvider | null {
    const priority: ProviderKey[] = ['openrouter', 'dashscope', 'vllm', 'openai'];
    for (const key of priority) {
      const entry = getProviderEntry(this.config, key);
      if (!isConfiguredProvider(entry)) {
        continue;
      }
      const spec = PROVIDER_SPECS.find((item) => item.name === key);
      if (!spec) {
        continue;
      }
      const baseURL = normalizeBaseURL(entry.apiBase ?? spec.defaultApiBase ?? '');
      if (!baseURL) {
        continue;
      }
      return {
        name: spec.name,
        logicalName: spec.logicalName,
        model,
        apiKey: entry.apiKey,
        baseURL,
        headers: buildHeaders(entry),
        configKey: spec.name,
        source: 'fallback',
      };
    }

    for (const spec of PROVIDER_SPECS) {
      const entry = getProviderEntry(this.config, spec.name);
      if (!isConfiguredProvider(entry)) {
        continue;
      }
      const baseURL = normalizeBaseURL(entry.apiBase ?? spec.defaultApiBase ?? '');
      if (!baseURL) {
        continue;
      }
      return {
        name: spec.name,
        logicalName: spec.logicalName,
        model,
        apiKey: entry.apiKey,
        baseURL,
        headers: buildHeaders(entry),
        configKey: spec.name,
        source: 'fallback',
      };
    }

    return null;
  }

  /**
   * 解析并返回可调用配置。
   */
  resolve(model?: string): ResolvedProvider | null {
    const resolvedModel = this.resolveModel(model);

    const localGateway = this.resolveLocalGateway(resolvedModel);
    if (localGateway) {
      logInfo({
        module: 'providers.registry',
        action: 'resolve_provider',
        detail: `name=${localGateway.name} source=${localGateway.source}`,
      });
      return localGateway;
    }

    const gateway = this.detectGateway(resolvedModel);
    if (gateway) {
      logInfo({
        module: 'providers.registry',
        action: 'resolve_provider',
        detail: `name=${gateway.name} source=${gateway.source}`,
      });
      return gateway;
    }

    const byModel = this.resolveByModel(resolvedModel);
    if (byModel) {
      logInfo({
        module: 'providers.registry',
        action: 'resolve_provider',
        detail: `name=${byModel.name} source=${byModel.source}`,
      });
      return byModel;
    }

    const fallback = this.resolveFallback(resolvedModel);
    if (fallback) {
      logInfo({
        module: 'providers.registry',
        action: 'resolve_provider',
        detail: `name=${fallback.name} source=${fallback.source}`,
      });
      return fallback;
    }

    return null;
  }
}

/**
 * 便捷函数：直接从配置解析 provider。
 */
export function resolveProvider(config: NanobotConfig, model?: string): ResolvedProvider | null {
  const registry = new ProviderRegistry(config);
  return registry.resolve(model);
}
