import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { HEARTBEAT_OK_TOKEN, HEARTBEAT_PROMPT, HeartbeatService, isHeartbeatEmpty } from '../../src/heartbeat/index.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.map(async (dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.length = 0;
});

describe('heartbeat runtime compatibility', () => {
  test('isHeartbeatEmpty skips headers/comments/empty checkboxes', () => {
    expect(isHeartbeatEmpty(null)).toBe(true);
    expect(isHeartbeatEmpty('# title\n<!-- comment -->\n- [ ]\n')).toBe(true);
    expect(isHeartbeatEmpty('# title\n- [ ] keep observing logs')).toBe(false);
  });

  test('service triggers heartbeat when file has actionable content', async () => {
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-heartbeat-'));
    tempDirs.push(workspacePath);
    await writeFile(path.join(workspacePath, 'HEARTBEAT.md'), '# TODO\n- [ ] check pending tasks\n', 'utf8');

    const prompts: string[] = [];
    const service = new HeartbeatService({
      workspacePath,
      intervalMs: 20,
      async onHeartbeat(prompt) {
        prompts.push(prompt);
        return HEARTBEAT_OK_TOKEN;
      },
    });

    await service.start();
    await new Promise((resolve) => setTimeout(resolve, 70));
    service.stop();

    expect(prompts.length).toBeGreaterThan(0);
    expect(prompts[0]).toContain(HEARTBEAT_PROMPT);
  });

  test('service skips when heartbeat file has no actionable tasks', async () => {
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-heartbeat-'));
    tempDirs.push(workspacePath);
    await writeFile(path.join(workspacePath, 'HEARTBEAT.md'), '# Empty\n- [ ]\n', 'utf8');

    let calls = 0;
    const service = new HeartbeatService({
      workspacePath,
      intervalMs: 20,
      async onHeartbeat() {
        calls += 1;
        return HEARTBEAT_OK_TOKEN;
      },
    });

    await service.start();
    await new Promise((resolve) => setTimeout(resolve, 70));
    service.stop();

    expect(calls).toBe(0);
  });
});
