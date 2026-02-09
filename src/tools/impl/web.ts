import type { AgentTool, ToolExecutionContext, ToolExecutionResult } from '../core/types.js';
import { createToolError } from '../core/errors.js';

function stripHtml(input: string): string {
  return input
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Web 工具：抓取网页文本内容。
 */
export class WebTool implements AgentTool {
  readonly name = 'web';
  private readonly fetchImpl: typeof fetch;

  /**
   * 初始化 Web 工具。
   */
  constructor(fetchImpl?: typeof fetch) {
    this.fetchImpl = fetchImpl ?? fetch;
  }

  /**
   * 返回工具定义。
   */
  getDefinition() {
    return {
      type: 'function' as const,
      function: {
        name: this.name,
        description: 'Fetch and summarize text content from an HTTP/HTTPS URL.',
        parameters: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['fetch_url'],
            },
            url: { type: 'string' },
            maxChars: { type: 'number' },
          },
          required: ['action', 'url'],
          additionalProperties: false,
        },
      },
    };
  }

  /**
   * 执行 web 工具动作。
   */
  async execute(args: Record<string, unknown>, _context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const action = typeof args.action === 'string' ? args.action : '';
    const url = typeof args.url === 'string' ? args.url : '';

    if (action !== 'fetch_url' || !url) {
      return createToolError({
        tool: this.name,
        code: 'INVALID_ARGUMENTS',
        type: 'invalid_arguments',
        message: 'action=fetch_url and url are required',
      });
    }

    if (!/^https?:\/\//i.test(url)) {
      return createToolError({
        tool: this.name,
        code: 'INVALID_URL',
        type: 'invalid_url',
        message: 'Only http/https URLs are allowed',
      });
    }

    const response = await this.fetchImpl(url, {
      method: 'GET',
      redirect: 'follow',
    });

    if (!response.ok) {
      return createToolError({
        tool: this.name,
        code: 'HTTP_ERROR',
        type: 'http_error',
        message: `HTTP ${response.status} ${response.statusText}`,
      });
    }

    const raw = await response.text();
    const plain = stripHtml(raw);
    const maxChars = typeof args.maxChars === 'number' ? Math.max(256, args.maxChars) : 8000;

    return {
      ok: true,
      tool: this.name,
      action,
      data: {
        url,
        content: plain.slice(0, maxChars),
        truncated: plain.length > maxChars,
      },
    };
  }
}
