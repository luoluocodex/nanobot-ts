import type { NanobotConfig } from '../config/schema.js';
import { logInfo } from '../utils/logger.js';
import type {
  ProviderConfigEntry,
  ProviderKey,
  ProviderModelOverride,
  ProviderSpec,
  ResolvedProvider,
} from './types.js';

const PROVIDER_SPECS: ProviderSpec[] = [
  {
    name: 'openrouter',
    logicalName: 'openrouter',
    providerKind: 'openrouter',
    keywords: ['openrouter'],
    isGateway: true,
    defaultApiBase: 'https://openrouter.ai/api/v1',
    detectByApiKeyPrefix: 'sk-or-',
    detectByApiBaseKeyword: 'openrouter',
    litellmPrefix: 'openrouter',
    skipPrefixes: [],
  },
  {
    name: 'aihubmix',
    logicalName: 'local_gateway',
    providerKind: 'openai_compat',
    keywords: ['aihubmix'],
    isGateway: true,
    defaultApiBase: 'https://aihubmix.com/v1',
    detectByApiBaseKeyword: 'aihubmix',
    litellmPrefix: 'openai',
    stripModelPrefix: true,
  },
  {
    name: 'dashscope',
    logicalName: 'dashscope_qwen',
    providerKind: 'openai_compat',
    keywords: ['qwen', 'dashscope'],
    defaultApiBase: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    litellmPrefix: 'dashscope',
    skipPrefixes: ['dashscope/', 'openrouter/'],
  },
  {
    name: 'vllm',
    logicalName: 'vllm',
    providerKind: 'openai_compat',
    keywords: ['vllm'],
    isLocal: true,
    defaultApiBase: 'http://localhost:8000/v1',
    litellmPrefix: 'hosted_vllm',
  },
  {
    name: 'openai',
    logicalName: 'openai',
    providerKind: 'openai_compat',
    keywords: ['gpt', 'openai'],
  },
  {
    name: 'anthropic',
    logicalName: 'anthropic',
    providerKind: 'anthropic',
    keywords: ['claude', 'anthropic'],
  },
  {
    name: 'volcengine',
    logicalName: 'volcengine',
    providerKind: 'volcengine',
    keywords: ['doubao', 'volcengine', 'ark'],
    defaultApiBase: 'https://ark.cn-beijing.volces.com/api/v3',
    // 官方建议优先使用合理 token 上限；这里保留保守值，避免默认超限直接 400。
    modelOverrides: [{ pattern: 'doubao', overrides: { max_tokens: 4096 } }],
  },
  {
    name: 'deepseek',
    logicalName: 'deepseek',
    providerKind: 'openai_compat',
    keywords: ['deepseek'],
    litellmPrefix: 'deepseek',
    skipPrefixes: ['deepseek/'],
  },
  {
    name: 'gemini',
    logicalName: 'gemini',
    providerKind: 'gemini_vertex',
    keywords: ['gemini'],
  },
  {
    name: 'moonshot',
    logicalName: 'moonshot',
    providerKind: 'openai_compat',
    keywords: ['moonshot', 'kimi'],
    defaultApiBase: 'https://api.moonshot.ai/v1',
    litellmPrefix: 'moonshot',
    skipPrefixes: ['moonshot/', 'openrouter/'],
    modelOverrides: [{ pattern: 'kimi-k2.5', overrides: { temperature: 1.0 } }],
  },
  {
    name: 'zhipu',
    logicalName: 'zhipu',
    providerKind: 'openai_compat',
    keywords: ['zhipu', 'glm', 'zai'],
    litellmPrefix: 'zai',
    skipPrefixes: ['zhipu/', 'zai/', 'openrouter/', 'hosted_vllm/'],
  },
  {
    name: 'groq',
    logicalName: 'groq',
    providerKind: 'openai_compat',
    keywords: ['groq'],
    litellmPrefix: 'groq',
    skipPrefixes: ['groq/'],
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

function normalizeBaseURL(baseURL: string | undefined): string | undefined {
  if (!baseURL) {
    return undefined;
  }
  const normalized = baseURL.trim().replace(/\/$/, '');
  return normalized || undefined;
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

function getProviderEntry(config: NanobotConfig, key: ProviderKey): ProviderConfigEntry | undefined {
  const entry = config.providers[key] as ProviderConfigEntry | undefined;
  if (key !== 'volcengine') {
    return entry;
  }

  // 兼容历史 `providers.doubao`，并优先使用新字段 `providers.volcengine`。
  if (isConfiguredProvider(entry)) {
    return entry;
  }
  return config.providers.doubao as ProviderConfigEntry | undefined;
}

function normalizeModelForKind(spec: ProviderSpec, model: string): string {
  if (spec.providerKind === 'openrouter') {
    return model.replace(/^openrouter\//, '');
  }
  if (spec.providerKind === 'anthropic') {
    return model.replace(/^anthropic\//, '');
  }
  if (spec.providerKind === 'gemini_vertex') {
    return model.replace(/^gemini\//, '');
  }
  return applyLitellmModelRules(spec, model);
}

function applyLitellmModelRules(spec: ProviderSpec, model: string): string {
  let result = model;
  if (spec.stripModelPrefix) {
    result = result.split('/').pop() ?? result;
  }

  const litellmPrefix = spec.litellmPrefix ?? '';
  if (!litellmPrefix) {
    return result;
  }

  const skipPrefixes = spec.skipPrefixes ?? [];
  if (result.startsWith(`${litellmPrefix}/`) || skipPrefixes.some((prefix) => result.startsWith(prefix))) {
    return result;
  }

  return `${litellmPrefix}/${result}`;
}

function resolveModelOverrides(spec: ProviderSpec, model: string): Record<string, unknown> {
  const overrides = spec.modelOverrides ?? [];
  const loweredModel = model.toLowerCase();

  for (const override of overrides) {
    if (matchesModelOverride(override, loweredModel)) {
      return { ...override.overrides };
    }
  }

  return {};
}

function matchesModelOverride(override: ProviderModelOverride, loweredModel: string): boolean {
  return loweredModel.includes(override.pattern.toLowerCase());
}

/**
 * Provider 解析器：将配置与模型解析为可直接调用的连接参数。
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

  private toResolvedProvider(
    spec: ProviderSpec,
    entry: ProviderConfigEntry,
    model: string,
    source: ResolvedProvider['source'],
    logicalName = spec.logicalName,
  ): ResolvedProvider {
    const resolvedModel = normalizeModelForKind(spec, model);
    const modelOverrides = resolveModelOverrides(spec, resolvedModel);
    const baseURL = normalizeBaseURL(entry.apiBase ?? spec.defaultApiBase);

    const settings: Record<string, unknown> = {
      ...entry,
      extraHeaders: entry.extraHeaders ?? {},
    };

    if (spec.name === 'gemini') {
      settings.project = typeof entry.project === 'string' ? entry.project : '';
      settings.location =
        typeof entry.location === 'string' && entry.location.trim().length > 0
          ? entry.location
          : 'us-central1';
    }

    const resolved: ResolvedProvider = {
      name: spec.name,
      logicalName,
      model,
      resolvedModel,
      apiKey: entry.apiKey,
      headers: buildHeaders(entry),
      configKey: spec.name,
      source,
      providerKind: spec.providerKind,
      modelOverrides,
      settings,
    };

    if (baseURL) {
      resolved.baseURL = baseURL;
    }

    return resolved;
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
        return this.toResolvedProvider(spec, entry, model, 'gateway_detect');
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

      return this.toResolvedProvider(spec, entry, model, 'local_gateway', 'local_gateway');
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
      return this.toResolvedProvider(spec, entry, model, 'model_match');
    }

    return null;
  }

  private resolveFallback(model: string): ResolvedProvider | null {
    const priority: ProviderKey[] = [
      'openrouter',
      'dashscope',
      'vllm',
      'volcengine',
      'openai',
      'anthropic',
      'gemini',
    ];

    for (const key of priority) {
      const spec = PROVIDER_SPECS.find((item) => item.name === key);
      if (!spec) {
        continue;
      }

      const entry = getProviderEntry(this.config, key);
      if (!isConfiguredProvider(entry)) {
        continue;
      }

      return this.toResolvedProvider(spec, entry, model, 'fallback');
    }

    for (const spec of PROVIDER_SPECS) {
      const entry = getProviderEntry(this.config, spec.name);
      if (!isConfiguredProvider(entry)) {
        continue;
      }
      return this.toResolvedProvider(spec, entry, model, 'fallback');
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
