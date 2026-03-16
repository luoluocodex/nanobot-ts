#!/usr/bin/env node
import { Command } from 'commander';

import { registerAgentCommand } from './commands/agent.js';
import { registerProviderCommand } from './commands/provider.js';
import { registerChannelsCommand } from './commands/channels.js';
import { registerCronCommand } from './commands/cron.js';
import { registerGatewayCommand } from './commands/gateway.js';
import { registerOnboardCommand } from './commands/onboard.js';
import { registerPluginsCommand } from './commands/plugins.js';
import { registerStatusCommand } from './commands/status.js';

/**
 * 创建并配置 CLI 主程序。
 */
export function createCliProgram(): Command {
  const program = new Command();
  program
    .name('nanobot')
    .description('nanobot-ts - TypeScript migration project for HKUDS/nanobot')
    .version('0.1.4-post4');

  registerOnboardCommand(program);
  registerAgentCommand(program);
  registerGatewayCommand(program);
  registerChannelsCommand(program);
  registerPluginsCommand(program);
  registerProviderCommand(program);
  registerCronCommand(program);
  registerStatusCommand(program);

  return program;
}

/**
 * CLI 进程入口。
 */
export async function runCli(argv: string[]): Promise<void> {
  const program = createCliProgram();
  await program.parseAsync(argv);
}

await runCli(process.argv);
