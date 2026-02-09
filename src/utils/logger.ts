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
}

function serializeContext(context: LogContext): string {
  const fields: string[] = [`module=${context.module}`, `action=${context.action}`];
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
 * 输出 INFO 日志（英文 ASCII）。
 */
export function logInfo(context: LogContext): void {
  console.info(`[INFO] ${serializeContext(context)}`);
}

/**
 * 输出 WARN 日志（英文 ASCII）。
 */
export function logWarn(context: LogContext): void {
  console.warn(`[WARN] ${serializeContext(context)}`);
}

/**
 * 输出 ERROR 日志（英文 ASCII）。
 */
export function logError(context: LogContext): void {
  console.error(`[ERROR] ${serializeContext(context)}`);
}
