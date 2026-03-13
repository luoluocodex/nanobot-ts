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
    name: 'custom',
    logicalName: 'custom',
    providerKind: 'openai_compat',
    keywords: [],
    defaultApiBase: 'http://localhost:8000/v1',
  },
  {
    name: 'azureOpenai',
    logicalName: 'azure_openai',
    providerKind: 'azure_openai',
    keywords: ['azure', 'azure-openai'],
  },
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
    logicalName: 'aihubmix',
    providerKind: 'openai_compat',
    keywords: ['aihubmix'],
    isGateway: true,
    defaultApiBase: 'https://aihubmix.com/v1',
    detectByApiBaseKeyword: 'aihubmix',
    litellmPrefix: 'openai',
    stripModelPrefix: true,
  },
  {
    name: 'siliconflow',
    logicalName: 'siliconflow',
    providerKind: 'openai_compat',
    keywords: ['siliconflow'],
    isGateway: true,
    defaultApiBase: 'https://api.siliconflow.cn/v1',
    detectByApiBaseKeyword: 'siliconflow',
    litellmPrefix: 'openai',
  },
  {
    name: 'volcengine',
    logicalName: 'volcengine',
    providerKind: 'volcengine',
    keywords: ['doubao', 'volcengine', 'ark'],
    defaultApiBase: 'https://ark.cn-beijing.volces.com/api/v3',
    detectByApiBaseKeyword: 'volces',
    modelOverrides: [{ pattern: 'doubao', overrides: { max_tokens: 8192 } }],
  },
  {
    name: 'volcengineCodingPlan',
    logicalName: 'volcengine_coding_plan',
    providerKind: 'volcengine',
    keywords: ['volcengine-plan'],
    defaultApiBase: 'https://ark.cn-beijing.volces.com/api/coding/v3',
  },
  {
    name: 'byteplus',
    logicalName: 'byteplus',
    providerKind: 'volcengine',
    keywords: ['byteplus'],
    defaultApiBase: 'https://ark.ap-southeast.bytepluses.com/api/v3',
    detectByApiBaseKeyword: 'bytepluses',
  },
  {
    name: 'byteplusCodingPlan',
    logicalName: 'byteplus_coding_plan',
    providerKind: 'volcengine',
    keywords: ['byteplus-plan'],
    defaultApiBase: 'https://ark.ap-southeast.bytepluses.com/api/coding/v3',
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
    name: 'ollama',
    logicalName: 'ollama',
    providerKind: 'openai_compat',
    keywords: ['ollama', 'nemotron'],
    isLocal: true,
    defaultApiBase: 'http://localhost:11434',
    litellmPrefix: 'ollama_chat',
    skipPrefixes: ['ollama/', 'ollama_chat/'],
  },
  {
    name: 'anthropic',
    logicalName: 'anthropic',
    providerKind: 'anthropic',
    keywords: ['claude', 'anthropic'],
  },
  {
    name: 'openai',
    logicalName: 'openai',
    providerKind: 'openai_compat',
    keywords: ['gpt', 'openai'],
  },
  {
    name: 'openaiCodex',
    logicalName: 'openai_codex',
    providerKind: 'openai_codex',
    keywords: ['openai-codex', 'openai_codex'],
    defaultApiBase: 'https://chatgpt.com/backend-api',
    detectByApiBaseKeyword: 'codex',
    isOAuth: true,
  },
  {
    name: 'githubCopilot',
    logicalName: 'github_copilot',
    providerKind: 'openai_compat',
    keywords: ['github_copilot', 'copilot'],
    litellmPrefix: 'github_copilot',
    skipPrefixes: ['github_copilot/'],
    isOAuth: true,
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
    name: 'minimax',
    logicalName: 'minimax',
    providerKind: 'openai_compat',
    keywords: ['minimax'],
    defaultApiBase: 'https://api.minimax.chat/v1',
    litellmPrefix: 'openai',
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

function isConfiguredProvider(entry: ProviderConfigEntry | undefined, spec?: ProviderSpec): entry is ProviderConfigEntry {
  if (!entry) {
    return false;
  }
  const apiKey = typeof entry.apiKey === 'string' ? entry.apiKey.trim() : '';
  const apiBase = typeof entry.apiBase === 'string' ? entry.apiBase.trim() : '';

  if (spec?.isOAuth) {
    return true;
  }
  if (spec?.name === 'custom') {
    return apiKey.length > 0 || apiBase.length > 0;
  }
  if (spec?.name === 'azureOpenai') {
    return apiKey.length > 0 && apiBase.length > 0;
  }
  if (spec?.isLocal) {
    return apiBase.length > 0;
  }
  return apiKey.length > 0;
}

function canResolveByModelSelection(
  entry: ProviderConfigEntry | undefined,
  spec: ProviderSpec,
): entry is ProviderConfigEntry {
  if (!entry) {
    return false;
  }
  if (spec.isOAuth || spec.isLocal) {
    return true;
  }
  const apiKey = typeof entry.apiKey === 'string' ? entry.apiKey.trim() : '';
  const apiBase = typeof entry.apiBase === 'string' ? entry.apiBase.trim() : '';
  if (spec.name === 'custom') {
    return apiKey.length > 0 || apiBase.length > 0;
  }
  if (spec.name === 'azureOpenai') {
    return apiKey.length > 0 && apiBase.length > 0;
  }
  return apiKey.length > 0;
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
  };
  if (typeof entry.apiKey === 'string' && entry.apiKey.trim().length > 0) {
    headers.Authorization = `Bearer ${entry.apiKey}`;
  }
  if (entry.extraHeaders && typeof entry.extraHeaders === 'object') {
    Object.assign(headers, entry.extraHeaders);
  }
  return headers;
}

function normalizeProviderToken(input: string): string {
  return input
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/-/g, '_')
    .toLowerCase();
}

function getProviderEntry(config: NanobotConfig, key: ProviderKey): ProviderConfigEntry | undefined {
  return config.providers[key] as ProviderConfigEntry | undefined;
}

function findProviderSpec(name: string): ProviderSpec | undefined {
  const normalized = normalizeProviderToken(name);
  return PROVIDER_SPECS.find(
    (spec) =>
      normalizeProviderToken(spec.name) === normalized || normalizeProviderToken(spec.logicalName) === normalized,
  );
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
  if (spec.providerKind === 'openai_codex') {
    return model.replace(/^openai[-_]codex\//, '');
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

  /**
   * 处理 `agents.defaults.provider != auto` 的强制 provider 选择。
   */
  private resolveForcedProvider(model: string): ResolvedProvider | null {
    const forced = this.config.agents.defaults.provider;
    if (forced === 'auto') {
      return null;
    }

    const spec = findProviderSpec(forced);
    if (!spec) {
      return null;
    }

    const entry = getProviderEntry(this.config, spec.name);
    if (!entry) {
      return null;
    }

    return this.toResolvedProvider(spec, entry, model, 'forced');
  }

  private resolveByExplicitPrefix(model: string): ResolvedProvider | null {
    const slashIndex = model.indexOf('/');
    if (slashIndex <= 0) {
      return null;
    }

    const prefix = normalizeProviderToken(model.slice(0, slashIndex));
    for (const spec of PROVIDER_SPECS) {
      const entry = getProviderEntry(this.config, spec.name);
      if (!canResolveByModelSelection(entry, spec)) {
        continue;
      }
      if (prefix !== normalizeProviderToken(spec.logicalName) && prefix !== normalizeProviderToken(spec.name)) {
        continue;
      }
      return this.toResolvedProvider(spec, entry, model, 'model_match');
    }

    return null;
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
      if (!isConfiguredProvider(entry, spec)) {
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
    let fallback: ResolvedProvider | null = null;
    for (const spec of PROVIDER_SPECS) {
      const entry = getProviderEntry(this.config, spec.name);
      if (!isConfiguredProvider(entry, spec)) {
        continue;
      }
      if (!isLocalGatewayBase(entry.apiBase)) {
        continue;
      }

      const apiBase = typeof entry.apiBase === 'string' ? entry.apiBase.toLowerCase() : '';
      const resolved = this.toResolvedProvider(spec, entry, model, 'local_gateway', 'local_gateway');
      // 优先选择 apiBase 明确命中 provider 关键字的本地网关，避免多个 localhost 端点时误判。
      if (spec.detectByApiBaseKeyword && apiBase.includes(spec.detectByApiBaseKeyword)) {
        return resolved;
      }
      if (!fallback) {
        fallback = resolved;
      }
    }

    return fallback;
  }

  private resolveByModel(model: string): ResolvedProvider | null {
    const lower = model.toLowerCase();
    for (const spec of PROVIDER_SPECS) {
      const entry = getProviderEntry(this.config, spec.name);
      if (!canResolveByModelSelection(entry, spec)) {
        continue;
      }
      if (spec.keywords.length === 0) {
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
      'aihubmix',
      'siliconflow',
      'dashscope',
      'vllm',
      'volcengine',
      'volcengineCodingPlan',
      'byteplus',
      'byteplusCodingPlan',
      'azureOpenai',
      'custom',
      'openai',
      'anthropic',
      'gemini',
    ];

    for (const key of priority) {
      const spec = PROVIDER_SPECS.find((item) => item.name === key);
      if (!spec) {
        continue;
      }
      if (spec.isOAuth) {
        continue;
      }

      const entry = getProviderEntry(this.config, key);
      if (!isConfiguredProvider(entry, spec)) {
        continue;
      }

      return this.toResolvedProvider(spec, entry, model, 'fallback');
    }

    for (const spec of PROVIDER_SPECS) {
      if (spec.isOAuth) {
        continue;
      }
      const entry = getProviderEntry(this.config, spec.name);
      if (!isConfiguredProvider(entry, spec)) {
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

    const forced = this.resolveForcedProvider(resolvedModel);
    if (forced) {
      logInfo({
        module: 'providers.registry',
        action: 'resolve_provider',
        detail: `name=${forced.name} source=${forced.source}`,
      });
      return forced;
    }

    const explicitPrefix = this.resolveByExplicitPrefix(resolvedModel);
    if (explicitPrefix) {
      logInfo({
        module: 'providers.registry',
        action: 'resolve_provider',
        detail: `name=${explicitPrefix.name} source=${explicitPrefix.source}`,
      });
      return explicitPrefix;
    }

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
