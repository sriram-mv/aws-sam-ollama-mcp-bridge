# Ollama AWS Serverless MCP Bridge

This bridge connects a local Ollama model to the **AWS Serverless MCP Server** so you can drive the SAM CLI with natural-language prompts. It automatically discovers the MCP tools (`sam_init`, `sam_build`, `sam_deploy`, `sam_local_invoke`, …), decides which ones to call, and chains them when a prompt expects multiple steps.

## Highlights
- **Prompt-based workflow** – ask for “initialize a SAM project …” or “build … then locally invoke …” and the bridge runs the right commands.
- **Path and default handling** – normalises project directories, creates missing folders, and fills defaults for SAM options.
- **Session memory** – remembers the most recent SAM project and default function so follow-up prompts like “build the project and locally invoke it” re-use the right directory.
- **Safeguarded invokes** – always asks for confirmation before running `sam_local_invoke` so you can double-check the target project/function.
- **Streaming feedback** – logs every MCP request/response so you can see exactly what the SAM CLI returned.

## Prerequisites
| Requirement | Notes |
|-------------|-------|
| Ollama | Install from [ollama.com](https://ollama.com). Pull `qwen2.5-coder:7b-instruct` (`ollama pull qwen2.5-coder:7b-instruct`). Start the daemon in another terminal with `ollama serve` so the bridge can connect. |
| AWS Serverless MCP | Clone `https://github.com/awslabs/mcp` and ensure the `src/aws-serverless-mcp-server/venv310` virtualenv is available. |
| AWS credentials | Configure through `~/.aws/credentials` or env vars (`AWS_PROFILE`, `AWS_REGION`, etc.). |
| Docker (optional) | Required for `sam_local_invoke`. |

## Configuration (`bridge_config.json`)
The repo ships with a ready-to-use config that:

- Launches the serverless MCP with write permissions (`awslabs.aws-serverless-mcp-server --allow-write`).
- Points the LLM client at `http://localhost:11434` and `qwen2.5-coder:7b-instruct`.
- Sets a system prompt reminding the model to respond with JSON when invoking tools.

Override values (e.g. model name or AWS profile) directly in `bridge_config.json`. When `sam_init` prompts omit a path, the bridge writes projects to `/Users/srirammv/seagl/aws-sam-projects` unless you override `SAM_PROJECT_BASE` (env var). Runtime defaults follow the env vars `SAM_DEFAULT_RUNTIME` (`python3.10`), `SAM_DEFAULT_ARCHITECTURE` (`arm64`), and `SAM_DEFAULT_DEPENDENCY_MANAGER` (`pip`). The bridge also caches the last project directory and function so vague requests (“build the project and locally invoke it”) re-use that context; tune the fallback function via `SAM_DEFAULT_FUNCTION` (default `HelloWorldFunction`).

## Run the bridge
```bash
# install dependencies once
npm install

# interactive chat (recommended)
LOG_LEVEL=info npm run start
```

> Tip: leave `ollama serve` running while you drive the bridge. The bridge spawns runner processes automatically, so you usually don’t need to launch `ollama runner` manually unless you’re debugging.

Within the interactive loop:

- Type any prompt to execute it.
- `list-tools` prints the discovered MCP tools.
- `quit` cleanly shuts everything down.

For a single non-interactive run:

```bash
LOG_LEVEL=info npm run run-once -- 'build the project …'
```

## Demo prompts
| Intent | Prompt |
|--------|--------|
| Initialise a project | `Initialize a new AWS SAM project named serverless-arm-test at /Users/srirammv/seagl/aws-sam-projects with runtime python3.10, architecture arm64, and dependency manager pip.` |
| Build then invoke | `Build the SAM project at /Users/srirammv/seagl/aws-sam-projects/serverless-arm-test and then locally invoke HelloWorldFunction.` |
| Quick local invoke | `Locally invoke HelloWorldFunction from /Users/srirammv/seagl/aws-sam-projects/serverless-arm-test using sample event.json.` |

## Logging tips
- Set `LOG_LEVEL=debug` to see tool detection, request payloads, and raw MCP responses.
- The bridge prints `Tool response payload: …` for every MCP call, showing the exact SAM output.
- MCP stderr is normalised: INFO/WARN/ERROR appear at their natural levels rather than spamming `Process stderr`.

## Customising behaviour
- **Keywords:** update `EXTRA_KEYWORDS` in `src/tool-registry.ts` to teach the bridge new phrases.
- **Defaults:** tweak the `SAM_*` env vars (see `.env.template`) or adjust the fallback logic in `src/bridge.ts` if you need different remembered-project behavior.
- **Models:** change `llm.model` in `bridge_config.json` to any Ollama model that handles JSON-format instructions reliably.

## Troubleshooting
- **Wrong tool detected:** run with `LOG_LEVEL=debug` to inspect “Detected tool candidates” and adjust keywords accordingly.
- **`sam_local_invoke` errors:** confirm Docker is running and the function name matches the logical ID in `template.yaml`.
- **Existing directory warnings:** `sam_init` surfaces the underlying SAM CLI message; delete the directory or choose a new name and rerun.

That’s all you need—start the bridge, give it plain-language instructions, and let the AWS Serverless MCP handle the SAM workflow. Happy building!

## Demo

![Startup banner](assets/startup.png)

![Bridge demo screenshot](assets/demo.png)
