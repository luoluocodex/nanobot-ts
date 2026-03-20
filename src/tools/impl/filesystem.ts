import path from 'node:path';
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';

import { ensureDir, pathExists, readUtf8File, writeUtf8File } from '../../utils/fs.js';
import type { AgentTool, ToolExecutionContext, ToolExecutionResult } from '../core/types.js';
import { createToolError } from '../core/errors.js';

const MAX_READ_CHARS = 128_000;
const DEFAULT_READ_LIMIT = 2000;
const DEFAULT_LIST_MAX = 200;
const MAX_LIST_MAX = 2000;
const IGNORED_DIR_NAMES = new Set([
  '.git',
  'node_modules',
  '__pycache__',
  '.venv',
  'venv',
  'dist',
  'build',
  '.tox',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  '.coverage',
  'htmlcov',
]);

function ensureWithinWorkspace(workspacePath: string, relativePath: string): string {
  const workspaceRoot = path.resolve(workspacePath);
  const target = path.resolve(workspaceRoot, relativePath);
  if (target !== workspaceRoot && !target.startsWith(`${workspaceRoot}${path.sep}`)) {
    throw new Error('Path escapes workspace boundary');
  }
  return target;
}

function ensureWithinAnyAllowedDirectory(absolutePath: string, allowedDirs: string[]): string {
  const normalizedTarget = path.resolve(absolutePath);
  for (const allowedDir of allowedDirs) {
    const normalizedAllowed = path.resolve(allowedDir);
    if (
      normalizedTarget === normalizedAllowed ||
      normalizedTarget.startsWith(`${normalizedAllowed}${path.sep}`)
    ) {
      return normalizedTarget;
    }
  }
  throw new Error('Path escapes workspace boundary');
}

function resolveReadablePath(workspacePath: string, inputPath: string, extraAllowedDirs: string[]): string {
  if (!path.isAbsolute(inputPath)) {
    return ensureWithinWorkspace(workspacePath, inputPath);
  }
  return ensureWithinAnyAllowedDirectory(inputPath, [workspacePath, ...extraAllowedDirs]);
}

function clampInteger(value: unknown, fallback: number, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  const normalized = Math.floor(value);
  return Math.min(maximum, Math.max(minimum, normalized));
}

function countOccurrences(content: string, needle: string): number {
  if (!needle) {
    return 0;
  }
  let count = 0;
  let cursor = 0;
  while (cursor <= content.length) {
    const index = content.indexOf(needle, cursor);
    if (index < 0) {
      break;
    }
    count += 1;
    cursor = index + needle.length;
  }
  return count;
}

function formatNumberedLines(content: string, offset: number, limit: number): { text: string; totalLines: number } {
  const normalized = content.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const selected = lines.slice(offset, offset + limit);
  return {
    text: selected.map((line, index) => `${offset + index + 1}: ${line}`).join('\n'),
    totalLines: lines.length,
  };
}

async function walkDirectory(
  rootPath: string,
  currentPath: string,
  entries: Array<{ name: string; type: 'file' | 'dir'; path: string }>,
): Promise<void> {
  const children = await readdir(currentPath, { withFileTypes: true });
  for (const child of children) {
    if (IGNORED_DIR_NAMES.has(child.name)) {
      continue;
    }
    const absoluteChild = path.join(currentPath, child.name);
    const relativeChild = path.relative(rootPath, absoluteChild) || '.';
    const type = child.isDirectory() ? 'dir' : 'file';
    entries.push({
      name: child.name,
      type,
      path: relativeChild,
    });
    if (child.isDirectory()) {
      await walkDirectory(rootPath, absoluteChild, entries);
    }
  }
}

/**
 * 文件系统工具：提供 workspace 范围内的读、写、编辑与目录浏览。
 */
export class FilesystemTool implements AgentTool {
  readonly name = 'filesystem';
  private readonly extraAllowedDirs: string[];

  /**
   * 初始化文件系统工具。
   *
   * @param options `extraAllowedDirs` 仅用于 `read_file` 放行额外只读目录
   */
  constructor(options?: {
    extraAllowedDirs?: string[];
  }) {
    this.extraAllowedDirs = options?.extraAllowedDirs ?? [];
  }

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
              enum: ['read_file', 'write_file', 'edit_file', 'list_dir', 'exists'],
            },
            path: { type: 'string' },
            content: { type: 'string' },
            maxChars: { type: 'number' },
            offset: { type: 'number' },
            limit: { type: 'number' },
            oldText: { type: 'string' },
            newText: { type: 'string' },
            replaceAll: { type: 'boolean' },
            recursive: { type: 'boolean' },
            maxEntries: { type: 'number' },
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
      resolvedPath =
        action === 'read_file'
          ? resolveReadablePath(context.workspacePath, inputPath, this.extraAllowedDirs)
          : ensureWithinWorkspace(context.workspacePath, inputPath);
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
      const offset = clampInteger(args.offset, 0, 0, Number.MAX_SAFE_INTEGER);
      const limit = clampInteger(args.limit, DEFAULT_READ_LIMIT, 1, DEFAULT_READ_LIMIT);
      const maxChars = clampInteger(args.maxChars, MAX_READ_CHARS, 256, MAX_READ_CHARS);
      const formatted = formatNumberedLines(text, offset, limit);
      const content = formatted.text.slice(0, maxChars);
      return {
        ok: true,
        tool: this.name,
        action,
        data: {
          path: inputPath,
          content,
          offset,
          limit,
          totalLines: formatted.totalLines,
          truncated: formatted.text.length > maxChars || offset + limit < formatted.totalLines,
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

    if (action === 'edit_file') {
      const oldText = typeof args.oldText === 'string' ? args.oldText : '';
      const newText = typeof args.newText === 'string' ? args.newText : '';
      const replaceAll = args.replaceAll === true;

      if (!oldText) {
        return createToolError({
          tool: this.name,
          code: 'INVALID_ARGUMENTS',
          type: 'invalid_arguments',
          message: 'oldText is required for edit_file',
        });
      }
      if (!(await pathExists(resolvedPath))) {
        return createToolError({
          tool: this.name,
          code: 'FILE_NOT_FOUND',
          type: 'file_not_found',
          message: 'File does not exist',
          details: { path: inputPath },
        });
      }

      const rawBuffer = await readFile(resolvedPath);
      const usesCrLf = rawBuffer.includes(Buffer.from('\r\n'));
      const content = rawBuffer.toString('utf8').replace(/\r\n/g, '\n');
      const normalizedOldText = oldText.replace(/\r\n/g, '\n');
      const normalizedNewText = newText.replace(/\r\n/g, '\n');
      const occurrences = countOccurrences(content, normalizedOldText);

      if (occurrences === 0) {
        return createToolError({
          tool: this.name,
          code: 'TEXT_NOT_FOUND',
          type: 'text_not_found',
          message: 'oldText was not found in file',
          details: { path: inputPath },
        });
      }
      if (occurrences > 1 && !replaceAll) {
        return createToolError({
          tool: this.name,
          code: 'TEXT_NOT_UNIQUE',
          type: 'text_not_unique',
          message: 'oldText appears multiple times; set replaceAll=true or provide more context',
          details: { path: inputPath, occurrences },
        });
      }

      const nextContent = replaceAll
        ? content.replaceAll(normalizedOldText, normalizedNewText)
        : content.replace(normalizedOldText, normalizedNewText);
      const persisted = usesCrLf ? nextContent.replace(/\n/g, '\r\n') : nextContent;
      await writeFile(resolvedPath, persisted, 'utf8');
      return {
        ok: true,
        tool: this.name,
        action,
        data: {
          path: inputPath,
          replaced: replaceAll ? occurrences : 1,
        },
      };
    }

    if (action === 'list_dir') {
      const directoryExists = await pathExists(resolvedPath);
      if (!directoryExists) {
        return createToolError({
          tool: this.name,
          code: 'DIRECTORY_NOT_FOUND',
          type: 'directory_not_found',
          message: 'Directory does not exist',
          details: { path: inputPath },
        });
      }
      const directoryStat = await stat(resolvedPath);
      if (!directoryStat.isDirectory()) {
        return createToolError({
          tool: this.name,
          code: 'NOT_A_DIRECTORY',
          type: 'not_a_directory',
          message: 'Path is not a directory',
          details: { path: inputPath },
        });
      }
      const recursive = args.recursive === true;
      const maxEntries = clampInteger(args.maxEntries, DEFAULT_LIST_MAX, 1, MAX_LIST_MAX);
      const entries: Array<{ name: string; type: 'file' | 'dir'; path: string }> = [];
      if (recursive) {
        await walkDirectory(resolvedPath, resolvedPath, entries);
      } else {
        const children = await readdir(resolvedPath, { withFileTypes: true });
        for (const child of children) {
          if (IGNORED_DIR_NAMES.has(child.name)) {
            continue;
          }
          entries.push({
            name: child.name,
            type: child.isDirectory() ? 'dir' : 'file',
            path: child.name,
          });
        }
      }
      return {
        ok: true,
        tool: this.name,
        action,
        data: {
          path: inputPath,
          entries: entries.slice(0, maxEntries),
          recursive,
          totalEntries: entries.length,
          truncated: entries.length > maxEntries,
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
