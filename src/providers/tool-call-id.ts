const TOOL_CALL_ALNUM = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/**
 * 生成短字母数字 `tool_call_id`。
 *
 * 设计原因：
 * 1. 某些 provider（如 Mistral 路径）对 `tool_call_id` 字符集更严格。
 * 2. 统一收敛到纯字母数字可降低跨 provider 的参数校验失败概率。
 */
export function generateShortToolCallId(length = 9): string {
  let output = '';
  for (let index = 0; index < length; index += 1) {
    const randomIndex = Math.floor(Math.random() * TOOL_CALL_ALNUM.length);
    output += TOOL_CALL_ALNUM[randomIndex] ?? 'a';
  }
  return output;
}

/**
 * 归一化 `tool_call_id`：仅保留可兼容的字母数字 ID。
 */
export function normalizeToolCallId(id: unknown): string {
  if (typeof id === 'string' && /^[a-zA-Z0-9]{1,64}$/.test(id)) {
    return id;
  }
  return generateShortToolCallId();
}
