import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { SessionManager } from '../../src/session/index.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.map(async (dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.length = 0;
});

describe('session store compatibility', () => {
  test('writes upstream-compatible jsonl format', async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-session-home-'));
    tempDirs.push(homeDir);

    const manager = new SessionManager(path.join(homeDir, '.nanobot', 'workspace'), { homeDir });
    const session = await manager.getOrCreate('telegram:123');
    session.metadata = { source: 'test' };
    session.addMessage('user', 'hello');
    session.addMessage('assistant', 'hi');
    await manager.save(session);

    const sessionFile = path.join(homeDir, '.nanobot', 'sessions', 'telegram_123.jsonl');
    const text = await readFile(sessionFile, 'utf8');
    const lines = text.trim().split('\n');

    const metadata = JSON.parse(lines[0] ?? '{}') as {
      _type: string;
      key: string;
      metadata: { source: string };
      last_consolidated: number;
    };
    expect(metadata._type).toBe('metadata');
    expect(metadata.key).toBe('telegram:123');
    expect(metadata.metadata.source).toBe('test');
    expect(metadata.last_consolidated).toBe(0);

    const loaded = await manager.getOrCreate('telegram:123');
    expect(loaded.messages).toHaveLength(2);
    expect(loaded.lastConsolidated).toBe(0);
    expect(loaded.getHistory()).toEqual([
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi' },
    ]);
  });

  test('loads fixture session file and supports listSessions', async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-session-home-'));
    tempDirs.push(homeDir);

    const sessionsDir = path.join(homeDir, '.nanobot', 'sessions');
    await mkdir(sessionsDir, { recursive: true });

    const fixturePath = path.join(
      process.cwd(),
      'migration',
      'fixtures',
      'compat-samples',
      'session',
      'sample_session.jsonl',
    );
    const fixtureText = await readFile(fixturePath, 'utf8');
    await writeFile(path.join(sessionsDir, 'telegram_456.jsonl'), fixtureText, 'utf8');

    const manager = new SessionManager(path.join(homeDir, '.nanobot', 'workspace'), { homeDir });
    const loaded = await manager.getOrCreate('telegram:456');
    expect(loaded.metadata.source).toBe('fixture');
    expect(loaded.messages[0]?.content).toBe('hello');

    const list = await manager.listSessions();
    expect(list.some((item) => item.key === 'telegram:456')).toBe(true);
  });

  test('getHistory trims orphan tool results after a valid tool turn', async () => {
    const homeDir = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-session-home-'));
    tempDirs.push(homeDir);

    const manager = new SessionManager(path.join(homeDir, '.nanobot', 'workspace'), { homeDir });
    const session = await manager.getOrCreate('telegram:789');
    session.addMessage('user', 'start');
    session.addMessage('assistant', '', {
      tool_calls: [
        {
          id: 'call_1',
          type: 'function',
          function: {
            name: 'filesystem',
            arguments: '{"action":"read_file","path":"README.md"}',
          },
        },
      ],
    });
    session.addMessage('tool', '{"ok":true}', {
      tool_call_id: 'call_1',
      name: 'filesystem',
    });
    session.addMessage('tool', '{"ok":false}', {
      tool_call_id: 'call_orphan',
      name: 'filesystem',
    });
    session.addMessage('user', 'next');
    session.addMessage('assistant', 'final');

    expect(session.getHistory()).toEqual([
      { role: 'user', content: 'next' },
      { role: 'assistant', content: 'final' },
    ]);
  });
});
