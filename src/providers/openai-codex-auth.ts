import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { open, stat, unlink } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

import { ensureDir, pathExists, readUtf8File, setPosixMode, writeUtf8File } from '../utils/fs.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { expandHomePath, getHomeDir, type PathResolveOptions } from '../utils/paths.js';

const OPENAI_CODEX_PROVIDER = {
  clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
  authorizeUrl: 'https://auth.openai.com/oauth/authorize',
  tokenUrl: 'https://auth.openai.com/oauth/token',
  redirectUri: 'http://localhost:1455/auth/callback',
  scope: 'openid profile email offline_access',
  jwtClaimPath: 'https://api.openai.com/auth',
  accountIdClaim: 'chatgpt_account_id',
  defaultOriginator: 'nanobot',
  tokenFilename: 'codex.json',
} as const;

const LEGACY_CODEX_CLI_RELATIVE_PATH = path.join('.codex', 'auth.json');
const LOCK_WAIT_MS = 100;
const LOCK_TIMEOUT_MS = 5000;

/**
 * OpenAI Codex OAuth token 结构。
 */
export interface OpenAICodexToken {
  access: string;
  refresh: string;
  expires: number;
  accountId: string | null;
}

/**
 * OAuth token 存储抽象。
 */
export interface OpenAICodexTokenStorage {
  load(): Promise<OpenAICodexToken | null>;
  save(token: OpenAICodexToken): Promise<void>;
  getTokenPath(): string;
}

/**
 * 交互式登录参数。
 */
export interface OpenAICodexLoginOptions {
  printFn?: (message: string) => void;
  promptFn?: (message: string) => Promise<string>;
  fetchImpl?: typeof fetch;
  storage?: OpenAICodexTokenStorage;
  originator?: string;
  pathOptions?: PathResolveOptions;
}

/**
 * 解析 `oauth-cli-kit` 兼容 token 文件路径。
 */
export function resolveOpenAICodexTokenPath(options?: PathResolveOptions): string {
  const override = process.env.OAUTH_CLI_KIT_TOKEN_PATH?.trim();
  if (override) {
    return expandHomePath(override, options);
  }

  const xdgDataHome = process.env.XDG_DATA_HOME?.trim();
  const baseDir = xdgDataHome
    ? expandHomePath(xdgDataHome, options)
    : path.join(getHomeDir(options), '.local', 'share');
  return path.join(baseDir, 'oauth-cli-kit', 'auth', OPENAI_CODEX_PROVIDER.tokenFilename);
}

/**
 * 解析历史 `codex` CLI token 文件路径。
 */
export function resolveLegacyCodexCliAuthPath(options?: PathResolveOptions): string {
  return path.join(getHomeDir(options), LEGACY_CODEX_CLI_RELATIVE_PATH);
}

function base64UrlEncode(buffer: Buffer): string {
  return buffer.toString('base64url');
}

function decodeJwtPayload(accessToken: string): Record<string, unknown> {
  const parts = accessToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid JWT token');
  }

  const payload = Buffer.from(parts[1] ?? '', 'base64url').toString('utf8');
  return JSON.parse(payload) as Record<string, unknown>;
}

function decodeAccountId(accessToken: string): string | null {
  const payload = decodeJwtPayload(accessToken);
  const authValue = payload[OPENAI_CODEX_PROVIDER.jwtClaimPath];
  if (!authValue || typeof authValue !== 'object' || Array.isArray(authValue)) {
    return null;
  }

  const accountId = (authValue as Record<string, unknown>)[OPENAI_CODEX_PROVIDER.accountIdClaim];
  if (typeof accountId !== 'string' || accountId.trim().length === 0) {
    return null;
  }
  return accountId;
}

function parseTokenPayload(payload: unknown): { access: string; refresh: string; expiresIn: number } {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Token response missing fields');
  }

  const record = payload as Record<string, unknown>;
  const access = record.access_token;
  const refresh = record.refresh_token;
  const expiresIn = record.expires_in;
  if (typeof access !== 'string' || typeof refresh !== 'string' || typeof expiresIn !== 'number') {
    throw new Error('Token response missing fields');
  }

  return { access, refresh, expiresIn };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function readTokenFile(filePath: string): Promise<OpenAICodexToken | null> {
  if (!(await pathExists(filePath))) {
    return null;
  }

  try {
    const raw = await readUtf8File(filePath);
    const data = JSON.parse(raw) as Record<string, unknown>;
    if (typeof data.access !== 'string' || typeof data.refresh !== 'string') {
      return null;
    }

    const expires = Number(data.expires);
    if (!Number.isFinite(expires)) {
      return null;
    }

    return {
      access: data.access,
      refresh: data.refresh,
      expires,
      accountId: typeof data.account_id === 'string' ? data.account_id : null,
    };
  } catch {
    return null;
  }
}

async function writeTokenFile(filePath: string, token: OpenAICodexToken): Promise<void> {
  await ensureDir(path.dirname(filePath));
  const payload: Record<string, unknown> = {
    access: token.access,
    refresh: token.refresh,
    expires: token.expires,
  };
  if (token.accountId) {
    payload.account_id = token.accountId;
  }

  await writeUtf8File(filePath, `${JSON.stringify(payload, null, 2)}\n`);
  await setPosixMode(filePath, 0o600);
}

async function importLegacyCodexCliToken(
  targetPath: string,
  options?: PathResolveOptions,
): Promise<OpenAICodexToken | null> {
  const legacyPath = resolveLegacyCodexCliAuthPath(options);
  if (!(await pathExists(legacyPath))) {
    return null;
  }

  try {
    const raw = await readUtf8File(legacyPath);
    const data = JSON.parse(raw) as Record<string, unknown>;
    const tokens = data.tokens;
    if (!tokens || typeof tokens !== 'object' || Array.isArray(tokens)) {
      return null;
    }

    const record = tokens as Record<string, unknown>;
    const access = record.access_token;
    const refresh = record.refresh_token;
    const accountId = record.account_id;
    if (typeof access !== 'string' || typeof refresh !== 'string' || typeof accountId !== 'string') {
      return null;
    }

    const imported: OpenAICodexToken = {
      access,
      refresh,
      expires: (await stat(legacyPath)).mtimeMs + 60 * 60 * 1000,
      accountId,
    };
    await writeTokenFile(targetPath, imported);
    logInfo({
      module: 'providers.openai_codex_auth',
      action: 'import_legacy_codex_token',
      detail: `target=${targetPath}`,
    });
    return imported;
  } catch {
    return null;
  }
}

async function withFileLock<T>(lockPath: string, handler: () => Promise<T>): Promise<T> {
  const startedAt = Date.now();
  let fileHandle: Awaited<ReturnType<typeof open>> | null = null;

  while (!fileHandle) {
    try {
      await ensureDir(path.dirname(lockPath));
      fileHandle = await open(lockPath, 'wx');
      await fileHandle.writeFile(`${process.pid}\n`, 'utf8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST' || Date.now() - startedAt >= LOCK_TIMEOUT_MS) {
        throw error;
      }
      await sleep(LOCK_WAIT_MS);
    }
  }

  try {
    return await handler();
  } finally {
    try {
      await fileHandle.close();
    } catch {
      // 锁句柄关闭失败时忽略，避免影响主流程。
    }
    try {
      await unlink(lockPath);
    } catch {
      // 锁文件清理失败时忽略，避免影响主流程。
    }
  }
}

async function postTokenRequest(fetchImpl: typeof fetch, body: URLSearchParams): Promise<OpenAICodexToken> {
  const response = await fetchImpl(OPENAI_CODEX_PROVIDER.tokenUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Token request failed: ${response.status} ${text}`);
  }

  const payload = parseTokenPayload(await response.json());
  return {
    access: payload.access,
    refresh: payload.refresh,
    expires: Date.now() + payload.expiresIn * 1000,
    accountId: decodeAccountId(payload.access),
  };
}

function parseAuthorizationInput(raw: string): { code: string | null; state: string | null } {
  const value = raw.trim();
  if (!value) {
    return { code: null, state: null };
  }

  try {
    const parsedUrl = new URL(value);
    const code = parsedUrl.searchParams.get('code');
    const state = parsedUrl.searchParams.get('state');
    if (code) {
      return { code, state };
    }
  } catch {
    // 允许直接粘贴 code 或 code#state。
  }

  if (value.includes('#')) {
    const [code, state] = value.split('#', 2);
    return {
      code: code || null,
      state: state || null,
    };
  }

  if (value.includes('code=')) {
    const params = new URLSearchParams(value);
    return {
      code: params.get('code'),
      state: params.get('state'),
    };
  }

  return { code: value, state: null };
}

async function promptForInput(message: string): Promise<string> {
  const rl = createInterface({ input, output });
  try {
    return await rl.question(message);
  } finally {
    rl.close();
  }
}

function maybeOpenBrowser(url: string): void {
  const command =
    process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];

  try {
    const child = spawn(command, args, {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
  } catch {
    // 浏览器无法自动打开时，控制台已打印 URL。
  }
}

async function startLocalCallbackServer(expectedState: string): Promise<{
  waitForCode: Promise<string>;
  close: () => Promise<void>;
}> {
  let resolveCode!: (code: string) => void;
  let rejectCode!: (error: Error) => void;
  const waitForCode = new Promise<string>((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });

  const server = http.createServer((request, response) => {
    try {
      const requestUrl = new URL(request.url ?? '/', OPENAI_CODEX_PROVIDER.redirectUri);
      if (requestUrl.pathname !== '/auth/callback') {
        response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end('Not found');
        return;
      }

      const state = requestUrl.searchParams.get('state');
      const code = requestUrl.searchParams.get('code');
      if (state !== expectedState) {
        response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end('State mismatch');
        return;
      }
      if (!code) {
        response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end('Missing code');
        return;
      }

      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        Connection: 'close',
      });
      response.end(
        '<!doctype html><html lang="en"><head><meta charset="utf-8" /></head><body><p>Authentication successful. Return to your terminal to continue.</p></body></html>',
      );
      resolveCode(code);
    } catch (error) {
      response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Internal error');
      rejectCode(error instanceof Error ? error : new Error('callback_failed'));
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(1455, resolve);
  });

  return {
    waitForCode,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    },
  };
}

/**
 * 兼容 `oauth-cli-kit` 的文件 token 存储。
 */
export class OpenAICodexFileTokenStorage implements OpenAICodexTokenStorage {
  private readonly tokenPath: string;
  private readonly importLegacyCodexCli: boolean;
  private readonly pathOptions: PathResolveOptions | undefined;

  constructor(options: PathResolveOptions & { tokenPath?: string; importLegacyCodexCli?: boolean } = {}) {
    this.tokenPath = options.tokenPath
      ? expandHomePath(options.tokenPath, options)
      : resolveOpenAICodexTokenPath(options);
    this.importLegacyCodexCli = options.importLegacyCodexCli ?? true;
    this.pathOptions = options;
  }

  /**
   * 返回 token 文件路径。
   */
  getTokenPath(): string {
    return this.tokenPath;
  }

  /**
   * 读取 token；必要时自动导入历史 `codex` CLI 数据。
   */
  async load(): Promise<OpenAICodexToken | null> {
    const token = await readTokenFile(this.tokenPath);
    if (token) {
      return token;
    }
    if (!this.importLegacyCodexCli) {
      return null;
    }
    return await importLegacyCodexCliToken(this.tokenPath, this.pathOptions);
  }

  /**
   * 写入 token 文件。
   */
  async save(token: OpenAICodexToken): Promise<void> {
    await writeTokenFile(this.tokenPath, token);
  }
}

/**
 * 获取可用的 OpenAI Codex token；必要时自动刷新。
 */
export async function getOpenAICodexToken(options: {
  storage?: OpenAICodexTokenStorage;
  fetchImpl?: typeof fetch;
  minTtlSeconds?: number;
  pathOptions?: PathResolveOptions;
} = {}): Promise<OpenAICodexToken> {
  const storage = options.storage ?? new OpenAICodexFileTokenStorage(options.pathOptions);
  const fetchImpl = options.fetchImpl ?? fetch;
  const minTtlMs = (options.minTtlSeconds ?? 60) * 1000;
  const existing = await storage.load();
  if (!existing) {
    throw new Error('OAuth credentials not found. Run: nanobot provider login openai-codex');
  }

  if (existing.expires - Date.now() > minTtlMs) {
    return existing;
  }

  const lockPath = `${storage.getTokenPath()}.lock`;
  return await withFileLock(lockPath, async () => {
    const latest = (await storage.load()) ?? existing;
    if (latest.expires - Date.now() > minTtlMs) {
      return latest;
    }

    try {
      const refreshed = await postTokenRequest(
        fetchImpl,
        new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: latest.refresh,
          client_id: OPENAI_CODEX_PROVIDER.clientId,
        }),
      );
      await storage.save(refreshed);
      logInfo({
        module: 'providers.openai_codex_auth',
        action: 'refresh_token',
        detail: `path=${storage.getTokenPath()}`,
      });
      return refreshed;
    } catch (error) {
      const reloaded = await storage.load();
      if (reloaded && reloaded.expires - Date.now() > 0) {
        return reloaded;
      }
      throw error;
    }
  });
}

/**
 * 执行 OpenAI Codex 交互式 OAuth 登录。
 */
export async function loginOpenAICodexInteractive(options: OpenAICodexLoginOptions = {}): Promise<OpenAICodexToken> {
  const printFn = options.printFn ?? ((message: string) => console.log(message));
  const promptFn = options.promptFn ?? promptForInput;
  const fetchImpl = options.fetchImpl ?? fetch;
  const storage = options.storage ?? new OpenAICodexFileTokenStorage(options.pathOptions);
  const verifier = base64UrlEncode(crypto.randomBytes(32));
  const challenge = base64UrlEncode(crypto.createHash('sha256').update(verifier).digest());
  const state = base64UrlEncode(crypto.randomBytes(16));
  const originator = options.originator ?? OPENAI_CODEX_PROVIDER.defaultOriginator;
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: OPENAI_CODEX_PROVIDER.clientId,
    redirect_uri: OPENAI_CODEX_PROVIDER.redirectUri,
    scope: OPENAI_CODEX_PROVIDER.scope,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    id_token_add_organizations: 'true',
    codex_cli_simplified_flow: 'true',
    originator,
  });
  const authorizeUrl = `${OPENAI_CODEX_PROVIDER.authorizeUrl}?${params.toString()}`;

  let server:
    | {
        waitForCode: Promise<string>;
        close: () => Promise<void>;
      }
    | null = null;

  try {
    try {
      server = await startLocalCallbackServer(state);
    } catch (error) {
      logWarn({
        module: 'providers.openai_codex_auth',
        action: 'start_callback_server_failed',
        errorType: error instanceof Error ? error.name : 'UnknownError',
      });
    }

    printFn('A browser window will open for login. If it does not, open this URL manually:');
    printFn(authorizeUrl);
    maybeOpenBrowser(authorizeUrl);

    let code: string | null = null;
    if (server) {
      printFn('Waiting for browser callback on http://localhost:1455/auth/callback ...');
      code = await Promise.race([server.waitForCode, sleep(120000).then(() => null)]);
    }

    if (!code) {
      const raw = await promptFn('Please paste the callback URL or authorization code: ');
      const parsed = parseAuthorizationInput(raw);
      if (parsed.state && parsed.state !== state) {
        throw new Error('State validation failed.');
      }
      code = parsed.code;
    }

    if (!code) {
      throw new Error('Authorization code not found.');
    }

    const token = await postTokenRequest(
      fetchImpl,
      new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: OPENAI_CODEX_PROVIDER.clientId,
        code,
        code_verifier: verifier,
        redirect_uri: OPENAI_CODEX_PROVIDER.redirectUri,
      }),
    );
    await storage.save(token);
    return token;
  } finally {
    if (server) {
      try {
        await server.close();
      } catch {
        // 关闭回调服务失败时忽略，避免影响登录结果。
      }
    }
  }
}
