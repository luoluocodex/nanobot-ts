import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { ContextBuilder, SkillsLoader } from '../../src/agent/index.js';
import { ensureDir } from '../../src/utils/fs.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.map(async (dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.length = 0;
});

describe('skills loader compatibility', () => {
  test('loads workspace and builtin skills, and filters unavailable skills', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-skills-workspace-'));
    const builtin = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-skills-builtin-'));
    tempDirs.push(workspace, builtin);

    await ensureDir(path.join(workspace, 'skills', 'weather'));
    await writeFile(
      path.join(workspace, 'skills', 'weather', 'SKILL.md'),
      [
        '---',
        "description: 'Weather helper'",
        "metadata: '{\"nanobot\":{\"always\":true}}'",
        '---',
        '',
        '# Weather Skill',
      ].join('\n'),
      'utf8',
    );

    await ensureDir(path.join(builtin, 'cron'));
    await writeFile(
      path.join(builtin, 'cron', 'SKILL.md'),
      [
        '---',
        "description: 'Cron helper'",
        "metadata: '{\"nanobot\":{\"requires\":{\"env\":[\"NANOBOT_TEST_MISSING_ENV\"]}}}'",
        '---',
        '',
        '# Cron Skill',
      ].join('\n'),
      'utf8',
    );

    const loader = new SkillsLoader(workspace, { builtinSkillsDir: builtin });
    const allSkills = loader.listSkills(false).map((item) => item.name).sort();
    expect(allSkills).toEqual(['cron', 'weather']);

    const availableSkills = loader.listSkills(true).map((item) => item.name);
    expect(availableSkills).toEqual(['weather']);
    expect(loader.getAlwaysSkills()).toEqual(['weather']);

    const summary = loader.buildSkillsSummary();
    expect(summary).toContain('<skill available="false">');
    expect(summary).toContain('NANOBOT_TEST_MISSING_ENV');
  });

  test('context builder includes skill summary and always skill content', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-context-skills-'));
    const builtin = await mkdtemp(path.join(os.tmpdir(), 'nanobot-ts-context-skills-builtin-'));
    tempDirs.push(workspace, builtin);

    await ensureDir(path.join(workspace, 'skills', 'weather'));
    await writeFile(
      path.join(workspace, 'skills', 'weather', 'SKILL.md'),
      [
        '---',
        "description: 'Weather helper'",
        "metadata: '{\"nanobot\":{\"always\":true}}'",
        '---',
        '',
        'Always available weather skill content.',
      ].join('\n'),
      'utf8',
    );

    const loader = new SkillsLoader(workspace, { builtinSkillsDir: builtin });
    const builder = new ContextBuilder(workspace, { skillsLoader: loader });
    const systemPrompt = await builder.buildSystemPrompt({ channel: 'telegram', chatId: 'skill-chat' });

    expect(systemPrompt).toContain('# Active Skills');
    expect(systemPrompt).toContain('Always available weather skill content.');
    expect(systemPrompt).toContain('<skills>');
    expect(systemPrompt).not.toContain('Channel: telegram');
  });
});
