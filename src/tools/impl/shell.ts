import { spawn } from 'node:child_process';

import type { AgentTool, ToolExecutionContext, ToolExecutionResult } from '../core/types.js';
import { createToolError } from '../core/errors.js';

const DEFAULT_ALLOWED_COMMANDS = new Set(['pwd', 'ls', 'echo', 'date', 'whoami', 'uname']);
const BLOCKED_META_CHARS = /[|&;><`$()]/;

/**
 * Shell 工具：受限执行白名单命令。
 */
export class ShellTool implements AgentTool {
  readonly name = 'shell';
  private readonly timeoutMs: number;
  private readonly outputLimit: number;
  private readonly pathAppend: string;

  /**
   * 初始化 shell 工具安全参数。
   */
  constructor(options?: { timeoutSec?: number; outputLimit?: number; pathAppend?: string }) {
    this.timeoutMs = (options?.timeoutSec ?? 10) * 1000;
    this.outputLimit = options?.outputLimit ?? 8000;
    this.pathAppend = options?.pathAppend?.trim() ?? '';
  }

  /**
   * 返回工具定义。
   */
  getDefinition() {
    return {
      type: 'function' as const,
      function: {
        name: this.name,
        description: 'Execute whitelisted shell commands with timeout and output limit.',
        parameters: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['exec'] },
            command: { type: 'string' },
          },
          required: ['action', 'command'],
          additionalProperties: false,
        },
      },
    };
  }

  private validateCommand(command: string): { ok: true; commandName: string } | { ok: false; message: string } {
    const trimmed = command.trim();
    if (!trimmed) {
      return { ok: false, message: 'command is empty' };
    }
    if (trimmed.includes('\n') || BLOCKED_META_CHARS.test(trimmed)) {
      return { ok: false, message: 'command contains blocked shell meta characters' };
    }
    const commandName = trimmed.split(/\s+/)[0] ?? '';
    if (!DEFAULT_ALLOWED_COMMANDS.has(commandName)) {
      return { ok: false, message: `command not allowed: ${commandName}` };
    }
    return { ok: true, commandName };
  }

  /**
   * 执行 shell 工具动作。
   */
  async execute(args: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const action = typeof args.action === 'string' ? args.action : '';
    const command = typeof args.command === 'string' ? args.command : '';

    if (action !== 'exec' || !command) {
      return createToolError({
        tool: this.name,
        code: 'INVALID_ARGUMENTS',
        type: 'invalid_arguments',
        message: 'action=exec and command are required',
      });
    }

    const validation = this.validateCommand(command);
    if (!validation.ok) {
      return createToolError({
        tool: this.name,
        code: 'COMMAND_NOT_ALLOWED',
        type: 'command_not_allowed',
        message: validation.message,
      });
    }

    const result = await new Promise<ToolExecutionResult>((resolve) => {
      const childEnv: NodeJS.ProcessEnv = { ...process.env };
      if (this.pathAppend.length > 0) {
        const currentPath = childEnv.PATH ?? '';
        childEnv.PATH = currentPath ? `${currentPath}:${this.pathAppend}` : this.pathAppend;
      }
      const child = spawn('/bin/bash', ['-lc', command], {
        cwd: context.workspacePath,
        env: childEnv,
      });

      let stdout = '';
      let stderr = '';
      let truncated = false;
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve(
          createToolError({
            tool: this.name,
            code: 'COMMAND_TIMEOUT',
            type: 'command_timeout',
            message: `command exceeded timeout ${this.timeoutMs}ms`,
          }),
        );
      }, this.timeoutMs);

      child.stdout.on('data', (chunk: Buffer) => {
        if (truncated) {
          return;
        }
        stdout += chunk.toString('utf8');
        if (stdout.length > this.outputLimit) {
          stdout = stdout.slice(0, this.outputLimit);
          truncated = true;
        }
      });

      child.stderr.on('data', (chunk: Buffer) => {
        if (truncated) {
          return;
        }
        stderr += chunk.toString('utf8');
        if (stderr.length > this.outputLimit) {
          stderr = stderr.slice(0, this.outputLimit);
          truncated = true;
        }
      });

      child.on('error', (error) => {
        clearTimeout(timer);
        resolve(
          createToolError({
            tool: this.name,
            code: 'COMMAND_ERROR',
            type: 'command_error',
            message: error.message,
          }),
        );
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({
          ok: true,
          tool: this.name,
          action,
          data: {
            command,
            commandName: validation.commandName,
            exitCode: code,
            stdout,
            stderr,
            truncated,
          },
        });
      });
    });

    return result;
  }
}
