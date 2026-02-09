import { Command } from 'commander';

import { AgentLoop } from '../../agent/index.js';
import { ChannelManager } from '../../channels/index.js';
import { loadConfig } from '../../config/loader.js';
import { resolveWorkspacePath } from '../../utils/paths.js';

/**
 * 注册 `channels` 命令组。
 */
export function registerChannelsCommand(program: Command): void {
  const channels = program.command('channels').description('Channel operations and simulation');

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
          `- ${item.name}: ${item.enabled ? 'enabled' : 'disabled'} | allowFrom=${item.allowFromCount} | sent=${item.sentCount}`,
        );
      }
    });

  channels
    .command('simulate')
    .description('Simulate one inbound message for a channel and print outbound result')
    .requiredOption('--channel <name>', 'Channel name: telegram|discord|feishu|whatsapp')
    .requiredOption('--from <id>', 'Sender id')
    .requiredOption('--chat <id>', 'Chat id')
    .requiredOption('--text <content>', 'Message text')
    .action(async (options: { channel: string; from: string; chat: string; text: string }) => {
      const loaded = await loadConfig();
      const workspacePath = resolveWorkspacePath(loaded.config.agents.defaults.workspace);
      const agentLoop = new AgentLoop({ config: loaded.config, workspacePath });
      const manager = new ChannelManager({ config: loaded.config, agentProcessor: agentLoop });

      if (
        options.channel !== 'telegram' &&
        options.channel !== 'discord' &&
        options.channel !== 'feishu' &&
        options.channel !== 'whatsapp'
      ) {
        console.log('Unsupported channel. Use telegram|discord|feishu|whatsapp.');
        return;
      }

      const result = await manager.handleInbound(options.channel, {
        senderId: options.from,
        chatId: options.chat,
        content: options.text,
      });

      console.log(`accepted=${result.accepted}${result.reason ? ` reason=${result.reason}` : ''}`);
      if (result.accepted) {
        const sent = manager.getSentMessages(options.channel);
        const last = sent[sent.length - 1];
        if (last) {
          console.log(`reply=${last.content}`);
        }
      }
    });
}
