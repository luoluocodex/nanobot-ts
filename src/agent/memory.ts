import path from 'node:path';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

import { ensureDir, pathExists } from '../utils/fs.js';

/**
 * Agent 持久化记忆存储。
 *
 * 设计目标：
 * 1. 对齐上游 `nanobot/agent/memory.py` 的核心语义。
 * 2. 提供长期记忆（`MEMORY.md`）与日记记忆（`memory/YYYY-MM-DD.md`）双通道。
 * 3. 面向教学场景，方法命名保持直观可读。
 */
export class MemoryStore {
  private readonly workspacePath: string;
  private readonly memoryDir: string;
  private readonly memoryFile: string;

  /**
   * 初始化记忆存储。
   *
   * @param workspacePath 当前工作区绝对路径
   */
  constructor(workspacePath: string) {
    this.workspacePath = workspacePath;
    this.memoryDir = path.join(this.workspacePath, 'memory');
    this.memoryFile = path.join(this.memoryDir, 'MEMORY.md');
  }

  /**
   * 获取今天日期（YYYY-MM-DD）。
   */
  private todayDate(): string {
    return new Date().toISOString().slice(0, 10);
  }

  /**
   * 获取某一天对应的记忆文件路径。
   */
  getDayFile(date = this.todayDate()): string {
    return path.join(this.memoryDir, `${date}.md`);
  }

  /**
   * 读取当天记忆内容。
   */
  async readToday(): Promise<string> {
    await ensureDir(this.memoryDir);
    const todayFile = this.getDayFile();
    if (!(await pathExists(todayFile))) {
      return '';
    }
    return readFileSync(todayFile, 'utf8');
  }

  /**
   * 追加写入当天记忆。
   *
   * 规则：
   * 1. 文件不存在时自动创建并写入日期标题。
   * 2. 文件存在时在末尾追加内容。
   */
  async appendToday(content: string): Promise<void> {
    await ensureDir(this.memoryDir);
    const todayFile = this.getDayFile();
    if (!(await pathExists(todayFile))) {
      const normalized = `# ${this.todayDate()}\n\n${content}`.trimEnd() + '\n';
      writeFileSync(todayFile, normalized, 'utf8');
      return;
    }
    const existing = readFileSync(todayFile, 'utf8').trimEnd();
    const merged = `${existing}\n\n${content}`.trimEnd() + '\n';
    writeFileSync(todayFile, merged, 'utf8');
  }

  /**
   * 读取长期记忆（MEMORY.md）。
   */
  async readLongTerm(): Promise<string> {
    await ensureDir(this.memoryDir);
    if (!(await pathExists(this.memoryFile))) {
      return '';
    }
    return readFileSync(this.memoryFile, 'utf8');
  }

  /**
   * 覆写长期记忆（MEMORY.md）。
   */
  async writeLongTerm(content: string): Promise<void> {
    await ensureDir(this.memoryDir);
    writeFileSync(this.memoryFile, content, 'utf8');
  }

  /**
   * 获取最近 N 天记忆内容拼接结果（按日期倒序）。
   */
  async getRecentMemories(days = 7): Promise<string> {
    await ensureDir(this.memoryDir);
    const pieces: string[] = [];

    for (let i = 0; i < days; i += 1) {
      const date = new Date();
      date.setDate(date.getDate() - i);
      const dateKey = date.toISOString().slice(0, 10);
      const filePath = this.getDayFile(dateKey);
      if (await pathExists(filePath)) {
        pieces.push(readFileSync(filePath, 'utf8'));
      }
    }

    return pieces.join('\n\n---\n\n');
  }

  /**
   * 列出全部日记记忆文件（按日期倒序）。
   */
  async listMemoryFiles(): Promise<string[]> {
    await ensureDir(this.memoryDir);
    const files = readdirSync(this.memoryDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /^\d{4}-\d{2}-\d{2}\.md$/.test(entry.name))
      .map((entry) => path.join(this.memoryDir, entry.name));
    files.sort((a, b) => b.localeCompare(a));
    return files;
  }

  /**
   * 生成可注入 system prompt 的记忆上下文。
   */
  async getMemoryContext(): Promise<string> {
    const blocks: string[] = [];
    const longTerm = (await this.readLongTerm()).trim();
    if (longTerm.length > 0) {
      blocks.push(`## Long-term Memory\n${longTerm}`);
    }
    const today = (await this.readToday()).trim();
    if (today.length > 0) {
      blocks.push(`## Today's Notes\n${today}`);
    }
    return blocks.join('\n\n');
  }
}

