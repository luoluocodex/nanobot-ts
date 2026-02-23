/**
 * 统一日志上下文。
 */
export interface LogContext {
  module: string;
  action: string;
  sessionId?: string;
  chatId?: string;
  requestId?: string;
  detail?: string;
  errorType?: string;
  source?: string;
}

/**
 * 将堆栈路径统一为可比较格式。
 */
function normalizeStackPath(rawPath: string): string {
  return rawPath.replace(/^file:\/\//, '').replace(/\\/g, '/');
}

/**
 * 判断是否是 logger 自身调用帧，避免把 source 误记为 logger 文件。
 */
function isLoggerFrame(pathname: string): boolean {
  return pathname.includes('/src/utils/logger.ts') || pathname.includes('/dist/utils/logger.js');
}

/**
 * 将绝对路径压缩为更易读的相对路径（优先相对 cwd）。
 */
function toDisplayPath(pathname: string): string {
  const normalizedCwd = normalizeStackPath(process.cwd());
  if (pathname.startsWith(`${normalizedCwd}/`)) {
    return pathname.slice(normalizedCwd.length + 1);
  }

  const srcIndex = pathname.lastIndexOf('/src/');
  if (srcIndex >= 0) {
    return pathname.slice(srcIndex + 1);
  }

  const distIndex = pathname.lastIndexOf('/dist/');
  if (distIndex >= 0) {
    return pathname.slice(distIndex + 1);
  }

  return pathname.split('/').pop() ?? pathname;
}

/**
 * 从当前调用栈提取首个业务调用位置（文件:行号）。
 */
function detectCallerSource(): string {
  const error = new Error();
  if (typeof Error.captureStackTrace === 'function') {
    Error.captureStackTrace(error, detectCallerSource);
  }

  const stackLines = (error.stack ?? '').split('\n').slice(1);
  for (const line of stackLines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('at ')) {
      continue;
    }
    if (trimmed.includes('node:internal') || trimmed.includes('(internal/')) {
      continue;
    }

    const match = trimmed.match(/\(?(.+):(\d+):(\d+)\)?$/);
    if (!match) {
      continue;
    }

    const normalizedPath = normalizeStackPath(match[1] ?? '');
    const lineNumber = match[2] ?? '';
    if (!normalizedPath || isLoggerFrame(normalizedPath)) {
      continue;
    }

    return `${toDisplayPath(normalizedPath)}:${lineNumber}`;
  }

  return 'unknown:0';
}

/**
 * 序列化结构化日志字段。
 */
function serializeContext(context: LogContext): string {
  const fields: string[] = [`module=${context.module}`, `action=${context.action}`];
  const source = context.source ?? (process.env.NANOBOT_LOG_SOURCE === '0' ? '' : detectCallerSource());
  if (source) {
    fields.push(`source=${source}`);
  }
  if (context.sessionId) {
    fields.push(`sessionId=${context.sessionId}`);
  }
  if (context.chatId) {
    fields.push(`chatId=${context.chatId}`);
  }
  if (context.requestId) {
    fields.push(`requestId=${context.requestId}`);
  }
  if (context.errorType) {
    fields.push(`errorType=${context.errorType}`);
  }
  if (context.detail) {
    fields.push(`detail=${context.detail}`);
  }
  return fields.join(' ');
}

/**
 * 输出 INFO 日志（英文 ASCII，默认附带 source 文件与行号）。
 */
export function logInfo(context: LogContext): void {
  console.info(`[INFO] ${serializeContext(context)}`);
}

/**
 * 输出 WARN 日志（英文 ASCII，默认附带 source 文件与行号）。
 */
export function logWarn(context: LogContext): void {
  console.warn(`[WARN] ${serializeContext(context)}`);
}

/**
 * 输出 ERROR 日志（英文 ASCII，默认附带 source 文件与行号）。
 */
export function logError(context: LogContext): void {
  console.error(`[ERROR] ${serializeContext(context)}`);
}
