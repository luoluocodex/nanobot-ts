import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { CronStoreRepository } from '../../src/cron/store.js';
import { CronTool, FilesystemTool, ShellTool } from '../../src/tools/index.js';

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
});
