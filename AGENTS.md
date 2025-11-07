# Repository Guidelines

Use this guide to keep contributions predictable.

## Project Structure & Module Organization
`src/main.ts` runs the interactive loop and `src/run-once.ts` handles single prompts. `src/bridge.ts` coordinates the LLM ↔ MCP handshake and now keeps lightweight session memory (last SAM project, defaults); transports live in `src/mcp-client.ts` and `src/llm-client.ts`, while keyword routing sits in `src/tool-registry.ts`. Shared types stay in `src/types/` plus `src/types.ts`. Runtime settings live in `bridge_config.json` and `.env.template`. Use `prompts/sample_prompts.txt` for canned scenarios and `assets/` for reference imagery.

## Build, Test, and Development Commands
- `npm install` — install TypeScript, ts-node, and runtime deps.
- `npm run build` — run `tsc` to type-check and emit `dist`.
- `LOG_LEVEL=info npm run start` — interactive loop for day-to-day dev.
- `LOG_LEVEL=debug npm run run-once -- 'build the project…'` — single prompt with verbose tracing for repros.

## Coding Style & Naming Conventions
Stick to 2-space indentation, TypeScript 4.9, and ES module syntax. Keep filenames kebab-case, classes `PascalCase`, and variables `camelCase`. Prefer small pure helpers and send diagnostics through the shared `logger`, reserving stdout for bridge replies. Extend definitions in `src/types` whenever you add fields so calling sites stay typed.

## Testing Guidelines
There is no dedicated test runner yet, so validate flows with `LOG_LEVEL=debug npm run run-once` plus prompts from `prompts/sample_prompts.txt`, and paste the MCP transcript into your PR. If you add automated checks, place `*.spec.ts` beside the module and run them via `npx ts-node path/to/spec`, sharing any SAM templates or mock MCP payloads needed for replay.

## Commit & Pull Request Guidelines
Follow the Conventional Commits pattern already in history (`feat(prompt): …`, `assets: …`). Keep each commit scoped to a bridge behavior. PRs should summarize the change, list verification prompts, mention edits to `bridge_config.json`/`.env.template`, and attach helpful logs or screenshots.

## Security & Configuration Tips
Never commit AWS credentials or Ollama tokens; rely on env vars documented in `.env.template`. Treat `bridge_config.json` as local defaults—describe personal overrides instead of checking them in. Update `SAM_PROJECT_BASE`, the `SAM_DEFAULT_*` vars (including `SAM_DEFAULT_FUNCTION`), or `EXTRA_KEYWORDS` deliberately and document the operational impact. Preserve the interactive confirmation before `sam_local_invoke` unless you have a clear safety alternative.
