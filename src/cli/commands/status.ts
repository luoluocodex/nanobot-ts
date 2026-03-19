import { Command } from 'commander';

import { loadConfig } from '../../config/loader.js';
import { resolveProvider } from '../../providers/registry.js';
import { pathExists } from '../../utils/fs.js';
import { resolveWorkspacePath } from '../../utils/paths.js';

/**
 * 注册 `status` 命令。
 */
export function registerStatusCommand(program: Command): void {
  program
    .command('status')
    .description('Show configuration and workspace status')
    .action(async () => {
      const loaded = await loadConfig();
      const workspacePath = resolveWorkspacePath(loaded.config.agents.defaults.workspace);
      const workspaceExists = await pathExists(workspacePath);
      const resolvedProvider = resolveProvider(loaded.config, loaded.config.agents.defaults.model);

      console.log('nanobot-ts status');
      console.log(`- config: ${loaded.configPath} (${loaded.exists ? 'exists' : 'not found'})`);
      console.log(`- workspace: ${workspacePath} (${workspaceExists ? 'exists' : 'not found'})`);
      console.log(`- default model: ${loaded.config.agents.defaults.model}`);
      console.log(`- gateway: ${loaded.config.gateway.host}:${loaded.config.gateway.port}`);
      if (resolvedProvider) {
        const endpoint = resolvedProvider.baseURL ?? 'native-sdk';
        console.log(
          `- provider: ${resolvedProvider.logicalName} (${resolvedProvider.name}) @ ${endpoint} [${resolvedProvider.source}]`,
        );
      } else {
        console.log('- provider: not resolved (missing required provider config)');
      }
    });
}
