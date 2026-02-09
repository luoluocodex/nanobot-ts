import { Command } from 'commander';

/**
 * 注册 `gateway` 命令。
 */
export function registerGatewayCommand(program: Command): void {
  program
    .command('gateway')
    .description('Start gateway server (Phase 0 placeholder)')
    .option('-p, --port <number>', 'Gateway port', '18790')
    .action((options: { port: string }) => {
      console.log(`[Phase 0] gateway placeholder on port ${options.port}`);
    });
}
