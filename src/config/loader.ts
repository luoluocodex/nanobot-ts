import { dirname } from 'node:path';

import { readUtf8File, ensureDir, pathExists, setPosixMode, writeUtf8File } from '../utils/fs.js';
import { resolveConfigPath, type PathResolveOptions } from '../utils/paths.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { createDefaultConfig, parseConfig, type NanobotConfig } from './schema.js';

/**
 * 配置读取结果。
 */
export interface LoadConfigResult {
  config: NanobotConfig;
  configPath: string;
  exists: boolean;
  migrated: boolean;
  fallbackToDefault: boolean;
  envOverrideCount: number;
}

let currentConfigPath: string | null = null;

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 迁移历史配置字段，保持与上游 Python 迁移策略一致。
 */
export function migrateLegacyConfig(input: unknown): { migrated: boolean; value: unknown } {
  if (!isObjectRecord(input)) {
    return { migrated: false, value: input };
  }

  const root = structuredClone(input) as Record<string, unknown>;
  let migrated = false;
  const toolsValue = root.tools;
  if (!isObjectRecord(toolsValue)) {
    return { migrated: false, value: root };
  }

  const execValue = toolsValue.exec;
  if (isObjectRecord(execValue)) {
    const execRestrict = execValue.restrictToWorkspace;
    if (typeof execRestrict === 'boolean' && toolsValue.restrictToWorkspace === undefined) {
      toolsValue.restrictToWorkspace = execRestrict;
      delete execValue.restrictToWorkspace;
      migrated = true;
    }
  }

  const webValue = toolsValue.web;
  if (isObjectRecord(webValue)) {
    if (!isObjectRecord(webValue.search)) {
      webValue.search = {};
    }
    const searchValue = webValue.search as Record<string, unknown>;

    const tavilyApiKey = webValue.tavilyApiKey;
    if (typeof tavilyApiKey === 'string' && tavilyApiKey.trim().length > 0) {
      if (searchValue.apiKey === undefined) {
        searchValue.apiKey = tavilyApiKey;
      }
      if (searchValue.provider === undefined) {
        searchValue.provider = 'tavily';
      }
      delete webValue.tavilyApiKey;
      migrated = true;
    }

    const searxngBaseUrl = webValue.searxngBaseUrl;
    if (typeof searxngBaseUrl === 'string' && searxngBaseUrl.trim().length > 0) {
      if (searchValue.baseUrl === undefined) {
        searchValue.baseUrl = searxngBaseUrl;
      }
      if (searchValue.provider === undefined) {
        searchValue.provider = 'searxng';
      }
      delete webValue.searxngBaseUrl;
      migrated = true;
    }
  }

  return { migrated, value: root };
}

function toCamelCase(input: string): string {
  const normalized = input.toLowerCase();
  const parts = normalized.split('_').filter((part) => part.length > 0);
  if (parts.length === 0) {
    return normalized;
  }
  return parts[0] + parts.slice(1).map((part) => part[0]!.toUpperCase() + part.slice(1)).join('');
}

function parseEnvValue(raw: string): unknown {
  if (raw === 'true') {
    return true;
  }
  if (raw === 'false') {
    return false;
  }
  if (raw === 'null') {
    return null;
  }
  if (raw !== '' && !Number.isNaN(Number(raw))) {
    return Number(raw);
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

/**
 * 应用 `NANOBOT__...` 环境变量覆盖，使用双下划线表示嵌套路径。
 */
export function applyEnvOverrides(input: unknown, env: NodeJS.ProcessEnv = process.env): {
  value: unknown;
  count: number;
} {
  const root: Record<string, unknown> = isObjectRecord(input) ? structuredClone(input) : {};
  let count = 0;

  for (const [envKey, envValue] of Object.entries(env)) {
    if (!envKey.startsWith('NANOBOT__') || envValue === undefined) {
      continue;
    }
    const rawSegments = envKey
      .replace(/^NANOBOT__/, '')
      .split('__')
      .map((segment) => segment.trim())
      .filter((segment) => segment.length > 0);
    if (rawSegments.length === 0) {
      continue;
    }

    const segments = rawSegments.map(toCamelCase);
    let current: Record<string, unknown> = root;
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index]!;
      const isLast = index === segments.length - 1;
      if (isLast) {
        current[segment] = parseEnvValue(envValue);
        count += 1;
        break;
      }

      const next = current[segment];
      if (!isObjectRecord(next)) {
        current[segment] = {};
      }
      current = current[segment] as Record<string, unknown>;
    }
  }

  return { value: root, count };
}

/**
 * 设置当前运行实例的配置文件路径。
 *
 * 说明：
 * 1. 用于多实例场景，确保 runtime 数据目录跟随 config 路径。
 * 2. 传入空字符串时会回退到默认路径。
 */
export function setConfigPath(configPath?: string, options?: PathResolveOptions): string {
  const resolved = resolveConfigPath(configPath, options);
  currentConfigPath = resolved;
  return resolved;
}

/**
 * 获取当前运行实例的配置文件路径。
 *
 * 说明：
 * 1. 若已通过 `loadConfig/saveConfig/setConfigPath` 设置过，则返回实例路径。
 * 2. 否则回退到默认 `~/.nanobot/config.json`。
 */
export function getConfigPath(options?: PathResolveOptions): string {
  if (currentConfigPath) {
    return currentConfigPath;
  }
  return resolveConfigPath(undefined, options);
}

/**
 * 加载配置文件；若不存在则返回默认配置。
 */
export async function loadConfig(configPath?: string, options?: PathResolveOptions): Promise<LoadConfigResult> {
  const resolvedConfigPath = setConfigPath(configPath, options);
  const exists = await pathExists(resolvedConfigPath);

  if (!exists) {
    const envApplied = applyEnvOverrides(createDefaultConfig());
    if (envApplied.count > 0) {
      logInfo({
        module: 'config.loader',
        action: 'apply_env_override',
        detail: `count=${envApplied.count}`,
      });
    }
    logInfo({
      module: 'config.loader',
      action: 'load_default_config',
      detail: `path=${resolvedConfigPath}`,
    });
    return {
      config: parseConfig(envApplied.value),
      configPath: resolvedConfigPath,
      exists: false,
      migrated: false,
      fallbackToDefault: false,
      envOverrideCount: envApplied.count,
    };
  }
  try {
    const raw = await readUtf8File(resolvedConfigPath);
    const parsedJson = JSON.parse(raw) as unknown;
    const migrated = migrateLegacyConfig(parsedJson);
    if (migrated.migrated) {
      logInfo({
        module: 'config.loader',
        action: 'migrate_legacy_config',
        detail: `path=${resolvedConfigPath}`,
      });
    }
    const envApplied = applyEnvOverrides(migrated.value);
    if (envApplied.count > 0) {
      logInfo({
        module: 'config.loader',
        action: 'apply_env_override',
        detail: `count=${envApplied.count}`,
      });
    }
    return {
      config: parseConfig(envApplied.value),
      configPath: resolvedConfigPath,
      exists: true,
      migrated: migrated.migrated,
      fallbackToDefault: false,
      envOverrideCount: envApplied.count,
    };
  } catch (error) {
    logWarn({
      module: 'config.loader',
      action: 'load_config_fallback_to_default',
      detail: `path=${resolvedConfigPath}`,
      errorType: error instanceof Error ? error.name : 'UnknownError',
    });
    const envApplied = applyEnvOverrides(createDefaultConfig());
    return {
      config: parseConfig(envApplied.value),
      configPath: resolvedConfigPath,
      exists: true,
      migrated: false,
      fallbackToDefault: true,
      envOverrideCount: envApplied.count,
    };
  }
}

/**
 * 保存配置文件，统一格式为 UTF-8 + 2 空格缩进。
 */
export async function saveConfig(
  config: NanobotConfig,
  configPath?: string,
  options?: PathResolveOptions,
): Promise<string> {
  const resolvedConfigPath = setConfigPath(configPath, options);
  await ensureDir(dirname(resolvedConfigPath));
  const content = `${JSON.stringify(config, null, 2)}\n`;
  await writeUtf8File(resolvedConfigPath, content);
  await setPosixMode(resolvedConfigPath, 0o600);
  return resolvedConfigPath;
}
