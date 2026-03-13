import { Command } from 'commander';

import { AgentLoop } from '../../agent/index.js';
import { ChannelManager, discoverChannelNames } from '../../channels/index.js';
import type { ChannelMediaItem, ChannelName } from '../../channels/types.js';
import { loadConfig } from '../../config/loader.js';
import { resolveWorkspacePath } from '../../utils/paths.js';

/**
 * 解析并校验通道名称参数。
 */
function parseChannelName(name: string): ChannelName | null {
  const candidates = new Set(discoverChannelNames());
  if (candidates.has(name as ChannelName)) {
    return name as ChannelName;
  }
  return null;
}

/**
 * 注册 `channels` 命令组。
 */
export function registerChannelsCommand(program: Command): void {
  const channels = program.command('channels').description('Channel operations and simulation');
  const supportedNames = discoverChannelNames().join('|');

  channels
    .command('login')
    .description('Login to channel bridge (placeholder for whatsapp/others)')
    .action(() => {
      console.log('[Phase 4] channels login is not implemented yet.');
    });

  channels
    .command('status')
    .description('Show channel enabled/allowFrom status')
    .action(async () => {
      const loaded = await loadConfig();
      const workspacePath = resolveWorkspacePath(loaded.config.agents.defaults.workspace);
      const agentLoop = new AgentLoop({ config: loaded.config, workspacePath });
      const manager = new ChannelManager({ config: loaded.config, agentProcessor: agentLoop });
      const statuses = manager.getStatus();

      console.log('channels status');
      for (const item of statuses) {
        console.log(
          `- ${item.name}: ${item.enabled ? 'enabled' : 'disabled'} | running=${item.running ? 'yes' : 'no'} | allowFrom=${item.allowFromCount} | sent=${item.sentCount}`,
        );
      }
    });

  channels
    .command('simulate')
    .description('Simulate one inbound message for a channel and print outbound result')
    .requiredOption(
      '--channel <name>',
      `Channel name: ${supportedNames}`,
    )
    .requiredOption('--from <id>', 'Sender id')
    .requiredOption('--chat <id>', 'Chat id')
    .requiredOption('--text <content>', 'Message text')
    .option('--media-json <json>', 'Optional media list JSON for telegram/discord simulation')
    .action(async (options: { channel: string; from: string; chat: string; text: string; mediaJson?: string }) => {
      const loaded = await loadConfig();
      const workspacePath = resolveWorkspacePath(loaded.config.agents.defaults.workspace);
      const agentLoop = new AgentLoop({ config: loaded.config, workspacePath });
      const manager = new ChannelManager({ config: loaded.config, agentProcessor: agentLoop });

      const channel = parseChannelName(options.channel);
      if (!channel) {
        console.log(`Unsupported channel. Use ${supportedNames}.`);
        return;
      }

      let media: ChannelMediaItem[] | undefined;
      if (options.mediaJson) {
        try {
          const parsed = JSON.parse(options.mediaJson) as unknown;
          if (Array.isArray(parsed)) {
            media = parsed as ChannelMediaItem[];
          }
        } catch {
          console.log('Invalid --media-json payload (must be JSON array).');
          return;
        }
      }

      const payload: {
        senderId: string;
        chatId: string;
        content: string;
        media?: ChannelMediaItem[];
      } = {
        senderId: options.from,
        chatId: options.chat,
        content: options.text,
      };
      if (media) {
        payload.media = media;
      }

      const result = await manager.handleInbound(channel, payload);

      console.log(`accepted=${result.accepted}${result.reason ? ` reason=${result.reason}` : ''}`);
      if (result.accepted) {
        const sent = manager.getSentMessages(channel);
        const last = sent[sent.length - 1];
        if (last) {
          console.log(`reply=${last.content}`);
        }
      }
    });
}
