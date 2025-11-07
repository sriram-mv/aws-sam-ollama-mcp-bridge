import readline from 'readline';
import { loadBridgeConfig } from './config';
import { MCPLLMBridge } from './bridge';
import { logger } from './logger';
import { BridgeConfig } from './types';

function promptYesNo(question: string): Promise<boolean> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    });
    rl.question(question, (answer) => {
      rl.close();
      const normalized = answer.trim().toLowerCase();
      resolve(normalized === 'y' || normalized === 'yes');
    });
  });
}

async function main() {
  const prompt = process.argv.slice(2).join(' ').trim();
  if (!prompt) {
    console.error('Usage: ts-node src/run-once.ts "<prompt>"');
    process.exit(1);
  }

  const configFile = await loadBridgeConfig();

  const bridgeConfig: BridgeConfig = {
    mcpServer: configFile.mcpServers.filesystem,
    mcpServerName: 'filesystem',
    mcpServers: configFile.mcpServers,
    llmConfig: {
      ...configFile.llm!,
      systemPrompt: configFile.systemPrompt
    },
    systemPrompt: configFile.systemPrompt,
    confirmLocalInvoke: async (context) => {
      return promptYesNo(
        `About to run sam_local_invoke in ${context.projectDirectory} targeting ${context.resourceName}. Proceed? (y/N): `
      );
    }
  };

  const bridge = new MCPLLMBridge(bridgeConfig);

  try {
    const initialized = await bridge.initialize();
    if (!initialized) {
      throw new Error('Bridge failed to initialize');
    }

    const response = await bridge.processMessage(prompt);
    console.log(response);
  } catch (error: any) {
    logger.error(`Run-once execution failed: ${error?.message || String(error)}`);
    process.exitCode = 1;
  } finally {
    await bridge.close();
  }
}

main().catch((error: any) => {
  logger.error(`Unhandled error: ${error?.message || String(error)}`);
  process.exit(1);
});
