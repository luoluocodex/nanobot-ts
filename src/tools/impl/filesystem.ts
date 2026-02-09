import path from 'node:path';
import { readdir } from 'node:fs/promises';

import { ensureDir, pathExists, readUtf8File, writeUtf8File } from '../../utils/fs.js';
import type { AgentTool, ToolExecutionContext, ToolExecutionResult } from '../core/types.js';
import { createToolError } from '../core/errors.js';

function ensureWithinWorkspace(workspacePath: string, relativePath: string): string {
  const workspaceRoot = path.resolve(workspacePath);
  const target = path.resolve(workspaceRoot, relativePath);
  if (target !== workspaceRoot && !target.startsWith(`${workspaceRoot}${path.sep}`)) {
    throw new Error('Path escapes workspace boundary');
  }
  return target;
}

/**
 * 文件系统工具：提供 workspace 范围内的读写与目录浏览。
 */
export class FilesystemTool implements AgentTool {
  readonly name = 'filesystem';

  /**
   * 返回工具定义。
   */
  getDefinition() {
    return {
      type: 'function' as const,
      function: {
        name: this.name,
        description: 'Read/write/list files inside workspace with strict path boundary guard.',
        parameters: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['read_file', 'write_file', 'list_dir', 'exists'],
            },
            path: { type: 'string' },
            content: { type: 'string' },
            maxChars: { type: 'number' },
          },
          required: ['action', 'path'],
          additionalProperties: false,
        },
      },
    };
  }

  /**
   * 执行 filesystem 工具动作。
   */
  async execute(args: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const action = typeof args.action === 'string' ? args.action : '';
    const inputPath = typeof args.path === 'string' ? args.path : '';

    if (!action || !inputPath) {
      return createToolError({
        tool: this.name,
        code: 'INVALID_ARGUMENTS',
        type: 'invalid_arguments',
        message: 'action and path are required',
      });
    }

    let resolvedPath: string;
    try {
      resolvedPath = ensureWithinWorkspace(context.workspacePath, inputPath);
    } catch (error) {
      return createToolError({
        tool: this.name,
        code: 'PATH_OUTSIDE_WORKSPACE',
        type: 'path_outside_workspace',
        message: error instanceof Error ? error.message : 'Invalid path',
        details: { path: inputPath },
      });
    }

    if (action === 'read_file') {
      if (!(await pathExists(resolvedPath))) {
        return createToolError({
          tool: this.name,
          code: 'FILE_NOT_FOUND',
          type: 'file_not_found',
          message: 'File does not exist',
          details: { path: inputPath },
        });
      }
      const text = await readUtf8File(resolvedPath);
      const maxChars = typeof args.maxChars === 'number' ? Math.max(256, args.maxChars) : 8000;
      return {
        ok: true,
        tool: this.name,
        action,
        data: {
          path: inputPath,
          content: text.slice(0, maxChars),
          truncated: text.length > maxChars,
        },
      };
    }

    if (action === 'write_file') {
      const content = typeof args.content === 'string' ? args.content : '';
      await ensureDir(path.dirname(resolvedPath));
      await writeUtf8File(resolvedPath, content);
      return {
        ok: true,
        tool: this.name,
        action,
        data: {
          path: inputPath,
          bytes: Buffer.byteLength(content, 'utf8'),
        },
      };
    }

    if (action === 'list_dir') {
      const entries = await readdir(resolvedPath, { withFileTypes: true });
      return {
        ok: true,
        tool: this.name,
        action,
        data: {
          path: inputPath,
          entries: entries.map((entry) => ({ name: entry.name, type: entry.isDirectory() ? 'dir' : 'file' })),
        },
      };
    }

    if (action === 'exists') {
      const exists = await pathExists(resolvedPath);
      return {
        ok: true,
        tool: this.name,
        action,
        data: {
          path: inputPath,
          exists,
        },
      };
    }

    return createToolError({
      tool: this.name,
      code: 'UNSUPPORTED_ACTION',
      type: 'unsupported_action',
      message: `Unsupported filesystem action: ${action}`,
    });
  }
}
