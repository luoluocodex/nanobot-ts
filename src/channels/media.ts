import { createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

import { withRequestDispatcher } from './http-client.js';
import { logWarn } from '../utils/logger.js';

function sanitizeFileName(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    return 'file';
  }
  return trimmed.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'file';
}

function inferExtFromContentType(contentType: string | null): string {
  const normalized = (contentType ?? '').toLowerCase();
  if (normalized.includes('jpeg')) {
    return '.jpg';
  }
  if (normalized.includes('png')) {
    return '.png';
  }
  if (normalized.includes('webp')) {
    return '.webp';
  }
  if (normalized.includes('ogg')) {
    return '.ogg';
  }
  if (normalized.includes('mpeg') || normalized.includes('mp3')) {
    return '.mp3';
  }
  if (normalized.includes('wav')) {
    return '.wav';
  }
  if (normalized.includes('pdf')) {
    return '.pdf';
  }
  if (normalized.includes('json')) {
    return '.json';
  }
  return '';
}

/**
 * 下载远程文件到本地媒体目录。
 */
export async function downloadMediaFile(options: {
  url: string;
  channel: string;
  mediaRootDir: string;
  fileHint: string;
  headers?: Record<string, string>;
  maxBytes?: number;
  proxy?: string | null | undefined;
}): Promise<
  | {
      ok: true;
      path: string;
      sizeBytes: number;
      contentType: string;
    }
  | {
      ok: false;
      reason: string;
    }
> {
  const init: RequestInit = {
    method: 'GET',
  };
  if (options.headers) {
    init.headers = options.headers;
  }
  const response = await fetch(options.url, withRequestDispatcher(init, options.proxy));

  if (!response.ok || !response.body) {
    return {
      ok: false,
      reason: `download_failed_http_${response.status}`,
    };
  }

  const contentType = response.headers.get('content-type') ?? '';
  const fileName = sanitizeFileName(options.fileHint);
  const ext = path.extname(fileName) || inferExtFromContentType(contentType);
  const shortId = Math.random().toString(36).slice(2, 10);
  const dir = path.join(options.mediaRootDir, options.channel);
  await mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `${shortId}_${fileName}${ext && !fileName.endsWith(ext) ? ext : ''}`);

  const writable = createWriteStream(filePath);
  const reader = response.body.getReader();
  let sizeBytes = 0;
  const maxBytes = options.maxBytes ?? 20 * 1024 * 1024;

  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      const data = chunk.value;
      sizeBytes += data.byteLength;
      if (sizeBytes > maxBytes) {
        writable.destroy();
        return {
          ok: false,
          reason: 'file_too_large',
        };
      }
      writable.write(Buffer.from(data));
    }
    await new Promise<void>((resolve, reject) => {
      writable.end(() => {
        resolve();
      });
      writable.once('error', reject);
    });
    return {
      ok: true,
      path: filePath,
      sizeBytes,
      contentType,
    };
  } catch (error) {
    logWarn({
      module: 'channels.media',
      action: 'download_failed',
      errorType: error instanceof Error ? error.name : 'UnknownError',
      detail: `url=${options.url}`,
    });
    return {
      ok: false,
      reason: 'download_exception',
    };
  }
}
