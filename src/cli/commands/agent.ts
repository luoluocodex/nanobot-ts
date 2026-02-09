import { Command } from 'commander';

/**
 * 注册 `agent` 命令。
 */
export function registerAgentCommand(program: Command): void {
  program
    .command('agent')
    .description('Run the agent (Phase 0 placeholder)')
    .option('-m, --message <text>', 'Send a single message')
    .action((options: { message?: string }) => {
      if (options.message) {
        console.log(`[Phase 0] agent placeholder received: ${options.message}`);
        return;
      }
      console.log('[Phase 0] agent interactive mode is not implemented yet.');
    });
}
