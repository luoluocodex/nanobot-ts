import { Command } from 'commander';

import { AgentLoop } from '../../agent/index.js';
import { MessageBus } from '../../bus/index.js';
import { ChannelManager } from '../../channels/index.js';
import { loadConfig } from '../../config/loader.js';
import { GatewayServer } from '../../gateway/index.js';
import { resolveWorkspacePath } from '../../utils/paths.js';

/**
 * 解析正整数参数，失败时回退到给定默认值。
 */
function parsePositiveInteger(value: string, fallback: number): number {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

/**
 * 注册 `gateway` 命令。
 */
export function registerGatewayCommand(program: Command): void {
  program
    .command('gateway')
    .description('Start gateway websocket bridge')
    .option('--host <host>', 'Gateway host, default from config.gateway.host')
    .option('-p, --port <number>', 'Gateway port, default from config.gateway.port')
    .option('--heartbeat-ms <number>', 'Heartbeat interval milliseconds', '15000')
    .action(async (options: { host?: string; port?: string; heartbeatMs: string }) => {
      const loaded = await loadConfig();
      const host = options.host ?? loaded.config.gateway.host;
      const port = parsePositiveInteger(options.port ?? `${loaded.config.gateway.port}`, loaded.config.gateway.port);
      const heartbeatMs = parsePositiveInteger(options.heartbeatMs, 15000);
      const workspacePath = resolveWorkspacePath(loaded.config.agents.defaults.workspace);
      const bus = new MessageBus();
      const agentLoop = new AgentLoop({
        config: loaded.config,
        workspacePath,
      });
      const channelManager = new ChannelManager({
        config: loaded.config,
        agentProcessor: agentLoop,
        bus,
      });
      const gateway = new GatewayServer({
        host,
        port,
        heartbeatIntervalMs: heartbeatMs,
        bus,
      });

      gateway.onEvent((event) => {
        if (event.event === 'error') {
          const payload = event.payload;
          console.warn(
            `[gateway.error] requestId=${event.requestId ?? '-'} code=${payload.code} type=${payload.type} message=${payload.message}`,
          );
        }
      });
      await gateway.start();

      const boundPort = gateway.getBoundPort() ?? port;
      console.log(`gateway listening on ws://${host}:${boundPort}/ws`);
      console.log(`channels ready: ${channelManager.getStatus().map((item) => item.name).join(',')}`);

      const shutdown = async (): Promise<void> => {
        await gateway.stop();
      };
      process.once('SIGINT', () => {
        void shutdown();
      });
      process.once('SIGTERM', () => {
        void shutdown();
      });
    });
}
