import { spawn } from 'node:child_process';
import path from 'node:path';

import type { AgentTool, ToolExecutionContext, ToolExecutionResult } from '../core/types.js';
import { createToolError } from '../core/errors.js';
import { containsInternalUrl } from '../../security/index.js';

const DEFAULT_ALLOWED_COMMANDS = new Set(['pwd', 'ls', 'echo', 'date', 'whoami', 'uname']);
const BLOCKED_META_CHARS = /[|&;><`$()]/;
const MAX_TIMEOUT_SEC = 600;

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
            workingDir: { type: 'string' },
            timeout: { type: 'number' },
          },
          required: ['action', 'command'],
          additionalProperties: false,
        },
      },
    };
  }

  private async validateCommand(command: string): Promise<{ ok: true; commandName: string } | { ok: false; message: string }> {
    const trimmed = command.trim();
    if (!trimmed) {
      return { ok: false, message: 'command is empty' };
    }
    if (trimmed.includes('\n') || BLOCKED_META_CHARS.test(trimmed)) {
      return { ok: false, message: 'command contains blocked shell meta characters' };
    }
    if (await containsInternalUrl(trimmed)) {
      return { ok: false, message: 'command contains blocked internal/private URL' };
    }
    const commandName = trimmed.split(/\s+/)[0] ?? '';
    if (!DEFAULT_ALLOWED_COMMANDS.has(commandName)) {
      return { ok: false, message: `command not allowed: ${commandName}` };
    }
    return { ok: true, commandName };
  }

  /**
   * 解析工具调用传入的工作目录，并强制限制在 workspace 内。
   */
  private resolveWorkingDir(input: unknown, workspacePath: string): string | null {
    if (typeof input !== 'string' || input.trim().length === 0) {
      return workspacePath;
    }

    const candidate = path.resolve(workspacePath, input.trim());
    const normalizedWorkspace = path.resolve(workspacePath);
    if (candidate !== normalizedWorkspace && !candidate.startsWith(`${normalizedWorkspace}${path.sep}`)) {
      return null;
    }
    return candidate;
  }

  /**
   * 规范化单次执行的超时时间。
   */
  private resolveTimeoutSeconds(input: unknown): number {
    if (typeof input !== 'number' || !Number.isFinite(input)) {
      return Math.max(1, Math.floor(this.timeoutMs / 1000));
    }
    return Math.min(MAX_TIMEOUT_SEC, Math.max(1, Math.floor(input)));
  }

  /**
   * 对过长输出做头尾截断，尽量保留排障最有价值的上下文。
   */
  private truncateOutput(value: string): { text: string; truncated: boolean } {
    if (value.length <= this.outputLimit) {
      return { text: value, truncated: false };
    }

    const headLength = Math.floor(this.outputLimit / 2);
    const tailLength = this.outputLimit - headLength;
    return {
      text:
        value.slice(0, headLength) +
        `\n\n... (${value.length - this.outputLimit} chars truncated) ...\n\n` +
        value.slice(-tailLength),
      truncated: true,
    };
  }

  /**
   * 执行 shell 工具动作。
   */
  async execute(args: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const action = typeof args.action === 'string' ? args.action : '';
    const command = typeof args.command === 'string' ? args.command : '';
    const timeoutSec = this.resolveTimeoutSeconds(args.timeout);

    if (action !== 'exec' || !command) {
      return createToolError({
        tool: this.name,
        code: 'INVALID_ARGUMENTS',
        type: 'invalid_arguments',
        message: 'action=exec and command are required',
      });
    }

    const validation = await this.validateCommand(command);
    if (!validation.ok) {
      return createToolError({
        tool: this.name,
        code: 'COMMAND_NOT_ALLOWED',
        type: 'command_not_allowed',
        message: validation.message,
      });
    }

    const workingDir = this.resolveWorkingDir(args.workingDir, context.workspacePath);
    if (!workingDir) {
      return createToolError({
        tool: this.name,
        code: 'PATH_OUTSIDE_WORKSPACE',
        type: 'path_outside_workspace',
        message: 'workingDir escapes workspace boundary',
      });
    }

    const result = await new Promise<ToolExecutionResult>((resolve) => {
      const childEnv: NodeJS.ProcessEnv = { ...process.env };
      if (this.pathAppend.length > 0) {
        const currentPath = childEnv.PATH ?? '';
        childEnv.PATH = currentPath ? `${currentPath}:${this.pathAppend}` : this.pathAppend;
      }
      const child = spawn('/bin/bash', ['-lc', command], {
        cwd: workingDir,
        env: childEnv,
      });

      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve(
          createToolError({
            tool: this.name,
            code: 'COMMAND_TIMEOUT',
            type: 'command_timeout',
            message: `command exceeded timeout ${timeoutSec}s`,
          }),
        );
      }, timeoutSec * 1000);

      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });

      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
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
        const normalizedStdout = this.truncateOutput(stdout);
        const normalizedStderr = this.truncateOutput(stderr);
        resolve({
          ok: true,
          tool: this.name,
          action,
          data: {
            command,
            commandName: validation.commandName,
            workingDir,
            timeoutSec,
            exitCode: code,
            stdout: normalizedStdout.text,
            stderr: normalizedStderr.text,
            truncated: normalizedStdout.truncated || normalizedStderr.truncated,
          },
        });
      });
    });

    return result;
  }
}
