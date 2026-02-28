import type { AgentTool, ToolExecutionContext, ToolExecutionResult } from '../core/types.js';
import { createToolError } from '../core/errors.js';

/**
 * Message 工具：发送消息到当前会话或指定通道会话。
 */
export class MessageTool implements AgentTool {
  readonly name = 'message';

  /**
   * 返回工具定义。
   */
  getDefinition() {
    return {
      type: 'function' as const,
      function: {
        name: this.name,
        description: 'Send a message to the current user or to a specified channel/chat target.',
        parameters: {
          type: 'object',
          properties: {
            content: { type: 'string' },
            channel: { type: 'string' },
            chatId: { type: 'string' },
          },
          required: ['content'],
          additionalProperties: false,
        },
      },
    };
  }

  /**
   * 执行 message 工具。
   */
  async execute(args: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const content = typeof args.content === 'string' ? args.content.trim() : '';
    const channel = typeof args.channel === 'string' && args.channel.trim().length > 0 ? args.channel : context.channel;
    const chatId = typeof args.chatId === 'string' && args.chatId.trim().length > 0 ? args.chatId : context.chatId;

    if (!content) {
      return createToolError({
        tool: this.name,
        code: 'INVALID_ARGUMENTS',
        type: 'invalid_arguments',
        message: 'content is required',
      });
    }
    if (!channel || !chatId) {
      return createToolError({
        tool: this.name,
        code: 'TARGET_NOT_FOUND',
        type: 'target_not_found',
        message: 'channel/chatId target is missing',
      });
    }
    if (!context.publishMessage) {
      return createToolError({
        tool: this.name,
        code: 'MESSAGE_PUBLISHER_NOT_CONFIGURED',
        type: 'message_publisher_not_configured',
        message: 'message publisher is not configured in current runtime',
      });
    }

    await context.publishMessage({
      channel,
      chatId,
      content,
      metadata: {
        source: 'tool.message',
        sessionKey: context.sessionKey,
      },
    });
    const suppressUserResponse = channel === context.channel && chatId === context.chatId;

    return {
      ok: true,
      tool: this.name,
      data: {
        channel,
        chatId,
        sent: true,
        suppressUserResponse,
      },
    };
  }
}
