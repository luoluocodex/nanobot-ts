import { Command } from 'commander';

import { loginOpenAICodexInteractive } from '../../providers/openai-codex-auth.js';

/**
 * 归一化 provider 名称，兼容 `openai_codex` / `openai-codex` 两种写法。
 */
function normalizeProviderName(name: string): string {
  return name.trim().toLowerCase().replace(/_/g, '-');
}

/**
 * 注册 `provider` 命令组。
 */
export function registerProviderCommand(program: Command): void {
  const provider = program.command('provider').description('Provider authentication operations');

  provider
    .command('login')
    .description('Login to OAuth-backed providers and persist runtime tokens')
    .argument('<name>', 'OAuth provider name, for example openai-codex')
    .action(async (name: string) => {
      const normalized = normalizeProviderName(name);
      if (normalized !== 'openai-codex') {
        console.log('Unsupported OAuth provider. Supported: openai-codex');
        process.exitCode = 1;
        return;
      }

      const token = await loginOpenAICodexInteractive();
      console.log(`Authenticated with OpenAI Codex (${token.accountId ?? 'unknown-account'})`);
      console.log('Token stored in oauth-cli-kit compatible location.');
    });
}
