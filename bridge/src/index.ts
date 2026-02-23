#!/usr/bin/env node

/**
 * Bridge 启动入口。
 * 默认监听 `ws://localhost:3001`，认证目录 `~/.nanobot/whatsapp-auth`。
 */

import { webcrypto } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { BridgeServer } from './server.js';

if (!globalThis.crypto) {
  // Baileys 在 ESM 运行时需要 crypto polyfill。
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (globalThis as any).crypto = webcrypto;
}

const port = Number.parseInt(process.env.BRIDGE_PORT || '3001', 10);
const authDir = process.env.AUTH_DIR || join(homedir(), '.nanobot', 'whatsapp-auth');
const token = process.env.BRIDGE_TOKEN || undefined;
const server = new BridgeServer(port, authDir, token);

async function shutdown(): Promise<void> {
  try {
    await server.stop();
  } finally {
    process.exit(0);
  }
}

process.on('SIGINT', () => {
  void shutdown();
});
process.on('SIGTERM', () => {
  void shutdown();
});

server.start().catch((error) => {
  const message = error instanceof Error ? error.message : 'unknown_error';
  console.error(`Bridge start failed: ${message}`);
  process.exit(1);
});
