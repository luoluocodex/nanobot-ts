import { Command } from 'commander';

import { AgentLoop } from '../../agent/index.js';
import { MessageBus } from '../../bus/index.js';
import { ChannelManager } from '../../channels/index.js';
import { loadConfig } from '../../config/loader.js';
import { CronService, CronStoreRepository, toCronOutbound } from '../../cron/index.js';
import { GatewayServer } from '../../gateway/index.js';
import { HeartbeatService } from '../../heartbeat/index.js';
import { LiteLLMProvider } from '../../providers/litellm-provider.js';
import { ProviderFactory } from '../../providers/provider-factory.js';
import { ProviderRegistry } from '../../providers/registry.js';
import { SessionManager } from '../../session/index.js';
import { resolveWorkspacePath } from '../../utils/paths.js';

/**
 * 对旧配置中的 `memoryWindow` 发出弃用提示。
 */
function printDeprecatedMemoryWindowNotice(memoryWindow: number | null | undefined): void {
  if (memoryWindow === undefined || memoryWindow === null) {
    return;
  }
  console.warn(
    'Hint: detected deprecated agents.defaults.memoryWindow; runtime now uses agents.defaults.contextWindowTokens.',
  );
}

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
      printDeprecatedMemoryWindowNotice(loaded.config.agents.defaults.memoryWindow);
      const host = options.host ?? loaded.config.gateway.host;
      const port = parsePositiveInteger(options.port ?? `${loaded.config.gateway.port}`, loaded.config.gateway.port);
      const heartbeatMs = parsePositiveInteger(options.heartbeatMs, 15000);
      const workspacePath = resolveWorkspacePath(loaded.config.agents.defaults.workspace);
      const bus = new MessageBus();
      const cronStore = new CronStoreRepository();
      const sessionManager = new SessionManager(workspacePath);
      const agentLoop = new AgentLoop({
        config: loaded.config,
        workspacePath,
        cronStore,
        publishOutbound: async (message) => {
          await bus.publishOutbound(message);
        },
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
      const cronService = new CronService({
        store: cronStore,
        onJob: async (job) => {
          const channel = job.payload.channel ?? 'cli';
          const chatId = job.payload.to ?? `cron-${job.id}`;
          const sessionKey = `${channel}:${chatId}`;
          const result = await agentLoop.processDirect(job.payload.message, sessionKey);
          const outbound = toCronOutbound(job, result.content);
          if (outbound) {
            await bus.publishOutbound(outbound);
          }
          return { content: result.content };
        },
      });
      const heartbeatIntervalSec = Number.isFinite(loaded.config.gateway.heartbeat.intervalS)
        ? loaded.config.gateway.heartbeat.intervalS
        : 30 * 60;
      const providerRegistry = new ProviderRegistry(loaded.config);
      const providerFactory = new ProviderFactory();
      const resolvedHeartbeatProvider =
        providerRegistry.resolve(loaded.config.agents.defaults.model) ?? {
          name: 'openai',
          logicalName: 'openai',
          model: loaded.config.agents.defaults.model,
          resolvedModel: loaded.config.agents.defaults.model,
          apiKey: '',
          headers: {},
          configKey: 'openai',
          source: 'fallback' as const,
          providerKind: 'openai_compat' as const,
          settings: {},
        };
      const heartbeatProvider = new LiteLLMProvider({
        resolvedProvider: resolvedHeartbeatProvider,
        providerFactory,
      });
      heartbeatProvider.generation = {
        temperature: loaded.config.agents.defaults.temperature,
        maxTokens: loaded.config.agents.defaults.maxTokens,
        reasoningEffort: loaded.config.agents.defaults.reasoningEffort,
      };

      const pickHeartbeatTarget = async (): Promise<{ channel: string; chatId: string }> => {
        const enabled = new Set<string>(
          channelManager
            .getStatus()
            .filter((item) => item.enabled)
            .map((item) => item.name),
        );
        const sessions = await sessionManager.listSessions();
        for (const item of sessions) {
          const separator = item.key.indexOf(':');
          if (separator <= 0) {
            continue;
          }
          const channel = item.key.slice(0, separator);
          const chatId = item.key.slice(separator + 1);
          if (!chatId || channel === 'cli' || channel === 'system' || channel === 'heartbeat') {
            continue;
          }
          if (enabled.has(channel)) {
            return { channel, chatId };
          }
        }
        return { channel: 'cli', chatId: 'direct' };
      };

      const heartbeat = new HeartbeatService({
        workspacePath,
        provider: heartbeatProvider,
        model: loaded.config.agents.defaults.model,
        onExecute: async (tasks) => {
          const target = await pickHeartbeatTarget();
          const result = await agentLoop.processDirect(tasks, `${target.channel}:${target.chatId}`);
          return result.content;
        },
        onNotify: async (response) => {
          const target = await pickHeartbeatTarget();
          if (target.channel === 'cli') {
            return;
          }
          await bus.publishOutbound({
            channel: target.channel,
            chatId: target.chatId,
            content: response,
            metadata: {
              source: 'heartbeat.service',
            },
          });
        },
        intervalMs: Math.max(1, heartbeatIntervalSec) * 1000,
        enabled: loaded.config.gateway.heartbeat.enabled,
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
      await channelManager.startAll();
      await cronService.start();
      await heartbeat.start();

      const boundPort = gateway.getBoundPort() ?? port;
      console.log(`gateway listening on ws://${host}:${boundPort}/ws`);
      console.log(`channels ready: ${channelManager.getStatus().map((item) => item.name).join(',')}`);
      console.log(`cron jobs loaded: ${(await cronService.status()).jobs}`);
      console.log(
        `heartbeat enabled: ${loaded.config.gateway.heartbeat.enabled ? 'yes' : 'no'} | interval ms: ${Math.max(1, heartbeatIntervalSec) * 1000}`,
      );

      let shuttingDown = false;
      const shutdown = async (): Promise<void> => {
        if (shuttingDown) {
          return;
        }
        shuttingDown = true;
        heartbeat.stop();
        cronService.stop();
        await channelManager.stopAll();
        await gateway.stop();
        await agentLoop.close();
      };
      process.once('SIGINT', () => {
        void shutdown();
      });
      process.once('SIGTERM', () => {
        void shutdown();
      });
    });
}
