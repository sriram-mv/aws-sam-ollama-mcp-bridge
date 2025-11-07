import { MCPClient } from "./mcp-client";
import { LLMClient } from "./llm-client";
import { logger } from "./logger";
import {
  BridgeConfig,
  Tool,
  ServerParameters,
  LocalInvokeConfirmationContext,
} from "./types";
import { DynamicToolRegistry } from "./tool-registry";
import fs from "fs/promises";
import path from "path";
import os from "os";

interface MCPMap {
  [key: string]: MCPClient;
}

interface LastSamProjectContext {
  name: string;
  directory: string;
  runtime?: string;
  architecture?: string;
  dependencyManager?: string;
  lastFunction?: string;
}

interface ToolExecutionSummary {
  toolName: string;
  args: Record<string, any>;
  success: boolean;
  skipped?: boolean;
  error?: string;
  message?: string;
  rawOutput?: string;
}

export interface MCPLLMBridge {
  tools: any[];
  llmClient: LLMClient;
  initialize(): Promise<boolean>;
  processMessage(message: string): Promise<string>;
  setTools(tools: any[]): Promise<void>;
  close(): Promise<void>;
}

export class MCPLLMBridge implements MCPLLMBridge {
  private config: BridgeConfig;
  private mcpClients: MCPMap = {};
  private toolToMcp: { [toolName: string]: MCPClient } = {};
  private toolRegistry: DynamicToolRegistry;
  private lastSamProject: LastSamProjectContext | null = null;
  private readonly baseSystemPrompt: string | null;
  private confirmLocalInvoke?: (
    context: LocalInvokeConfirmationContext,
  ) => Promise<boolean>;
  public llmClient: LLMClient;
  public tools: any[] = [];

  constructor(private bridgeConfig: BridgeConfig) {
    this.config = bridgeConfig;
    // Primary MCP client
    this.mcpClients["primary"] = new MCPClient(bridgeConfig.mcpServer);
    this.llmClient = new LLMClient(bridgeConfig.llmConfig);
    this.toolRegistry = new DynamicToolRegistry();
    this.confirmLocalInvoke = bridgeConfig.confirmLocalInvoke;
    this.baseSystemPrompt = bridgeConfig.systemPrompt ?? null;

    // Initialize other MCP clients if available
    if (bridgeConfig.mcpServers) {
      Object.entries(bridgeConfig.mcpServers).forEach(([name, config]) => {
        if (name !== bridgeConfig.mcpServerName) {
          // Skip primary as it's already initialized
          this.mcpClients[name] = new MCPClient(config);
        }
      });
    }
  }

  async initialize(): Promise<boolean> {
    try {
      logger.info("Connecting to MCP servers...");

      // Initialize all MCP clients
      for (const [name, client] of Object.entries(this.mcpClients)) {
        logger.info(`Connecting to MCP: ${name}`);
        await client.connect();

        const mcpTools = await client.getAvailableTools();
        logger.info(`Received ${mcpTools.length} tools from ${name}`);

        // Register tools and map them to this MCP
        mcpTools.forEach((tool) => {
          this.toolRegistry.registerTool(tool);
          this.toolToMcp[tool.name] = client;
          logger.debug(`Registered tool ${tool.name} from ${name}`);
        });

        // Convert and add to tools list
        const convertedTools = this.convertMCPToolsToOpenAIFormat(mcpTools);
        this.tools.push(...convertedTools);
      }

      // Set tools in LLM client
      this.llmClient.tools = this.tools;
      this.llmClient.setToolRegistry(this.toolRegistry);

      logger.info(`Initialized with ${this.tools.length} total tools`);
      logger.debug(
        "Available tools:",
        this.tools.map((t) => t.function.name).join(", "),
      );

      return true;
    } catch (error: any) {
      logger.error(
        `Bridge initialization failed: ${error?.message || String(error)}`,
      );
      return false;
    }
  }

  private convertMCPToolsToOpenAIFormat(mcpTools: Tool[]): any[] {
    return mcpTools.map((tool) => {
      const converted = {
        type: "function",
        function: {
          name: tool.name,
          description: tool.description || `Use the ${tool.name} tool`,
          parameters: {
            type: "object",
            properties: tool.inputSchema?.properties || {},
            required: tool.inputSchema?.required || [],
          },
        },
      };
      logger.debug(
        `Converted tool ${tool.name}:`,
        JSON.stringify(converted, null, 2),
      );
      return converted;
    });
  }

  async processMessage(message: string): Promise<string> {
    try {
      const detectedTools = this.toolRegistry.detectToolsFromPrompt(message);
      logger.info(
        `Detected tool candidates: ${
          detectedTools.length > 0 ? detectedTools.join(", ") : "none"
        }`,
      );

      const detectedTool = detectedTools.length > 0 ? detectedTools[0] : null;

      if (detectedTool) {
        const instructions =
          this.toolRegistry.getToolInstructions(detectedTool);
        if (instructions) {
          this.llmClient.systemPrompt = instructions;
          logger.debug("Using tool-specific instructions:", instructions);
        }
        this.llmClient.setExpectedTool(detectedTool);
      }

      const promptForLLM = this.augmentPromptWithContext(message);
      logger.info("Sending message to LLM...");
      let response = await this.llmClient.invokeWithPrompt(promptForLLM);
      logger.info(`LLM response received, isToolCall: ${response.isToolCall}`);
      logger.debug("Raw LLM response:", JSON.stringify(response, null, 2));

      // Add tracking for tool call iterations
      let iterationCount = 0;
      let maxIterations = Math.min(
        3,
        Math.max(1, detectedTools.length > 0 ? detectedTools.length : 1),
      );
      if (maxIterations < 2) {
        maxIterations = 2;
      }
      const seenToolCalls = new Set(); // Track seen tool calls to detect loops
      let allToolResults: any[] = []; // Store all tool results for final compilation
      const executionSummaries: ToolExecutionSummary[] = [];

      while (
        response.isToolCall &&
        response.toolCalls?.length &&
        iterationCount < maxIterations
      ) {
        // Stop early if we already executed the only detected tool successfully
        const priorSuccess = allToolResults.some((result) => {
          try {
            const parsed = JSON.parse(result.output);
            if (parsed?.success === true) {
              return true;
            }
            if (parsed?.content && Array.isArray(parsed.content)) {
              return parsed.content.some((item: any) => {
                if (item.type === "text") {
                  try {
                    const inner = JSON.parse(item.text);
                    return inner?.success === true;
                  } catch (error) {
                    return false;
                  }
                }
                return false;
              });
            }
            return false;
          } catch (error) {
            return false;
          }
        });

        if (detectedTools.length <= 1 && priorSuccess) {
          logger.info(
            "Detected prior successful tool execution with no additional tools expected; stopping loop early.",
          );
          break;
        }

        const upcomingTool = response.toolCalls[0]?.function?.name;
        if (upcomingTool) {
          const upcomingInstructions = this.toolRegistry.getToolInstructions(upcomingTool);
          if (upcomingInstructions) {
            this.llmClient.systemPrompt = upcomingInstructions;
            logger.debug("Updated instructions for tool:", upcomingTool);
          }
          this.llmClient.setExpectedTool(upcomingTool);
        }

        // Check for repeated tool calls
        const currentToolCall = JSON.stringify(
          response.toolCalls.map((tc) => ({
            name: tc.function.name,
            args: tc.function.arguments,
          })),
        );

        if (seenToolCalls.has(currentToolCall)) {
          logger.warn("Detected repeated tool call pattern, breaking the loop");
          break;

          // Compile all the tool results we've collected so far
          let compiledResults = "";
          if (allToolResults.length > 0) {
            compiledResults = "Here are the search results I've found:\n\n";
            allToolResults.forEach((result, index) => {
              compiledResults += `Result ${index + 1}: ${result.output}\n\n`;
            });
          }

          // Force the LLM to give a final answer with the compiled results
          const finalPrompt = `${message}\n\n${compiledResults}\n\nBased on these search results, please provide a comprehensive answer. Do not make another search request.`;
          logger.info("Sending final prompt with compiled results");
          const finalResponse =
            await this.llmClient.invokeWithPrompt(finalPrompt);
          this.llmClient.setExpectedTool(null);
          return this.composeFinalResponse(
            finalResponse.content,
            executionSummaries,
          );
        }

        seenToolCalls.add(currentToolCall);
        iterationCount++;

        logger.info(
          `Processing tool calls iteration ${iterationCount}/${maxIterations}`,
        );
        const {
          toolResponses,
          executionSummaries: iterationSummaries,
        } = await this.handleToolCalls(response.toolCalls);
        logger.info("Tool calls completed, sending results back to LLM");

        // Store all tool responses for potential final compilation
        allToolResults = allToolResults.concat(toolResponses);
        executionSummaries.push(...iterationSummaries);
        this.llmClient.systemPrompt = this.buildPostToolSystemPrompt(
          executionSummaries,
        );

        const nextExpectedTool = detectedTools[iterationCount];
        if (nextExpectedTool) {
          const nextInstructions =
            this.toolRegistry.getToolInstructions(nextExpectedTool);
          if (nextInstructions) {
            this.llmClient.systemPrompt = nextInstructions;
            logger.debug(
              "Prepared instructions for next expected tool:",
              nextExpectedTool,
            );
          }
          this.llmClient.setExpectedTool(nextExpectedTool);
        } else {
          this.llmClient.setExpectedTool(null);
        }

        // Add specific instruction to encourage final answer after tool call
        if (iterationCount >= maxIterations - 1) {
          // On the last allowed iteration, add instruction to finalize
          const finalToolResponses = [...toolResponses];
          finalToolResponses.push({
            role: "system",
            content:
              "This is your last opportunity to use tools. After processing these results, please provide a final answer to the user's question without requesting additional tool calls.",
          });
          response = await this.llmClient.invoke(finalToolResponses);
        } else {
          response = await this.llmClient.invoke(toolResponses);
        }
      }

      // If we've hit the iteration limit but still getting tool calls
      if (response.isToolCall && response.toolCalls?.length) {
        logger.warn(
          `Reached maximum tool call iterations (${maxIterations}), forcing final answer`,
        );

        // Compile all the tool results we've collected
        let compiledResults = "";
        if (allToolResults.length > 0) {
          compiledResults = "Here are the search results I've found:\n\n";
          allToolResults.forEach((result, index) => {
            compiledResults += `Result ${index + 1}: ${result.output}\n\n`;
          });
        }

        // Force the LLM to give a final answer with the compiled results
        const summaryForPrompt = this.describeExecutionSummaries(
          executionSummaries,
          "•",
        );
        const finalPrompt = `${message}\n\n${compiledResults}\n\nActions already completed:\n${summaryForPrompt}\n\nBased on the executed tools above, start your response by stating which actions succeeded or failed (matching the summary), then offer next steps if needed. Do not make another search request and respond in natural language, not JSON.`;
        logger.info("Sending final prompt with compiled results");
        const finalPromptWithContext = this.augmentPromptWithContext(
          finalPrompt,
        );
        this.llmClient.setExpectedTool(null);
        const finalResponse =
          await this.llmClient.invokeWithPrompt(finalPromptWithContext);
        return this.composeFinalResponse(
          finalResponse.content,
          executionSummaries,
        );
      }

      this.llmClient.setExpectedTool(null);
      return this.composeFinalResponse(response.content, executionSummaries);
    } catch (error: any) {
      const errorMsg = error?.message || String(error);
      logger.error(`Error processing message: ${errorMsg}`);
      return `Error processing message: ${errorMsg}`;
    }
  }

  private async handleToolCalls(
    toolCalls: any[],
  ): Promise<{
    toolResponses: any[];
    executionSummaries: ToolExecutionSummary[];
  }> {
    const toolResponses: any[] = [];
    const executionSummaries: ToolExecutionSummary[] = [];

    for (const toolCall of toolCalls) {
      try {
        const requestedName = toolCall.function.name;
        logger.debug(`[MCP] Looking up tool name: ${requestedName}`);

        // Get appropriate MCP client for this tool
        const mcpClient = this.toolToMcp[requestedName];
        if (!mcpClient) {
          throw new Error(`No MCP found for tool: ${requestedName}`);
        }

        logger.info(`[MCP] About to call MCP tool: ${requestedName}`);
        let toolArgs = JSON.parse(toolCall.function.arguments);

        if (
          requestedName === "sam_init" &&
          typeof toolArgs.project_directory === "string" &&
          toolArgs.project_directory.trim()
        ) {
          let rawDir = toolArgs.project_directory.trim();
          if (rawDir === "/" || rawDir === ".") {
            rawDir = DEFAULT_SAM_PROJECT_BASE;
          }
          if (!path.isAbsolute(rawDir)) {
            if (/^[a-zA-Z]:/.test(rawDir)) {
              rawDir = path.resolve(rawDir);
            } else if (
              rawDir.startsWith(`Users${path.sep}`) ||
              rawDir.startsWith(`users${path.sep}`)
            ) {
              rawDir = path.resolve(path.sep, rawDir);
            } else if (rawDir.startsWith("~/")) {
              rawDir = path.join(os.homedir(), rawDir.slice(2));
            } else {
              rawDir = path.join(DEFAULT_SAM_PROJECT_BASE, rawDir);
            }
          }
          const resolvedDir = path.resolve(rawDir);

          try {
            await fs.mkdir(resolvedDir, { recursive: true });
            logger.info(`[MCP] Ensured project directory exists: ${resolvedDir}`);
            toolArgs.project_directory = resolvedDir;
          } catch (mkdirError: any) {
            logger.error(
              `[MCP] Failed to create project directory ${resolvedDir}:`,
              mkdirError,
            );
            throw new Error(
              `Unable to create project directory "${resolvedDir}": ${mkdirError?.message ?? mkdirError}`,
            );
          }
        } else if (requestedName === "sam_init") {
          const fallbackDir = DEFAULT_SAM_PROJECT_BASE;
          try {
            await fs.mkdir(fallbackDir, { recursive: true });
            logger.info(`[MCP] Using fallback project directory: ${fallbackDir}`);
            toolArgs.project_directory = fallbackDir;
          } catch (mkdirError: any) {
            logger.error(
              `[MCP] Failed to create fallback project directory ${fallbackDir}:`,
              mkdirError,
            );
            throw new Error(
              `Unable to create fallback project directory "${fallbackDir}": ${mkdirError?.message ?? mkdirError}`,
            );
          }
        }

        if (requestedName === "sam_init") {
          if (!toolArgs.runtime) {
            toolArgs.runtime = SAM_DEFAULT_RUNTIME;
          }

          if (!toolArgs.dependency_manager) {
            toolArgs.dependency_manager = toolArgs.runtime?.startsWith("nodejs")
              ? "npm"
              : SAM_DEFAULT_DEPENDENCY_MANAGER;
          }

          if (!toolArgs.application_template) {
            toolArgs.application_template = "hello-world";
          }

          if (!toolArgs.architecture) {
            toolArgs.architecture = SAM_DEFAULT_ARCHITECTURE;
          }

          if (!toolArgs.package_type) {
            toolArgs.package_type = "Zip";
          }
        }

        this.applyProjectContextDefaults(requestedName, toolArgs);

        if (requestedName === "sam_local_invoke") {
          const confirmed = await this.confirmSamLocalInvoke(toolArgs);
          if (!confirmed) {
            logger.info(
              "[Bridge] User declined sam_local_invoke; skipping execution.",
            );
            const cancellationPayload = {
              success: false,
              error: "sam_local_invoke cancelled by user request",
            };
            toolResponses.push({
              tool_call_id: toolCall.id,
              output: JSON.stringify(cancellationPayload),
              tool_name: requestedName,
              summary: cancellationPayload.error,
            });
            executionSummaries.push({
              toolName: requestedName,
              args: { ...toolArgs },
              success: false,
              skipped: true,
              error: cancellationPayload.error,
            });
            continue;
          }
        }

        logger.info(
          `[MCP] Tool arguments prepared: ${JSON.stringify(toolArgs)}`,
        );

        const mcpCallPromise = mcpClient.callTool(requestedName, toolArgs);
        const timeoutPromise = new Promise((_, reject) => {
          setTimeout(
            () => reject(new Error("MCP call timed out after 30 seconds")),
            30000,
          );
        });

        logger.info(`[MCP] Sending call to MCP...`);
        const result = await Promise.race([mcpCallPromise, timeoutPromise]);
        logger.info(`[MCP] Received response from MCP`);
        const trimmedResult =
          typeof result === "string"
            ? result
            : JSON.stringify(result, null, 2);
        logger.info(`[MCP] Tool response payload: ${trimmedResult}`);

        this.updateProjectContextFromTool(requestedName, toolArgs);

        const parsedDetails = this.extractToolResultDetails(result);
        toolResponses.push({
          tool_call_id: toolCall.id,
          tool_name: requestedName,
          output: typeof result === "string" ? result : JSON.stringify(result),
          summary: parsedDetails.message,
        });
        executionSummaries.push({
          toolName: requestedName,
          args: { ...toolArgs },
          success:
            parsedDetails.success !== undefined
              ? parsedDetails.success
              : true,
          message: parsedDetails.message,
          rawOutput: parsedDetails.rawOutput,
        });
      } catch (error: any) {
        logger.error(`[MCP] Tool execution failed with error:`, error);
        toolResponses.push({
          tool_call_id: toolCall.id,
          output: `Error: ${error?.message || String(error)}`,
          tool_name: toolCall.function.name,
        });
        executionSummaries.push({
          toolName: toolCall.function.name,
          args: {},
          success: false,
          error: error?.message || String(error),
          rawOutput: error?.message || String(error),
        });
      }
    }

    return { toolResponses, executionSummaries };
  }

  async setTools(tools: any[]): Promise<void> {
    this.tools = tools;
    this.llmClient.tools = tools;
    this.toolRegistry = new DynamicToolRegistry();

    tools.forEach((tool) => {
      if (tool.function) {
        this.toolRegistry.registerTool({
          name: tool.function.name,
          description: tool.function.description,
          inputSchema: tool.function.parameters,
        });
      }
    });
  }

  async close(): Promise<void> {
    for (const client of Object.values(this.mcpClients)) {
      await client.close();
    }
  }

  private augmentPromptWithContext(message: string): string {
    if (!this.lastSamProject) {
      return message;
    }
    const details = [
      `last SAM project "${this.lastSamProject.name}" located at "${this.lastSamProject.directory}"`,
    ];
    if (this.lastSamProject.runtime) {
      details.push(`runtime ${this.lastSamProject.runtime}`);
    }
    if (this.lastSamProject.architecture) {
      details.push(`architecture ${this.lastSamProject.architecture}`);
    }
    const functionName =
      this.lastSamProject.lastFunction ?? DEFAULT_SAM_FUNCTION;
    details.push(`default function "${functionName}"`);

    const contextNote = `[Bridge context] ${details.join(
      ", ",
    )}. Use this project when the user says "the project" or "it" unless they specify another path.`;

    const trimmedMessage = message.trimEnd();
    if (!trimmedMessage) {
      return contextNote;
    }
    return `${trimmedMessage}\n\n${contextNote}`;
  }

  private applyProjectContextDefaults(
    requestedName: string,
    toolArgs: Record<string, any>,
  ): void {
    if (requestedName !== "sam_init" && PROJECT_DIR_TOOLS.has(requestedName)) {
      if (!toolArgs.project_directory) {
        if (this.lastSamProject?.directory) {
          toolArgs.project_directory = this.lastSamProject.directory;
          logger.info(
            `[Bridge] Applied remembered project directory: ${toolArgs.project_directory}`,
          );
        } else {
          throw new Error(
            `No project_directory provided for ${requestedName} and no previous SAM project context is available. Initialize a project first or specify the path explicitly.`,
          );
        }
      }
    }

    if (requestedName === "sam_local_invoke") {
      if (!toolArgs.resource_name) {
        const fallbackFunction =
          this.lastSamProject?.lastFunction ?? DEFAULT_SAM_FUNCTION;
        toolArgs.resource_name = fallbackFunction;
        logger.info(
          `[Bridge] Applied default resource name: ${toolArgs.resource_name}`,
        );
      }
    }
  }

  private updateProjectContextFromTool(
    requestedName: string,
    toolArgs: Record<string, any>,
  ): void {
    if (requestedName === "sam_init" && toolArgs.project_directory) {
      const projectName =
        toolArgs.project_name || path.basename(toolArgs.project_directory);
      this.lastSamProject = {
        name: projectName,
        directory: toolArgs.project_directory,
        runtime: toolArgs.runtime ?? SAM_DEFAULT_RUNTIME,
        architecture: toolArgs.architecture ?? SAM_DEFAULT_ARCHITECTURE,
        dependencyManager:
          toolArgs.dependency_manager ?? SAM_DEFAULT_DEPENDENCY_MANAGER,
        lastFunction: DEFAULT_SAM_FUNCTION,
      };
      return;
    }

    if (PROJECT_DIR_TOOLS.has(requestedName) && toolArgs.project_directory) {
      const projectName =
        toolArgs.project_name ??
        this.lastSamProject?.name ??
        path.basename(toolArgs.project_directory);
      this.lastSamProject = {
        name: projectName,
        directory: toolArgs.project_directory,
        runtime: toolArgs.runtime ?? this.lastSamProject?.runtime,
        architecture: toolArgs.architecture ?? this.lastSamProject?.architecture,
        dependencyManager:
          toolArgs.dependency_manager ?? this.lastSamProject?.dependencyManager,
        lastFunction:
          this.lastSamProject?.lastFunction ?? DEFAULT_SAM_FUNCTION,
      };
    }

    if (requestedName === "sam_local_invoke" && this.lastSamProject) {
      if (toolArgs.resource_name) {
        this.lastSamProject.lastFunction = toolArgs.resource_name;
      }
    }
  }

  private async confirmSamLocalInvoke(
    toolArgs: Record<string, any>,
  ): Promise<boolean> {
    if (!this.confirmLocalInvoke) {
      return true;
    }

    const context: LocalInvokeConfirmationContext = {
      projectDirectory:
        toolArgs.project_directory ??
        this.lastSamProject?.directory ??
        DEFAULT_SAM_PROJECT_BASE,
      resourceName:
        toolArgs.resource_name ??
        this.lastSamProject?.lastFunction ??
        DEFAULT_SAM_FUNCTION,
      runtime: this.lastSamProject?.runtime ?? SAM_DEFAULT_RUNTIME,
      architecture: this.lastSamProject?.architecture ?? SAM_DEFAULT_ARCHITECTURE,
    };

    try {
      return await this.confirmLocalInvoke(context);
    } catch (error: any) {
      logger.error(
        `[Bridge] Failed to confirm sam_local_invoke: ${
          error?.message || String(error)
        }`,
      );
      return false;
    }
  }

  private buildPostToolSystemPrompt(
    executionSummaries: ToolExecutionSummary[],
  ): string {
    const summaryBlock = this.describeExecutionSummaries(executionSummaries, "•");
    const base = this.baseSystemPrompt?.trim();
    const instructions = [
      "You have already executed the tools listed below; treat the summary as ground truth.",
      "Begin your response by explicitly stating which actions succeeded or failed, matching the wording in the summary.",
      "Do not claim a failure when the summary shows success, and do not output JSON unless the user asked for it.",
      "Only request another tool if additional work is required based on the user's latest request.",
    ].join(" ");
    if (base && base.length > 0) {
      return `${base}\n\n${summaryBlock}\n\n${instructions}`;
    }
    return `${summaryBlock}\n\n${instructions}`;
  }

  private describeExecutionSummaries(
    executionSummaries: ToolExecutionSummary[],
    bullet: string,
  ): string {
    if (!executionSummaries.length) {
      return `${bullet} No tools have been executed yet.`;
    }

    return executionSummaries
      .map(
        (summary) => `${bullet} ${this.formatExecutionSummary(summary)}`,
      )
      .join("\n");
  }

  private formatExecutionSummary(summary: ToolExecutionSummary): string {
    const status = summary.skipped
      ? "skipped"
      : summary.success
      ? "succeeded"
      : "failed";
    const details: string[] = [];
    const projectDir =
      summary.args?.project_directory || this.lastSamProject?.directory;
    if (projectDir) {
      details.push(`project ${projectDir}`);
    }
    if (summary.toolName === "sam_local_invoke") {
      const fnName =
        summary.args?.resource_name ||
        this.lastSamProject?.lastFunction ||
        DEFAULT_SAM_FUNCTION;
      details.push(`function ${fnName}`);
    }
    if (!summary.success && summary.error) {
      details.push(summary.error);
    }
    const detailText = details.length ? ` (${details.join(", ")})` : "";
    const base = `${summary.toolName} ${status}${detailText}`;
    if (summary.message) {
      return `${base}: ${summary.message}`;
    }
    return base;
  }

  private composeFinalResponse(
    llmContent: string,
    executionSummaries: ToolExecutionSummary[],
  ): string {
    if (!executionSummaries.length) {
      return llmContent;
    }

    const summaryBlock = `Completed actions:\n${this.describeExecutionSummaries(
      executionSummaries,
      "-",
    )}`;
    if (!llmContent || !llmContent.trim()) {
      return summaryBlock;
    }
    return `${summaryBlock}\n\nModel response:\n${llmContent.trim()}`;
  }

  private extractToolResultDetails(
    result: any,
  ): {
    success?: boolean;
    message?: string;
    rawOutput: string;
  } {
    const rawOutput =
      typeof result === "string" ? result : JSON.stringify(result);

    const parsedTopLevel =
      typeof result === "string" ? safeJsonParse(result) : result;
    if (!parsedTopLevel || typeof parsedTopLevel !== "object") {
      return { rawOutput };
    }

    let success: boolean | undefined =
      typeof parsedTopLevel.success === "boolean"
        ? parsedTopLevel.success
        : undefined;
    let message: string | undefined =
      typeof parsedTopLevel.message === "string"
        ? parsedTopLevel.message.trim()
        : undefined;

    const inspectInnerPayload = (payload: any) => {
      if (!payload || typeof payload !== "object") {
        return;
      }
      if (
        typeof payload.message === "string" &&
        payload.message.trim().length > 0 &&
        !message
      ) {
        message = payload.message.trim();
      }
      if (
        typeof payload.output === "string" &&
        payload.output.trim().length > 0 &&
        !message
      ) {
        message = payload.output.trim();
      }
      if (typeof payload.success === "boolean" && success === undefined) {
        success = payload.success;
      }
    };

    if (Array.isArray((parsedTopLevel as any).content)) {
      for (const item of (parsedTopLevel as any).content) {
        if (item?.type === "text" && typeof item.text === "string") {
          const inner = safeJsonParse(item.text);
          if (inner) {
            inspectInnerPayload(inner);
          } else if (!message) {
            message = item.text.trim();
          }
        }
      }
    }

    inspectInnerPayload(parsedTopLevel);

    if (typeof (parsedTopLevel as any).isError === "boolean") {
      success =
        success !== undefined ? success : !(parsedTopLevel as any).isError;
    }

    return { success, message, rawOutput };
  }
}

function safeJsonParse(value: string): any | null {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}
const DEFAULT_SAM_PROJECT_BASE = path.resolve(
  process.env.SAM_PROJECT_BASE ?? "/Users/srirammv/seagl/aws-sam-projects",
);
const SAM_DEFAULT_RUNTIME = process.env.SAM_DEFAULT_RUNTIME ?? "python3.10";
const SAM_DEFAULT_ARCHITECTURE =
  process.env.SAM_DEFAULT_ARCHITECTURE ?? "arm64";
const SAM_DEFAULT_DEPENDENCY_MANAGER =
  process.env.SAM_DEFAULT_DEPENDENCY_MANAGER ?? "pip";
const DEFAULT_SAM_FUNCTION =
  process.env.SAM_DEFAULT_FUNCTION ?? "HelloWorldFunction";
const PROJECT_DIR_TOOLS = new Set<string>([
  "sam_init",
  "sam_build",
  "sam_local_invoke",
  "sam_local_start_api",
  "sam_local_start_lambda",
  "sam_deploy",
  "sam_sync",
  "sam_package",
]);
