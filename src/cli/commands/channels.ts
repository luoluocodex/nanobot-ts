import { Command } from 'commander';

/**
 * 注册 `channels` 命令组。
 */
export function registerChannelsCommand(program: Command): void {
  const channels = program.command('channels').description('Channel operations (Phase 0 placeholder)');

  channels
    .command('login')
    .description('Login to channel bridge (placeholder)')
    .action(() => {
      console.log('[Phase 0] channels login placeholder.');
    });

  channels
    .command('status')
    .description('Show channel status (placeholder)')
    .action(() => {
      console.log('[Phase 0] channels status placeholder.');
    });
}
