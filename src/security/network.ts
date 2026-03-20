import * as dns from 'node:dns/promises';
import { isIP } from 'node:net';

/**
 * URL 校验结果。
 */
export type UrlValidationResult =
  | {
      ok: true;
      error: '';
    }
  | {
      ok: false;
      error: string;
    };

const URL_RE = /https?:\/\/[^\s"'`;|<>]+/gi;

/**
 * 归一化 URL hostname。
 *
 * 说明：
 * 1. `URL.hostname` 可能返回带方括号的 IPv6 形式。
 * 2. 内部校验与 DNS 查询都需要去掉方括号，才能正确识别地址。
 */
function normalizeHostname(hostname: string): string {
  const match = /^\[(.*)\]$/.exec(hostname);
  return match?.[1] ?? hostname;
}

/**
 * 判断 IPv4 地址是否属于内网或保留地址段。
 */
function isPrivateIpv4(address: string): boolean {
  const parts = address.split('.').map((part) => Number.parseInt(part, 10));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }

  const a = parts[0] ?? Number.NaN;
  const b = parts[1] ?? Number.NaN;
  if (a === 0 || a === 10 || a === 127) {
    return true;
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return true;
  }
  if (a === 169 && b === 254) {
    return true;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true;
  }
  if (a === 192 && b === 168) {
    return true;
  }

  return false;
}

/**
 * 判断 IPv6 地址是否属于内网或保留地址段。
 */
function isPrivateIpv6(address: string): boolean {
  const normalized = address.toLowerCase();
  if (normalized === '::1') {
    return true;
  }
  if (normalized.startsWith('::ffff:')) {
    return isPrivateIpv4(normalized.slice('::ffff:'.length));
  }

  const firstSegment = normalized.split(':', 1)[0] ?? '';
  if (firstSegment.startsWith('fc') || firstSegment.startsWith('fd')) {
    return true;
  }
  if (firstSegment.startsWith('fe8') || firstSegment.startsWith('fe9') || firstSegment.startsWith('fea') || firstSegment.startsWith('feb')) {
    return true;
  }

  return false;
}

/**
 * 判断 IP 地址是否属于内网或保留地址段。
 */
function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    return isPrivateIpv4(address);
  }
  if (family === 6) {
    return isPrivateIpv6(address);
  }
  return false;
}

/**
 * 解析并校验 URL 是否可安全访问。
 *
 * 说明：
 * 1. 需要检查 scheme、hostname 和 DNS 解析结果。
 * 2. 若域名解析到内网地址，则直接拒绝。
 */
export async function validateUrlTarget(url: string): Promise<UrlValidationResult> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'invalid url',
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: `Only http/https allowed, got '${parsed.protocol ? parsed.protocol.replace(/:$/, '') : 'none'}'`,
    };
  }
  const hostname = normalizeHostname(parsed.hostname);
  if (!hostname) {
    return {
      ok: false,
      error: 'Missing hostname',
    };
  }

  try {
    const infos = await dns.lookup(hostname, { all: true, verbatim: true });
    for (const info of infos) {
      if (isPrivateAddress(info.address)) {
        return {
          ok: false,
          error: `Blocked: ${hostname} resolves to private/internal address ${info.address}`,
        };
      }
    }
  } catch {
    return {
      ok: false,
      error: `Cannot resolve hostname: ${hostname}`,
    };
  }

  return {
    ok: true,
    error: '',
  };
}

/**
 * 校验重定向后的最终 URL。
 *
 * 说明：
 * 1. 若重定向目标是私网地址，拒绝继续处理。
 * 2. 若重定向目标暂时无法解析，保持宽松返回，避免误伤正常公网站点。
 */
export async function validateResolvedUrl(url: string): Promise<UrlValidationResult> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return {
      ok: true,
      error: '',
    };
  }

  const hostname = normalizeHostname(parsed.hostname);
  if (!hostname) {
    return {
      ok: true,
      error: '',
    };
  }

  if (isPrivateAddress(hostname)) {
    return {
      ok: false,
      error: `Redirect target is a private address: ${hostname}`,
    };
  }

  try {
    const infos = await dns.lookup(hostname, { all: true, verbatim: true });
    for (const info of infos) {
      if (isPrivateAddress(info.address)) {
        return {
          ok: false,
          error: `Redirect target ${hostname} resolves to private address ${info.address}`,
        };
      }
    }
  } catch {
    return {
      ok: true,
      error: '',
    };
  }

  return {
    ok: true,
    error: '',
  };
}

/**
 * 判断 shell 命令是否包含指向私网地址的 URL。
 */
export async function containsInternalUrl(command: string): Promise<boolean> {
  const matches = command.match(URL_RE);
  if (!matches || matches.length === 0) {
    return false;
  }

  for (const url of matches) {
    const result = await validateUrlTarget(url);
    if (!result.ok) {
      return true;
    }
  }

  return false;
}
