import { Tool, ToolRegistry, MCPToolMetadata } from './types';
import { logger } from './logger';

export class DynamicToolRegistry {
  private registry: ToolRegistry = {};
  private static EXTRA_KEYWORDS: Record<string, string[]> = {
    sam_init: [
      'sam init',
      'initialize sam project',
      'initialise sam project',
      'intialize sam project',
      'initialize a new sam project',
      'initialise a new sam project',
      'initialize a new aws sam project',
      'initialise a new aws sam project',
      'initialize aws sam project',
      'initialise aws sam project',
      'create sam project',
      'create a sam project',
      'new sam project',
      'scaffold sam project',
      'set up sam project',
      'setup sam project'
    ],
    sam_local_invoke: [
      'local invoke',
      'invoke locally',
      'locally invoke',
      'sam local invoke',
      'invoke sam locally',
      'run locally with sam'
    ],
    sam_build: [
      'sam build',
      'build sam project',
      'build the sam project',
      'build the project',
      'build project',
      'build the aws sam project',
      'run sam build',
      'build aws sam project',
      'build sam application',
      'compile sam project'
    ],
  };

  constructor() {}

  registerTool(tool: Tool) {
    const exampleArgs = this.generateExampleArgs(tool.inputSchema);
    const formatInstructions = this.generateFormatInstructions(tool);
    const keywords = this.generateKeywords(tool.name);

    this.registry[tool.name] = {
      keywords,
      exampleArgs,
      formatInstructions
    };

    logger.debug(`Registered tool: ${tool.name} with keywords: ${keywords.join(', ')}`);
  }

  private generateKeywords(toolName: string): string[] {
    const baseKeywords = [
      toolName,                     // exact match (e.g., generate_image)
      toolName.replace(/_/g, ' ')   // with spaces (e.g., generate image)
    ];

    const customKeywords =
      DynamicToolRegistry.EXTRA_KEYWORDS[toolName as keyof typeof DynamicToolRegistry.EXTRA_KEYWORDS] ??
      [];

    return [...baseKeywords, ...customKeywords];
  }

  private generateExampleArgs(schema: any): any {
    if (!schema || !schema.properties) {
      return {};
    }

    const example: any = {};
    for (const [key, value] of Object.entries<any>(schema.properties)) {
      switch (value.type) {
        case 'string':
          if (key === 'prompt') example[key] = "description of what you want";
          else if (key === 'query') example[key] = "search query";
          else if (key.includes('path')) example[key] = "filename.txt";
          else if (key.includes('content')) example[key] = "content to write";
          else example[key] = `example_${key}`;
          break;
        case 'number':
          example[key] = value.example || 1;
          break;
        case 'boolean':
          example[key] = value.example || true;
          break;
        case 'object':
          example[key] = this.generateExampleArgs(value);
          break;
        case 'array':
          example[key] = value.example || [];
          break;
        default:
          example[key] = value.example || null;
      }
    }
    return example;
  }

  private generateFormatInstructions(tool: Tool): string {
    const propertyList = Object.keys(tool.inputSchema?.properties || {}).join(', ');

    const allowedKeysInstruction = propertyList
      ? `Allowed argument keys: ${propertyList}.`
      : 'Use only the arguments documented for this tool.';

    return `When using the ${tool.name} tool, respond with ONLY this JSON format:
{
  "name": "${tool.name}",
  "arguments": {},
  "thoughts": ""
}
Fill the arguments object with real values from the user's request, omitting any optional keys you cannot determine. ${allowedKeysInstruction}`;
  }

  detectToolFromPrompt(prompt: string): string | null {
    const tools = this.detectToolsFromPrompt(prompt);
    return tools.length > 0 ? tools[0] : null;
  }

  getToolInstructions(toolName: string): string | null {
    const toolData = this.registry[toolName];
    if (!toolData) return null;
    return toolData.formatInstructions;
  }

  getToolFormat(toolName: string): any | null {
    const toolData = this.registry[toolName];
    if (!toolData) return null;

    return {
      type: "object",
      properties: {
        name: { type: "string", enum: [toolName] },
        arguments: {
          type: "object",
          properties: toolData.exampleArgs
        },
        thoughts: { type: "string" }
      },
      required: ["name", "arguments"]
    };
  }

  getAllTools(): string[] {
    return Object.keys(this.registry);
  }

  detectToolsFromPrompt(prompt: string): string[] {
    const lowerPrompt = prompt.toLowerCase();
    const positions = new Map<string, number>();

    for (const [toolName, metadata] of Object.entries(this.registry)) {
      for (const keyword of metadata.keywords) {
        const idx = lowerPrompt.indexOf(keyword.toLowerCase());
        if (idx !== -1) {
          if (!positions.has(toolName) || idx < (positions.get(toolName) ?? Number.MAX_SAFE_INTEGER)) {
            positions.set(toolName, idx);
          }
        }
      }
    }

    return Array.from(positions.entries())
      .sort((a, b) => a[1] - b[1])
      .map(([toolName]) => toolName);
  }
}
