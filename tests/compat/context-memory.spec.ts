import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { ContextBuilder, MemoryStore } from '../../src/agent/index.js';
import { ensureDir } from '../../src/utils/fs.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.map(async (dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.length = 0;
});

describe('agent context and memory compatibility', () => {
  test('memory store writes and reads long-term and daily notes', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-memory-'));
    tempDirs.push(workspace);

    const store = new MemoryStore(workspace);
    await store.writeLongTerm('remember this');
    await store.appendToday('today note');

    const longTerm = await store.readLongTerm();
    const today = await store.readToday();
    const context = await store.getMemoryContext();

    expect(longTerm).toBe('remember this');
    expect(today).toContain('today note');
    expect(context).toContain('Long-term Memory');
    expect(context).toContain("Today's Notes");
  });

  test('context builder composes bootstrap, memory and history into messages', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-context-'));
    tempDirs.push(workspace);

    await ensureDir(path.join(workspace, 'memory'));
    await writeFile(path.join(workspace, 'AGENTS.md'), '# AGENTS\nUse concise replies\n', 'utf8');
    await writeFile(path.join(workspace, 'memory', 'MEMORY.md'), 'Known user preference', 'utf8');

    const builder = new ContextBuilder(workspace);
    const messages = await builder.buildConversationMessages(
      [
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: 'hi' },
      ],
      { channel: 'telegram', chatId: 'chat-1' },
    );

    expect(messages[0]?.role).toBe('system');
    expect(messages[0]?.content).toContain('AGENTS.md');
    expect(messages[0]?.content).toContain('Known user preference');
    expect(messages[0]?.content).toContain('Channel: telegram');
    expect(messages[1]).toEqual({ role: 'user', content: 'hello' });
    expect(messages[2]).toEqual({ role: 'assistant', content: 'hi' });

    const memoryPath = path.join(workspace, 'memory', 'MEMORY.md');
    const raw = await readFile(memoryPath, 'utf8');
    expect(raw).toContain('Known user preference');
  });

  test('context builder preserves tool_call fields in history messages', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-context-tool-history-'));
    tempDirs.push(workspace);

    const builder = new ContextBuilder(workspace);
    const messages = await builder.buildConversationMessages([
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'call_legacy',
            type: 'function',
            function: {
              name: 'filesystem',
              arguments: '{"action":"read_file","path":"README.md"}',
            },
          },
        ],
      },
      {
        role: 'tool',
        content: '{"ok":true}',
        tool_call_id: 'call_legacy',
        name: 'filesystem',
      },
    ]);

    expect(messages[1]?.role).toBe('assistant');
    expect(messages[1]?.tool_calls?.[0]?.id).toBe('call_legacy');
    expect(messages[2]).toEqual({
      role: 'tool',
      content: '{"ok":true}',
      tool_call_id: 'call_legacy',
      name: 'filesystem',
    });
  });
});
