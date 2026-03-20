import type { AgentTool, ToolDefinition, ToolExecutionContext, ToolExecutionResult } from '../core/types.js';
import { logWarn } from '../../utils/logger.js';

/**
 * MCP 会话最小接口。
 */
export interface McpSessionLike {
  call_tool: (name: string, options: { arguments: Record<string, unknown> }) => Promise<{ content?: unknown[] }>;
}

/**
 * MCP 工具定义最小接口。
 */
export interface McpToolDefinitionLike {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

/**
 * 已连接 MCP server 条目。
 */
export interface McpConnectedServerEntry {
  session: McpSessionLike;
  tools: McpToolDefinitionLike[];
  toolTimeout?: number;
}

/**
 * 已连接 MCP server 映射。
 */
export type McpConnectedServerMap = Record<string, McpConnectedServerEntry>;

/**
 * MCP 工具包装器。
 *
 * 说明：
 * 1. 运行时真正调用 MCP session 的 `call_tool`，不再是纯 placeholder。
 * 2. 仍保持 ToolRegistry 的统一返回结构，便于 AgentLoop 按现有 JSON tool 消息链路消费。
 */
export class McpToolWrapper implements AgentTool {
  readonly name: string;
  private readonly session: McpSessionLike;
  private readonly originalName: string;
  private readonly description: string;
  private readonly parameters: Record<string, unknown>;
  private readonly toolTimeout: number;

  /**
   * 创建 MCP 工具包装器。
   */
  constructor(session: McpSessionLike, serverName: string, toolDef: McpToolDefinitionLike, toolTimeout = 30) {
    this.session = session;
    this.originalName = toolDef.name;
    this.name = `mcp_${serverName}_${toolDef.name}`;
    this.description = toolDef.description || toolDef.name;
    this.parameters = toolDef.inputSchema || { type: 'object', properties: {} };
    this.toolTimeout = toolTimeout;
  }

  /**
   * 返回 function calling 定义。
   */
  getDefinition(): ToolDefinition {
    return {
      type: 'function',
      function: {
        name: this.name,
        description: this.description,
        parameters: this.parameters,
      },
    };
  }

  /**
   * 执行 MCP 工具并将结果收敛为标准 ToolExecutionResult。
   */
  async execute(args: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const output = await this.executeRaw(args, context.abortSignal);
    return {
      ok: true,
      tool: this.name,
      data: {
        output,
      },
    };
  }

  /**
   * 按上游语义执行底层 MCP 调用。
   *
   * 取消策略：
   * 1. timeout 返回字符串说明，不抛异常。
   * 2. 服务端/SDK 侧 `CancelledError` 转为普通文本。
   * 3. 外部 `/stop` 触发的 `AbortSignal` 会重新抛出 `AbortError`，交给 AgentLoop 收敛为 cancelled。
   */
  private async executeRaw(args: Record<string, unknown>, abortSignal?: AbortSignal): Promise<string> {
    const timeoutMessage = `(MCP tool call timed out after ${this.toolTimeout}s)`;
    const externalAbort = this.waitForAbort(abortSignal);
    const timeout = this.waitForTimeout(this.toolTimeout);

    try {
      const result = await Promise.race([
        this.session.call_tool(this.originalName, { arguments: args }),
        timeout.promise,
        externalAbort.promise,
      ]);
      timeout.cancel();
      externalAbort.cancel();
      return this.stringifyContentBlocks((result as { content?: unknown[] }).content ?? []);
    } catch (error) {
      timeout.cancel();
      externalAbort.cancel();
      if (error instanceof Error && error.name === 'AbortError') {
        throw error;
      }
      if (error instanceof Error && error.name === 'TimeoutError') {
        return timeoutMessage;
      }
      const isServerCancelled =
        error instanceof Error &&
        (error.name === 'CancelledError' || error.name === 'CanceledError' || error.name === 'AbortError');
      if (isServerCancelled) {
        return '(MCP tool call was cancelled)';
      }
      if (error instanceof Error) {
        return `(MCP tool call failed: ${error.name})`;
      }
      return '(MCP tool call failed: UnknownError)';
    }
  }

  /**
   * 拼接 MCP content blocks。
   */
  private stringifyContentBlocks(blocks: unknown[]): string {
    const parts: string[] = [];
    for (const block of blocks) {
      if (typeof block === 'string' || typeof block === 'number' || typeof block === 'boolean') {
        parts.push(String(block));
        continue;
      }
      if (block && typeof block === 'object' && typeof (block as { text?: unknown }).text === 'string') {
        parts.push((block as { text: string }).text);
        continue;
      }
      parts.push(String(block));
    }
    return parts.join('\n') || '(no output)';
  }

  /**
   * 创建超时 promise。
   */
  private waitForTimeout(timeoutSeconds: number): { promise: Promise<never>; cancel: () => void } {
    let timer: NodeJS.Timeout | null = null;
    const promise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error('timeout');
        error.name = 'TimeoutError';
        reject(error);
      }, timeoutSeconds * 1000);
    });
    return {
      promise,
      cancel: () => {
        if (timer) {
          clearTimeout(timer);
        }
      },
    };
  }

  /**
   * 将外部 AbortSignal 转换为可 race 的 promise。
   */
  private waitForAbort(signal?: AbortSignal): { promise: Promise<never>; cancel: () => void } {
    if (!signal) {
      return {
        promise: new Promise<never>(() => {}),
        cancel: () => {},
      };
    }
    if (signal.aborted) {
      return {
        promise: Promise.reject(this.createAbortError()),
        cancel: () => {},
      };
    }
    const promise = new Promise<never>((_, reject) => {
      const onAbort = () => {
        signal.removeEventListener('abort', onAbort);
        reject(this.createAbortError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });
    return {
      promise,
      cancel: () => {},
    };
  }

  /**
   * 创建统一 AbortError。
   */
  private createAbortError(): Error {
    const error = new Error('aborted');
    error.name = 'AbortError';
    return error;
  }
}

/**
 * MCP 工具占位实现。
 *
 * 说明：
 * 1. 当仅有配置但没有已连接 session 时，仍保留显式占位工具，避免静默丢失。
 * 2. 一旦同名 server 已连接，优先注册真正的 `McpToolWrapper`。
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
 * 根据已连接 session 和配置注册 MCP 工具。
 */
export function registerMcpTools(options: {
  servers?: Record<string, unknown>;
  sessions?: McpConnectedServerMap;
}): AgentTool[] {
  const tools: AgentTool[] = [];
  const connectedNames = new Set<string>();

  if (options.sessions) {
    for (const [serverName, entry] of Object.entries(options.sessions)) {
      connectedNames.add(serverName);
      const serverConfig =
        options.servers && typeof options.servers[serverName] === 'object' && options.servers[serverName] !== null
          ? (options.servers[serverName] as Record<string, unknown>)
          : null;
      const enabledTools = Array.isArray(serverConfig?.enabledTools)
        ? serverConfig.enabledTools.filter((item): item is string => typeof item === 'string')
        : ['*'];
      const allowAllTools = enabledTools.includes('*');
      const matchedEnabledTools = new Set<string>();

      for (const toolDef of entry.tools) {
        const wrappedName = `mcp_${serverName}_${toolDef.name}`;
        if (!allowAllTools && !enabledTools.includes(toolDef.name) && !enabledTools.includes(wrappedName)) {
          continue;
        }
        if (enabledTools.includes(toolDef.name)) {
          matchedEnabledTools.add(toolDef.name);
        }
        if (enabledTools.includes(wrappedName)) {
          matchedEnabledTools.add(wrappedName);
        }
        tools.push(new McpToolWrapper(entry.session, serverName, toolDef, entry.toolTimeout ?? 30));
      }

      if (!allowAllTools) {
        const unmatched = enabledTools.filter((name) => !matchedEnabledTools.has(name));
        if (unmatched.length > 0) {
          logWarn({
            module: 'tools.mcp',
            action: 'enabled_tools_not_found',
            detail: `server=${serverName} names=${unmatched.join(',')}`,
          });
        }
      }
    }
  }

  if (!options.servers || typeof options.servers !== 'object') {
    return tools;
  }

  for (const name of Object.keys(options.servers)) {
    if (!name.trim() || connectedNames.has(name)) {
      continue;
    }
    tools.push(new McpPlaceholderTool(name));
  }
  return tools;
}
