import type { OpenAICompatMessage, OpenAICompatTool, OpenAICompatChatResult } from '../providers/types.js';
import { logInfo, logWarn } from './logger.js';

const EVALUATE_TOOL: OpenAICompatTool[] = [
  {
    type: 'function',
    function: {
      name: 'evaluate_notification',
      description: 'Decide whether the user should be notified about this background task result.',
      parameters: {
        type: 'object',
        properties: {
          should_notify: {
            type: 'boolean',
            description:
              'true = result contains actionable or important information; false = routine or empty and safe to suppress',
          },
          reason: {
            type: 'string',
            description: 'One-sentence reason for the decision',
          },
        },
        required: ['should_notify'],
      },
    },
  },
];

const EVALUATE_SYSTEM_PROMPT = [
  'You are a notification gate for a background agent.',
  "You will be given the original task and the agent's response.",
  'Call the evaluate_notification tool to decide whether the user should be notified.',
  '',
  'Notify when the response contains actionable information, errors, completed deliverables,',
  'or anything the user explicitly asked to be reminded about.',
  '',
  'Suppress when the response is a routine status check with nothing new,',
  'a confirmation that everything is normal, or essentially empty.',
].join(' ');

/**
 * 后台任务通知评估所需的最小 provider 接口。
 */
export interface NotificationEvaluatorProvider {
  chatWithRetry(params: {
    messages: OpenAICompatMessage[];
    tools?: OpenAICompatTool[];
    model?: string;
    maxTokens?: number;
    temperature?: number;
  }): Promise<OpenAICompatChatResult>;
}

/**
 * 判断后台任务结果是否需要通知用户。
 *
 * 兼容策略：
 * 1. 与上游一样通过一次轻量 tool-call 请求做决策。
 * 2. 任意异常都默认通知，避免重要结果被静默吞掉。
 */
export async function evaluateResponse(
  response: string,
  taskContext: string,
  provider: NotificationEvaluatorProvider,
  model: string,
): Promise<boolean> {
  try {
    const llmResponse = await provider.chatWithRetry({
      messages: [
        {
          role: 'system',
          content: EVALUATE_SYSTEM_PROMPT,
        },
        {
          role: 'user',
          content: `## Original task\n${taskContext}\n\n## Agent response\n${response}`,
        },
      ],
      tools: EVALUATE_TOOL,
      model,
      maxTokens: 256,
      temperature: 0,
    });

    const toolCall = llmResponse.toolCalls[0];
    if (!toolCall) {
      logWarn({
        module: 'utils.evaluator',
        action: 'evaluate_default_notify',
        detail: 'reason=no_tool_call',
      });
      return true;
    }

    const shouldNotify = toolCall.arguments.should_notify !== false;
    const reason = typeof toolCall.arguments.reason === 'string' ? toolCall.arguments.reason : '';
    logInfo({
      module: 'utils.evaluator',
      action: 'evaluate_response',
      detail: `shouldNotify=${shouldNotify} reason=${reason || 'n/a'}`,
    });
    return shouldNotify;
  } catch (error) {
    logWarn({
      module: 'utils.evaluator',
      action: 'evaluate_default_notify',
      errorType: error instanceof Error ? error.name : 'UnknownError',
      detail: 'reason=exception',
    });
    return true;
  }
}
