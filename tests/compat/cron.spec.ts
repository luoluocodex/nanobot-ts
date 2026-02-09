import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { CronService, CronStoreRepository, toCronOutbound } from '../../src/cron/index.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.map(async (dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.length = 0;
});

describe('cron store compatibility', () => {
  test('loads empty store when jobs file does not exist', async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-cron-home-'));
    tempDirs.push(homeDir);

    const repo = new CronStoreRepository(undefined, { homeDir });
    const store = await repo.load();

    expect(store.version).toBe(1);
    expect(store.jobs).toEqual([]);
    expect(repo.getStorePath()).toBe(path.join(homeDir, '.nanobot', 'cron', 'jobs.json'));
  });

  test('persists and reloads jobs in upstream-compatible shape', async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-cron-home-'));
    tempDirs.push(homeDir);

    const repo = new CronStoreRepository(undefined, { homeDir });
    const job = await repo.addJob({
      name: 'hourly',
      schedule: { kind: 'every', everyMs: 3600000 },
      message: 'check status',
      deliver: false,
    });

    expect(job.id).toHaveLength(8);

    const raw = await readFile(repo.getStorePath(), 'utf8');
    const data = JSON.parse(raw) as { version: number; jobs: Array<{ schedule: { everyMs: number } }> };
    expect(data.version).toBe(1);
    expect(data.jobs[0]?.schedule.everyMs).toBe(3600000);

    const loaded = await repo.load();
    expect(loaded.jobs).toHaveLength(1);
    expect(loaded.jobs[0]?.name).toBe('hourly');
  });

  test('loads fixture jobs file', async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-cron-home-'));
    tempDirs.push(homeDir);

    const cronDir = path.join(homeDir, '.nanobot', 'cron');
    await mkdir(cronDir, { recursive: true });

    const fixturePath = path.join(
      process.cwd(),
      'migration',
      'fixtures',
      'compat-samples',
      'cron',
      'jobs.sample.json',
    );
    const fixtureText = await readFile(fixturePath, 'utf8');
    await writeFile(path.join(cronDir, 'jobs.json'), fixtureText, 'utf8');

    const repo = new CronStoreRepository(undefined, { homeDir });
    const jobs = await repo.listJobs(true);

    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.id).toBe('abc12345');
    expect(jobs[0]?.payload.channel).toBe('telegram');
    expect(jobs[0]?.schedule.kind).toBe('cron');
  });

  test('cron service executes due every jobs and updates state', async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-cron-home-'));
    tempDirs.push(homeDir);

    const repo = new CronStoreRepository(undefined, { homeDir });
    const job = await repo.addJob({
      name: 'fast-job',
      schedule: { kind: 'every', everyMs: 20 },
      message: 'ping',
      deliver: true,
      channel: 'telegram',
      to: 'chat-1',
    });

    let calls = 0;
    const service = new CronService({
      store: repo,
      async onJob(currentJob) {
        if (currentJob.id === job.id) {
          calls += 1;
        }
        return { content: 'ok' };
      },
    });

    await service.start();
    await new Promise((resolve) => setTimeout(resolve, 90));
    service.stop();

    expect(calls).toBeGreaterThan(0);
    const loaded = await repo.load();
    const found = loaded.jobs.find((item) => item.id === job.id);
    expect(found?.state.lastStatus).toBe('ok');
    expect(typeof found?.state.lastRunAtMs).toBe('number');
  });

  test('toCronOutbound builds outbound payload only when deliver target exists', async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-cron-home-'));
    tempDirs.push(homeDir);

    const repo = new CronStoreRepository(undefined, { homeDir });
    const withDeliver = await repo.addJob({
      name: 'deliver',
      schedule: { kind: 'every', everyMs: 1000 },
      message: 'hello',
      deliver: true,
      channel: 'telegram',
      to: 'u100',
    });
    const withoutDeliver = await repo.addJob({
      name: 'no-deliver',
      schedule: { kind: 'every', everyMs: 1000 },
      message: 'hello',
      deliver: false,
    });

    const outbound = toCronOutbound(withDeliver, 'done');
    expect(outbound).not.toBeNull();
    expect(outbound?.channel).toBe('telegram');
    expect(outbound?.chatId).toBe('u100');

    expect(toCronOutbound(withoutDeliver, 'done')).toBeNull();
  });
});
