import type { AgentTool, ToolDefinition, ToolExecutionContext, ToolExecutionResult } from '../core/types.js';

/**
 * MCP 工具占位实现。
 *
 * 说明：
 * 1. 上游会把 MCP 远端工具动态注册为本地工具。
 * 2. TS 迁移版先提供同名入口与显式错误，避免静默丢失配置。
 */
export class McpPlaceholderTool implements AgentTool {
  readonly name: string;
  private readonly serverName: string;

  /**
   * 创建 MCP 占位工具。
   */
  constructor(serverName: string) {
    this.serverName = serverName;
    this.name = `mcp_${serverName}_unavailable`;
  }

  /**
   * 返回 function calling 所需定义。
   */
  getDefinition(): ToolDefinition {
    return {
      type: 'function',
      function: {
        name: this.name,
        description: `MCP server '${this.serverName}' placeholder (not connected in ts runtime yet)`,
        parameters: {
          type: 'object',
          additionalProperties: true,
          properties: {},
        },
      },
    };
  }

  /**
   * 执行占位工具，返回明确错误提示。
   */
  async execute(_args: Record<string, unknown>, _context: ToolExecutionContext): Promise<ToolExecutionResult> {
    return {
      ok: false,
      tool: this.name,
      error: {
        code: 'MCP_NOT_IMPLEMENTED',
        type: 'mcp_not_implemented',
        message: `MCP server '${this.serverName}' is configured but runtime MCP bridge is not implemented yet`,
      },
    };
  }
}

/**
 * 根据配置注册 MCP 占位工具。
 */
export function registerMcpPlaceholderTools(
  servers: Record<string, unknown> | undefined,
): McpPlaceholderTool[] {
  if (!servers || typeof servers !== 'object') {
    return [];
  }
  return Object.keys(servers)
    .filter((name) => name.trim().length > 0)
    .map((name) => new McpPlaceholderTool(name));
}
