import { Command } from 'commander';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

import { AgentLoop } from '../../agent/index.js';
import { loadConfig } from '../../config/loader.js';
import { resolveWorkspacePath } from '../../utils/paths.js';

const EXIT_COMMANDS = new Set(['exit', 'quit', '/exit', '/quit', ':q']);

/**
 * 对旧配置中的 `memoryWindow` 发出弃用提示。
 */
function printDeprecatedMemoryWindowNotice(memoryWindow: number | null | undefined): void {
  if (memoryWindow === undefined || memoryWindow === null) {
    return;
  }
  console.warn(
    'Hint: detected deprecated agents.defaults.memoryWindow; runtime now uses agents.defaults.contextWindowTokens.',
  );
}

/**
 * 执行单轮 agent 请求。
 */
async function runSingleMessage(message: string, sessionKey: string): Promise<void> {
  const loaded = await loadConfig();
  printDeprecatedMemoryWindowNotice(loaded.config.agents.defaults.memoryWindow);
  const workspacePath = resolveWorkspacePath(loaded.config.agents.defaults.workspace);
  const agentLoop = new AgentLoop({
    config: loaded.config,
    workspacePath,
  });
  try {
    const result = await agentLoop.processDirect(message, sessionKey);
    console.log(result.content);
  } finally {
    await agentLoop.close();
  }
}

/**
 * 运行交互式 agent 会话。
 */
async function runInteractive(sessionKey: string): Promise<void> {
  const loaded = await loadConfig();
  printDeprecatedMemoryWindowNotice(loaded.config.agents.defaults.memoryWindow);
  const workspacePath = resolveWorkspacePath(loaded.config.agents.defaults.workspace);
  const agentLoop = new AgentLoop({
    config: loaded.config,
    workspacePath,
  });

  const rl = createInterface({ input, output });
  try {
    while (true) {
      const userInput = (await rl.question('You: ')).trim();
      if (!userInput) {
        continue;
      }
      if (EXIT_COMMANDS.has(userInput.toLowerCase())) {
        break;
      }
      const result = await agentLoop.processDirect(userInput, sessionKey);
      console.log(`nanobot: ${result.content}`);
    }
  } finally {
    rl.close();
    await agentLoop.close();
  }
}

/**
 * 注册 `agent` 命令。
 */
export function registerAgentCommand(program: Command): void {
  program
    .command('agent')
    .description('Run the agent loop with tool-call execution')
    .option('-m, --message <text>', 'Send a single message')
    .option('-s, --session <id>', 'Session key', 'cli:default')
    .action(async (options: { message?: string; session: string }) => {
      if (options.message) {
        await runSingleMessage(options.message, options.session);
        return;
      }
      await runInteractive(options.session);
    });
}
