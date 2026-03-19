import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { CronStoreRepository } from '../../src/cron/store.js';
import { CronTool } from '../../src/tools/impl/cron.js';
import type { ToolExecutionContext } from '../../src/tools/index.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.map(async (dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.length = 0;
});

async function createContext(): Promise<ToolExecutionContext> {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-cron-tool-'));
  const workspacePath = path.join(homeDir, '.nanobot', 'workspace');
  tempDirs.push(homeDir);
  await mkdir(workspacePath, { recursive: true });
  return {
    workspacePath,
    sessionKey: 'cli:test',
    channel: 'cli',
    chatId: 'test',
    cronStore: new CronStoreRepository(undefined, { homeDir }),
  };
}

describe('cron tool list formatting', () => {
  test('formats schedule timing in a human readable form', () => {
    expect(CronTool._formatTiming({ kind: 'cron', expr: '0 9 * * 1-5', tz: 'America/Denver' })).toBe(
      'cron: 0 9 * * 1-5 (America/Denver)',
    );
    expect(CronTool._formatTiming({ kind: 'every', everyMs: 1_800_000 })).toBe('every 30m');
    expect(CronTool._formatTiming({ kind: 'every', everyMs: 90_000 })).toBe('every 90s');
    expect(CronTool._formatTiming({ kind: 'at', atMs: 1_773_684_000_000 })).toContain('2026-03-16');
  });

  test('formats runtime state with last and next run lines', () => {
    const lines = CronTool._formatState({
      lastRunAtMs: 1_773_673_200_000,
      lastStatus: 'error',
      lastError: 'timeout',
      nextRunAtMs: 1_773_684_000_000,
    });

    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('Last run:');
    expect(lines[0]).toContain('error');
    expect(lines[0]).toContain('timeout');
    expect(lines[1]).toContain('Next run:');
  });

  test('list action returns structured jobs and readable summary', async () => {
    const context = await createContext();
    const tool = new CronTool();

    const added = await tool.execute(
      {
        action: 'add',
        name: 'Morning scan',
        message: 'scan',
        schedule: {
          kind: 'cron',
          expr: '0 9 * * 1-5',
          tz: 'America/Denver',
        },
      },
      context,
    );
    expect(added.ok).toBe(true);

    const list = await tool.execute(
      {
        action: 'list',
        includeDisabled: true,
      },
      context,
    );

    expect(list.ok).toBe(true);
    expect(Array.isArray(list.data?.jobs)).toBe(true);
    expect(String(list.data?.summary)).toContain('Scheduled jobs:');
    expect(String(list.data?.summary)).toContain('cron: 0 9 * * 1-5 (America/Denver)');
  });
});
