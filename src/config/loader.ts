import { dirname } from 'node:path';

import { readUtf8File, ensureDir, pathExists, setPosixMode, writeUtf8File } from '../utils/fs.js';
import { resolveConfigPath, type PathResolveOptions } from '../utils/paths.js';
import { createDefaultConfig, parseConfig, type NanobotConfig } from './schema.js';

/**
 * 配置读取结果。
 */
export interface LoadConfigResult {
  config: NanobotConfig;
  configPath: string;
  exists: boolean;
}

/**
 * 加载配置文件；若不存在则返回默认配置。
 */
export async function loadConfig(configPath?: string, options?: PathResolveOptions): Promise<LoadConfigResult> {
  const resolvedConfigPath = resolveConfigPath(configPath, options);
  const exists = await pathExists(resolvedConfigPath);

  if (!exists) {
    return {
      config: createDefaultConfig(),
      configPath: resolvedConfigPath,
      exists: false,
    };
  }

  const raw = await readUtf8File(resolvedConfigPath);
  const parsedJson = JSON.parse(raw) as unknown;
  return {
    config: parseConfig(parsedJson),
    configPath: resolvedConfigPath,
    exists: true,
  };
}

/**
 * 保存配置文件，统一格式为 UTF-8 + 2 空格缩进。
 */
export async function saveConfig(
  config: NanobotConfig,
  configPath?: string,
  options?: PathResolveOptions,
): Promise<string> {
  const resolvedConfigPath = resolveConfigPath(configPath, options);
  await ensureDir(dirname(resolvedConfigPath));
  const content = `${JSON.stringify(config, null, 2)}\n`;
  await writeUtf8File(resolvedConfigPath, content);
  await setPosixMode(resolvedConfigPath, 0o600);
  return resolvedConfigPath;
}
