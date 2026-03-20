import path from 'node:path';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * 技能信息摘要。
 */
export interface SkillInfo {
  name: string;
  path: string;
  source: 'workspace' | 'builtin';
}

/**
 * 内置技能目录。
 *
 * 说明：
 * 1. 该常量供 SkillsLoader 与工具层共享，避免各处重复推导路径。
 * 2. 当 workspace 读写被限制时，`read_file` 可显式放行该目录用于读取内置 SKILL.md。
 */
export const BUILTIN_SKILLS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'skills');

/**
 * SkillsLoader 构造参数。
 */
export interface SkillsLoaderOptions {
  builtinSkillsDir?: string;
}

/**
 * 技能加载器：负责枚举、读取与筛选技能文档。
 *
 * 对齐目标：`nanobot/agent/skills.py`。
 */
export class SkillsLoader {
  private readonly workspacePath: string;
  private readonly workspaceSkillsDir: string;
  private readonly builtinSkillsDir: string;

  /**
   * 初始化技能加载器。
   */
  constructor(workspacePath: string, options?: SkillsLoaderOptions) {
    this.workspacePath = workspacePath;
    this.workspaceSkillsDir = path.join(this.workspacePath, 'skills');
    this.builtinSkillsDir = options?.builtinSkillsDir ?? BUILTIN_SKILLS_DIR;
  }

  /**
   * 枚举技能清单。
   *
   * 规则：
   * 1. workspace 技能优先级高于 builtin。
   * 2. 同名技能仅保留 workspace 版本。
   * 3. `filterUnavailable=true` 时过滤掉依赖不满足技能。
   */
  listSkills(filterUnavailable = true): SkillInfo[] {
    const skills: SkillInfo[] = [];
    const seen = new Set<string>();

    if (existsSync(this.workspaceSkillsDir)) {
      for (const entry of readdirSync(this.workspaceSkillsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) {
          continue;
        }
        const skillPath = path.join(this.workspaceSkillsDir, entry.name, 'SKILL.md');
        if (!existsSync(skillPath)) {
          continue;
        }
        skills.push({
          name: entry.name,
          path: skillPath,
          source: 'workspace',
        });
        seen.add(entry.name);
      }
    }

    if (existsSync(this.builtinSkillsDir)) {
      for (const entry of readdirSync(this.builtinSkillsDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || seen.has(entry.name)) {
          continue;
        }
        const skillPath = path.join(this.builtinSkillsDir, entry.name, 'SKILL.md');
        if (!existsSync(skillPath)) {
          continue;
        }
        skills.push({
          name: entry.name,
          path: skillPath,
          source: 'builtin',
        });
        seen.add(entry.name);
      }
    }

    if (!filterUnavailable) {
      return skills;
    }
    return skills.filter((item) => this.checkRequirements(this.getSkillMeta(item.name)));
  }

  /**
   * 按名称加载技能全文。
   */
  loadSkill(name: string): string | null {
    const workspaceFile = path.join(this.workspaceSkillsDir, name, 'SKILL.md');
    if (existsSync(workspaceFile)) {
      return readFileSync(workspaceFile, 'utf8');
    }

    const builtinFile = path.join(this.builtinSkillsDir, name, 'SKILL.md');
    if (existsSync(builtinFile)) {
      return readFileSync(builtinFile, 'utf8');
    }

    return null;
  }

  /**
   * 为指定技能名列表加载完整内容（用于 always 技能）。
   */
  loadSkillsForContext(skillNames: string[]): string {
    const sections: string[] = [];
    for (const name of skillNames) {
      const raw = this.loadSkill(name);
      if (!raw) {
        continue;
      }
      const content = this.stripFrontmatter(raw);
      sections.push(`### Skill: ${name}\n\n${content}`);
    }
    return sections.join('\n\n---\n\n');
  }

  /**
   * 构造技能摘要（progressive loading）。
   */
  buildSkillsSummary(): string {
    const allSkills = this.listSkills(false);
    if (allSkills.length === 0) {
      return '';
    }

    const lines: string[] = ['<skills>'];
    for (const skill of allSkills) {
      const meta = this.getSkillMetadata(skill.name) ?? {};
      const skillMeta = this.parseNanobotMetadata(meta.metadata ?? '');
      const available = this.checkRequirements(skillMeta);
      const description = this.escapeXml(meta.description ?? skill.name);

      lines.push(`  <skill available="${available ? 'true' : 'false'}">`);
      lines.push(`    <name>${this.escapeXml(skill.name)}</name>`);
      lines.push(`    <description>${description}</description>`);
      lines.push(`    <location>${this.escapeXml(skill.path)}</location>`);
      if (!available) {
        const missing = this.getMissingRequirements(skillMeta);
        if (missing.length > 0) {
          lines.push(`    <requires>${this.escapeXml(missing)}</requires>`);
        }
      }
      lines.push('  </skill>');
    }
    lines.push('</skills>');
    return lines.join('\n');
  }

  /**
   * 读取标记为 always=true 且依赖满足的技能。
   */
  getAlwaysSkills(): string[] {
    const result: string[] = [];
    for (const skill of this.listSkills(true)) {
      const meta = this.getSkillMetadata(skill.name) ?? {};
      const skillMeta = this.parseNanobotMetadata(meta.metadata ?? '');
      if (skillMeta.always === true || meta.always === 'true') {
        result.push(skill.name);
      }
    }
    return result;
  }

  /**
   * 读取技能 frontmatter 元数据。
   */
  getSkillMetadata(name: string): Record<string, string> | null {
    const content = this.loadSkill(name);
    if (!content || !content.startsWith('---')) {
      return null;
    }

    const endMarker = content.indexOf('\n---', 3);
    if (endMarker < 0) {
      return null;
    }
    const raw = content.slice(3, endMarker).trim();
    const meta: Record<string, string> = {};
    for (const line of raw.split('\n')) {
      const idx = line.indexOf(':');
      if (idx < 0) {
        continue;
      }
      const key = line.slice(0, idx).trim();
      const value = line.slice(idx + 1).trim().replace(/^['"]|['"]$/g, '');
      if (key.length > 0) {
        meta[key] = value;
      }
    }
    return meta;
  }

  /**
   * 从 frontmatter 的 `metadata` 字段解析 nanobot 扩展元数据。
   */
  private parseNanobotMetadata(raw: string): {
    always?: boolean;
    requires?: { bins?: string[]; env?: string[] };
  } {
    if (!raw) {
      return {};
    }
    try {
      const parsed = JSON.parse(raw) as { nanobot?: { always?: boolean; requires?: { bins?: string[]; env?: string[] } } };
      return parsed.nanobot ?? {};
    } catch {
      return {};
    }
  }

  /**
   * 检查技能依赖是否满足（CLI 与环境变量）。
   */
  private checkRequirements(meta: { requires?: { bins?: string[]; env?: string[] } }): boolean {
    const requires = meta.requires ?? {};
    for (const bin of requires.bins ?? []) {
      if (!this.findOnPath(bin)) {
        return false;
      }
    }
    for (const envKey of requires.env ?? []) {
      if (!process.env[envKey]) {
        return false;
      }
    }
    return true;
  }

  /**
   * 返回缺失依赖描述字符串。
   */
  private getMissingRequirements(meta: { requires?: { bins?: string[]; env?: string[] } }): string {
    const missing: string[] = [];
    const requires = meta.requires ?? {};
    for (const bin of requires.bins ?? []) {
      if (!this.findOnPath(bin)) {
        missing.push(`CLI: ${bin}`);
      }
    }
    for (const envKey of requires.env ?? []) {
      if (!process.env[envKey]) {
        missing.push(`ENV: ${envKey}`);
      }
    }
    return missing.join(', ');
  }

  /**
   * 去掉 markdown frontmatter。
   */
  private stripFrontmatter(content: string): string {
    if (!content.startsWith('---')) {
      return content.trim();
    }
    const endMarker = content.indexOf('\n---', 3);
    if (endMarker < 0) {
      return content.trim();
    }
    return content.slice(endMarker + 4).trim();
  }

  /**
   * 在 PATH 中查找命令。
   */
  private findOnPath(binName: string): boolean {
    const envPath = process.env.PATH ?? '';
    const pathEntries = envPath.split(path.delimiter).filter((item) => item.length > 0);
    const candidates = process.platform === 'win32' ? [binName, `${binName}.exe`, `${binName}.cmd`] : [binName];
    for (const dir of pathEntries) {
      for (const name of candidates) {
        if (existsSync(path.join(dir, name))) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * 转义 XML 字符，避免 summary 结构破坏。
   */
  private escapeXml(text: string): string {
    return text
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;');
  }

  /**
   * 获取技能内部元数据（nanobot 扩展部分）。
   */
  private getSkillMeta(name: string): { requires?: { bins?: string[]; env?: string[] } } {
    const meta = this.getSkillMetadata(name) ?? {};
    return this.parseNanobotMetadata(meta.metadata ?? '');
  }
}
