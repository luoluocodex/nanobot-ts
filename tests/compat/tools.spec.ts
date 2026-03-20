import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { CronStoreRepository } from '../../src/cron/store.js';
import { CronTool, FilesystemTool, MessageTool, ShellTool, SpawnTool } from '../../src/tools/index.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.map(async (dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.length = 0;
});

async function createContext() {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-tools-home-'));
  const workspacePath = path.join(homeDir, '.nanobot', 'workspace');
  tempDirs.push(homeDir);
  await mkdir(workspacePath, { recursive: true });

  const cronStore = new CronStoreRepository(undefined, { homeDir });

  return {
    workspacePath,
    sessionKey: 'cli:default',
    channel: 'cli',
    chatId: 'default',
    cronStore,
  };
}

describe('tools compatibility', () => {
  test('filesystem tool blocks path traversal and writes inside workspace', async () => {
    const context = await createContext();
    const tool = new FilesystemTool();

    const blocked = await tool.execute(
      {
        action: 'write_file',
        path: '../outside.txt',
        content: 'blocked',
      },
      context,
    );
    expect(blocked.ok).toBe(false);
    expect(blocked.error?.code).toBe('PATH_OUTSIDE_WORKSPACE');

    const ok = await tool.execute(
      {
        action: 'write_file',
        path: 'notes/todo.txt',
        content: 'hello',
      },
      context,
    );
    expect(ok.ok).toBe(true);

    const saved = await readFile(path.join(context.workspacePath, 'notes/todo.txt'), 'utf8');
    expect(saved).toBe('hello');
  });

  test('filesystem tool supports paged read, edit and recursive list', async () => {
    const context = await createContext();
    const tool = new FilesystemTool();
    await mkdir(path.join(context.workspacePath, 'notes', 'nested'), { recursive: true });
    await writeFile(
      path.join(context.workspacePath, 'notes', 'nested', 'story.txt'),
      'line1\nline2\nline3\nline4\nline5\n',
      'utf8',
    );

    const readResult = await tool.execute(
      {
        action: 'read_file',
        path: 'notes/nested/story.txt',
        offset: 1,
        limit: 2,
      },
      context,
    );
    expect(readResult.ok).toBe(true);
    expect(readResult.data?.content).toContain('2: line2');
    expect(readResult.data?.content).toContain('3: line3');

    const editResult = await tool.execute(
      {
        action: 'edit_file',
        path: 'notes/nested/story.txt',
        oldText: 'line3',
        newText: 'LINE3',
      },
      context,
    );
    expect(editResult.ok).toBe(true);

    const recursiveList = await tool.execute(
      {
        action: 'list_dir',
        path: 'notes',
        recursive: true,
      },
      context,
    );
    expect(recursiveList.ok).toBe(true);
    expect(recursiveList.data?.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'nested/story.txt',
          type: 'file',
        }),
      ]),
    );
  });

  test('filesystem read_file can access extra allowed dirs but write stays workspace-only', async () => {
    const context = await createContext();
    const builtinDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-tools-builtin-'));
    tempDirs.push(builtinDir);
    await writeFile(path.join(builtinDir, 'SKILL.md'), '# builtin skill\n', 'utf8');

    const tool = new FilesystemTool({
      extraAllowedDirs: [builtinDir],
    });

    const readResult = await tool.execute(
      {
        action: 'read_file',
        path: path.join(builtinDir, 'SKILL.md'),
      },
      context,
    );
    expect(readResult.ok).toBe(true);
    expect(readResult.data?.content).toContain('# builtin skill');

    const writeResult = await tool.execute(
      {
        action: 'write_file',
        path: path.join(builtinDir, 'SKILL.md'),
        content: 'blocked',
      },
      context,
    );
    expect(writeResult.ok).toBe(false);
    expect(writeResult.error?.code).toBe('PATH_OUTSIDE_WORKSPACE');
  });

  test('shell tool enforces allowlist', async () => {
    const context = await createContext();
    const tool = new ShellTool({ timeoutSec: 3 });

    const blocked = await tool.execute(
      {
        action: 'exec',
        command: 'cat /etc/passwd',
      },
      context,
    );
    expect(blocked.ok).toBe(false);
    expect(blocked.error?.code).toBe('COMMAND_NOT_ALLOWED');

    const ok = await tool.execute(
      {
        action: 'exec',
        command: 'pwd',
      },
      context,
    );
    expect(ok.ok).toBe(true);
    expect(ok.data?.stdout).toContain(context.workspacePath);
    expect(ok.data?.exitCode).toBe(0);
  });

  test('shell tool supports relative workingDir override', async () => {
    const context = await createContext();
    await mkdir(path.join(context.workspacePath, 'scripts'), { recursive: true });
    const tool = new ShellTool({ timeoutSec: 3 });

    const ok = await tool.execute(
      {
        action: 'exec',
        command: 'pwd',
        workingDir: 'scripts',
      },
      context,
    );

    expect(ok.ok).toBe(true);
    expect(ok.data?.workingDir).toBe(path.join(context.workspacePath, 'scripts'));
    expect(ok.data?.stdout).toContain(path.join(context.workspacePath, 'scripts'));
  });

  test('shell tool blocks commands containing private URLs', async () => {
    const context = await createContext();
    const tool = new ShellTool({ timeoutSec: 3 });

    const blocked = await tool.execute(
      {
        action: 'exec',
        command: 'echo http://127.0.0.1:8080',
      },
      context,
    );

    expect(blocked.ok).toBe(false);
    expect(blocked.error?.code).toBe('COMMAND_NOT_ALLOWED');
    expect(blocked.error?.message).toContain('internal/private URL');
  });

  test('cron tool can add and list jobs', async () => {
    const context = await createContext();
    const tool = new CronTool();

    const added = await tool.execute(
      {
        action: 'add',
        name: 'hourly',
        message: 'check status',
        schedule: {
          kind: 'every',
          everyMs: 60000,
        },
      },
      context,
    );

    expect(added.ok).toBe(true);
    const jobId = added.data?.job && typeof added.data.job === 'object' ? (added.data.job as { id: string }).id : '';
    expect(jobId).toHaveLength(8);

    const list = await tool.execute(
      {
        action: 'list',
        includeDisabled: true,
      },
      context,
    );
    expect(list.ok).toBe(true);
    expect(Array.isArray(list.data?.jobs)).toBe(true);
    expect((list.data?.jobs as unknown[]).length).toBe(1);
  });

  test('message tool publishes to current session target', async () => {
    const context = await createContext();
    const sent: Array<{ channel: string; chatId: string; content: string }> = [];
    const tool = new MessageTool();

    const result = await tool.execute(
      {
        content: 'hello from tool',
      },
      {
        ...context,
        publishMessage: async (message) => {
          sent.push({
            channel: message.channel,
            chatId: message.chatId,
            content: message.content,
          });
        },
      },
    );

    expect(result.ok).toBe(true);
    expect(sent).toEqual([
      {
        channel: 'cli',
        chatId: 'default',
        content: 'hello from tool',
      },
    ]);
  });

  test('message tool returns target error when no target context is available', async () => {
    const context = await createContext();
    const tool = new MessageTool();

    const result = await tool.execute(
      {
        content: 'hello from tool',
      },
      {
        ...context,
        channel: '',
        chatId: '',
      },
    );

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('TARGET_NOT_FOUND');
  });

  test('spawn tool starts background task through handler', async () => {
    const context = await createContext();
    const requests: string[] = [];
    const tool = new SpawnTool();

    const result = await tool.execute(
      {
        task: 'summarize latest commits',
        label: 'summary',
      },
      {
        ...context,
        spawnTask: async (request) => {
          requests.push(`${request.originChannel}:${request.originChatId}:${request.task}`);
          return {
            taskId: 'task-001',
            label: request.label ?? 'default',
            status: 'started',
          };
        },
      },
    );

    expect(result.ok).toBe(true);
    expect(requests).toEqual(['cli:default:summarize latest commits']);
    expect(result.data).toMatchObject({
      taskId: 'task-001',
      status: 'started',
    });
  });
});
