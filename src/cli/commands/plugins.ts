import { Command } from 'commander';

import { discoverBuiltinChannelNames, getChannelRegistryEntries } from '../../channels/index.js';
import { loadConfig } from '../../config/loader.js';

/**
 * 注册 `plugins` 命令组。
 */
export function registerPluginsCommand(program: Command): void {
  const plugins = program.command('plugins').description('Channel plugin discovery');

  plugins
    .command('list')
    .description('List built-in and registered plugin channels')
    .action(async () => {
      const loaded = await loadConfig();
      const builtinNames = new Set(discoverBuiltinChannelNames());
      const entries = getChannelRegistryEntries();
      const channels = loaded.config.channels as Record<string, unknown>;

      console.log('channel plugins');
      for (const entry of entries) {
        const section = channels[entry.name];
        const enabled =
          !!section &&
          typeof section === 'object' &&
          !Array.isArray(section) &&
          typeof (section as Record<string, unknown>).enabled === 'boolean'
            ? ((section as Record<string, unknown>).enabled as boolean)
            : false;
        const source = builtinNames.has(entry.name as never) ? 'builtin' : entry.source;
        console.log(`- ${entry.displayName} (${entry.name}) | source=${source} | enabled=${enabled ? 'yes' : 'no'}`);
      }
    });
}
