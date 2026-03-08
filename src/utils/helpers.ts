import path from 'node:path';

import {
  getDataDir as getDataDirFromConfig,
  getRuntimeSubdir,
  getWorkspacePath as getWorkspacePathFromConfig,
} from '../config/paths.js';
import { ensureDir } from './fs.js';
import {
  resolveDataDir,
  resolveSessionsDir,
  resolveWorkspacePath,
  type PathResolveOptions,
} from './paths.js';

/**
 * 获取 `~/.nanobot` 数据目录，并确保目录存在。
 */
export async function getDataPath(options?: PathResolveOptions): Promise<string> {
  if (options) {
    const dataDir = resolveDataDir(options);
    await ensureDir(dataDir);
    return dataDir;
  }
  return getDataDirFromConfig();
}

/**
 * 获取 workspace 目录，并确保目录存在。
 */
export async function getWorkspacePath(
  workspace?: string,
  options?: PathResolveOptions,
): Promise<string> {
  if (options) {
    const workspacePath = resolveWorkspacePath(workspace, options);
    await ensureDir(workspacePath);
    return workspacePath;
  }
  return getWorkspacePathFromConfig(workspace);
}

/**
 * 获取会话持久化目录，并确保目录存在。
 */
export async function getSessionsPath(options?: PathResolveOptions): Promise<string> {
  if (options) {
    const sessionsDir = resolveSessionsDir(options);
    await ensureDir(sessionsDir);
    return sessionsDir;
  }
  return getRuntimeSubdir('sessions');
}

/**
 * 获取 workspace/memory 目录，并确保目录存在。
 */
export async function getMemoryPath(
  workspace?: string,
  options?: PathResolveOptions,
): Promise<string> {
  const workspacePath = await getWorkspacePath(workspace, options);
  const memoryDir = path.join(workspacePath, 'memory');
  await ensureDir(memoryDir);
  return memoryDir;
}

/**
 * 获取 workspace/skills 目录，并确保目录存在。
 */
export async function getSkillsPath(
  workspace?: string,
  options?: PathResolveOptions,
): Promise<string> {
  const workspacePath = await getWorkspacePath(workspace, options);
  const skillsDir = path.join(workspacePath, 'skills');
  await ensureDir(skillsDir);
  return skillsDir;
}

/**
 * 获取当天日期（YYYY-MM-DD）。
 */
export function todayDate(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * 获取当前 ISO 时间戳。
 */
export function timestamp(): string {
  return new Date().toISOString();
}

/**
 * 截断字符串，并在超过长度时附加后缀。
 */
export function truncateString(input: string, maxLen = 100, suffix = '...'): string {
  if (maxLen <= suffix.length) {
    return input.slice(0, maxLen);
  }
  if (input.length <= maxLen) {
    return input;
  }
  return `${input.slice(0, maxLen - suffix.length)}${suffix}`;
}

/**
 * 将任意文本转换为可落盘的安全文件名。
 */
export function safeFilename(name: string): string {
  return name.replace(/[<>:"/\\|?*]/g, '_').trim();
}

/**
 * 解析 `channel:chatId` 会话键；格式非法时抛错。
 */
export function parseSessionKey(key: string): [string, string] {
  const parts = key.split(':', 2);
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(`Invalid session key: ${key}`);
  }
  return [parts[0], parts[1]];
}

/**
 * 安全解析会话键。
 * 若格式非法则回退到默认通道和原始 chatId。
 */
export function parseSessionKeySafe(
  key: string,
  fallbackChannel = 'cli',
): { channel: string; chatId: string } {
  try {
    const [channel, chatId] = parseSessionKey(key);
    return { channel, chatId };
  } catch {
    return { channel: fallbackChannel, chatId: key || 'default' };
  }
}

/**
 * 对齐上游工具函数：返回数据目录路径字符串（同步版）。
 * 仅用于需要纯路径计算的场景。
 */
export function getDataPathUnsafe(options?: PathResolveOptions): string {
  if (options) {
    return resolveDataDir(options);
  }
  return getDataDirFromConfig();
}
