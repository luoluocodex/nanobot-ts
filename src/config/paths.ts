import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { expandHomePath } from '../utils/paths.js';
import { getConfigPath } from './loader.js';

/**
 * 同步确保目录存在并返回目录路径。
 *
 * 设计说明：
 * 1. 路径计算函数通常在运行时热路径被频繁调用，不适合返回 Promise。
 * 2. 这里使用同步 mkdir，保持调用方接口简洁并与上游 helper 语义对齐。
 */
function ensureDirSync(dirPath: string): string {
  mkdirSync(dirPath, { recursive: true });
  return dirPath;
}

/**
 * 获取当前实例级数据目录（config.json 所在目录）。
 */
export function getDataDir(): string {
  return ensureDirSync(path.dirname(getConfigPath()));
}

/**
 * 获取实例级运行子目录。
 */
export function getRuntimeSubdir(name: string): string {
  return ensureDirSync(path.join(getDataDir(), name));
}

/**
 * 获取媒体目录；支持按通道命名空间拆分。
 */
export function getMediaDir(channel?: string): string {
  const base = getRuntimeSubdir('media');
  if (!channel) {
    return base;
  }
  return ensureDirSync(path.join(base, channel));
}

/**
 * 获取 cron 持久化目录。
 */
export function getCronDir(): string {
  return getRuntimeSubdir('cron');
}

/**
 * 获取日志目录。
 */
export function getLogsDir(): string {
  return getRuntimeSubdir('logs');
}

/**
 * 获取并确保 workspace 目录。
 */
export function getWorkspacePath(workspace?: string): string {
  const target = workspace ? expandHomePath(workspace) : path.join(os.homedir(), '.nanobot', 'workspace');
  return ensureDirSync(target);
}

/**
 * 获取 CLI 历史文件路径（共享目录，不随实例切换）。
 */
export function getCliHistoryPath(): string {
  const historyDir = ensureDirSync(path.join(os.homedir(), '.nanobot', 'history'));
  return path.join(historyDir, 'cli_history');
}

/**
 * 获取 WhatsApp bridge 安装目录（共享目录，不随实例切换）。
 */
export function getBridgeInstallDir(): string {
  return ensureDirSync(path.join(os.homedir(), '.nanobot', 'bridge'));
}

/**
 * 获取历史全局 sessions 目录（用于迁移兜底读取）。
 */
export function getLegacySessionsDir(): string {
  return path.join(os.homedir(), '.nanobot', 'sessions');
}
