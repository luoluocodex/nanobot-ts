import type { ToolExecutionResult } from './types.js';

/**
 * 创建标准工具错误对象。
 */
export function createToolError(params: {
  tool: string;
  code: string;
  type: string;
  message: string;
  details?: Record<string, unknown>;
}): ToolExecutionResult {
  const error: NonNullable<ToolExecutionResult['error']> = {
    code: params.code,
    type: params.type,
    message: params.message,
  };
  if (params.details !== undefined) {
    error.details = params.details;
  }
  return {
    ok: false,
    tool: params.tool,
    error,
  };
}
