import { access, chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';

/**
 * 确保目录存在；若不存在则递归创建。
 */
export async function ensureDir(dirPath: string): Promise<void> {
  await mkdir(dirPath, { recursive: true });
}

/**
 * 判断文件或目录是否存在。
 */
export async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * 以 UTF-8 写入文本文件。
 */
export async function writeUtf8File(filePath: string, content: string): Promise<void> {
  await writeFile(filePath, content, 'utf8');
}

/**
 * 以 UTF-8 读取文本文件。
 */
export async function readUtf8File(filePath: string): Promise<string> {
  return readFile(filePath, 'utf8');
}

/**
 * 在非 Windows 平台设置文件权限。
 */
export async function setPosixMode(filePath: string, mode: number): Promise<void> {
  if (process.platform === 'win32') {
    return;
  }
  await chmod(filePath, mode);
}
