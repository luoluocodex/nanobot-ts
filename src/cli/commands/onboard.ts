import { Command } from 'commander';

import { runOnboard } from '../../onboard/service.js';

/**
 * 注册 `onboard` 命令。
 */
export function registerOnboardCommand(program: Command): void {
  program
    .command('onboard')
    .description('Initialize nanobot configuration and workspace')
    .option('-f, --force', 'Overwrite existing config file')
    .option('--config <path>', 'Custom config path')
    .option('--workspace <path>', 'Custom workspace path')
    .action(async (options: { force?: boolean; config?: string; workspace?: string }) => {
      const onboardOptions: {
        force?: boolean;
        configPath?: string;
        workspacePath?: string;
      } = {};
      if (options.force !== undefined) {
        onboardOptions.force = options.force;
      }
      if (options.config !== undefined) {
        onboardOptions.configPath = options.config;
      }
      if (options.workspace !== undefined) {
        onboardOptions.workspacePath = options.workspace;
      }

      const result = await runOnboard(onboardOptions);

      if (result.skippedBecauseConfigExists) {
        console.log(`Config already exists at ${result.configPath}`);
        console.log('Use --force to overwrite existing config.');
        return;
      }

      console.log(`Created config at ${result.configPath}`);
      console.log(`Workspace ready at ${result.workspacePath}`);
      console.log(
        'Config template now uses agents.defaults.maxTokens + agents.defaults.contextWindowTokens; memoryWindow is deprecated.',
      );
      if (result.createdWorkspaceFiles.length > 0) {
        console.log('Created files:');
        for (const file of result.createdWorkspaceFiles) {
          console.log(`  - ${file}`);
        }
      }

      if (result.createdConfig || result.overwrittenConfig) {
        console.log('\nNext steps:');
        console.log('  1. Add API key to ~/.nanobot/config.json');
        console.log('  2. Run: nanobot agent -m "Hello!"');
      }
    });
}
