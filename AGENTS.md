# Project AGENTS.md

> Project-specific instructions. Inherits global behavior from `~/.codex/AGENTS.md`.

## Project Info

### Purpose

> Local MCP server (stdio, or HTTP on this computer only) that exposes YouTube Data API v3 and YouTube Analytics API v2 data (channel, health, audience, discovery, retention, engagement, public channel research) as MCP tools and prompts, and uploads and edits the owner's videos, authenticated with the channel owner's own Google OAuth credentials.

### Language / Framework

> TypeScript (strict, ESM, `module`/`moduleResolution: Node16`, target ES2022) on Node.js. `@modelcontextprotocol/sdk` (stdio transport), `googleapis`, `zod` v4. No database; OAuth state lives in local JSON files.

### Key Entry Points

> `src/index.ts` (stdio entry), `src/http.ts` (HTTP entry), `src/server/create-server.ts` (tool/prompt registration), `src/tool-configs.ts` (tool aggregator), `src/prompt-configs.ts` (MCP prompts), `src/types.ts` (`ToolConfig`, `ToolContext`, `ToolResult`), `src/youtube/youtube-client.ts` (all Google API calls), `src/auth/channel-access.ts` (per-channel OAuth), `src/auth/sign-in.ts` (browser sign-in), `src/auth/app-access.ts` (app sign-in for HTTP), `src/youtube/tools/*-configs.ts` (tool definitions), `tests/*.test.ts` (unit tests), `build/index.js` (compiled `bin`)

---

## Commands

| Task | Command |
|------|---------|
| **Build** | `npm run build` (`tsc` into `build/`, then `chmod 755 build/index.js`) |
| **Test** | `npm run test:unit` (mocked API, no login needed). Live smoke test: `npm run build && ./test_all_tools.sh` (see Testing). `npm test` runs the live smoke test and then opens the MCP Inspector, which blocks |
| **Format** | None configured (no Prettier or other formatter) |
| **Lint / Typecheck** | `npx tsc --noEmit` (no linter configured) |
| **Run** | `npm run dev` (`tsx src/index.ts`, stdio, no host/port). `npm run serve` (built HTTP server, 127.0.0.1:8765); `scripts/service.sh install` keeps it running on macOS. `npm run inspect` opens the MCP Inspector UI against the dev server. Run from the repo root (see Coding Style & Architecture) |

> Install dependencies with `npm ci`. The type check and build are expected to pass with no errors. `.github/workflows/test.yml` runs the build and unit tests on every pull request and on pushes to `main`. Run them locally before pushing.

### Required Verification Flow

After editing files:

```text
1. Run the project-native formatter for changed files, if configured.
2. Run the project-native lint or typecheck command, if configured.
3. Run the relevant tests.
4. Review the diff.
5. Declare completion only after verification passes or clearly report failures.
```

If the project has no formatter, linter, or tests yet, state that explicitly and
verify with the best available command.

---

## Conventions

### Testing

> **Unit tests** live in `tests/*.test.ts` and use Node's built-in `node:test` and `node:assert/strict`, run through `tsx`. They run against `src/`, so no build is needed. There is no coverage tooling.
>
> - Single file: `node --import tsx --test tests/public-channel-videos.test.ts`
> - Single test: `node --import tsx --test --test-name-pattern="thumbnail falls back" tests/public-channel-videos.test.ts`
> - To mock Google, follow `fakeYouTube` in `tests/public-channel-videos.test.ts`: it replaces `request` on an `OAuth2Client`, so the real `googleapis` client and `YouTubeClient` code still run.
> - To test a tool without Google, call its handler from `allTools` with a stub client, as `runTool` does in `tests/analytics-tools.test.ts`.
> - `get_public_channel_videos` has full coverage. `tests/analytics-tools.test.ts` covers regressions in the demographics, geographic, retention, and weekday code. `tests/auth.test.ts` covers sign-in and channel selection. `tests/http.test.ts` covers the HTTP server and app sign-in. `tests/comment-tools.test.ts` covers the comment tools. `tests/upload-tools.test.ts` covers the upload tools, including resumable uploads against a local HTTP server. Other tools have no unit tests.
> - `tsconfig.json` includes only `src/`, so `npx tsc --noEmit` does not type-check `tests/`.
>
> **Live smoke scripts** are in the repo root (`test_all_tools.sh`, `test_health_tools.sh`, `test_video_tools.sh`). Each pipes a JSON-RPC `tools/call` message into `node build/index.js` and checks the output for `"result"` without `"isError":true`.
>
> - Tool errors come back inside `"result"` with `"isError":true`; the scripts report those as FAILED. SUCCESS does not mean the numbers are right, so read the response text.
> - The scripts call the real Google APIs. They need exactly one authorized channel (`npm run authorize`) and use hardcoded 2025 date ranges.
> - Build before running them, because they execute `build/`, not `src/`.
> - Single tool: `echo '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_engagement_metrics","arguments":{"startDate":"2025-01-01","endDate":"2025-01-15"}}}' | node build/index.js`
> - For interactive checks, use `npm run inspect`.

### Coding Style & Architecture

> **Config-driven tools.** Every MCP tool is a `ToolConfig` object (`name`, `description`, zod `schema`, `handler(params, context)`) exported in a per-category array from `src/youtube/tools/<category>-configs.ts`, `src/auth/tool-configs.ts`, or `src/server/info-configs.ts`.
>
> - `src/tool-configs.ts` spreads those arrays into `allTools`.
> - `src/server/create-server.ts` loops over `allTools` and calls `server.registerTool`. It never registers tools by hand.
> - Prompts follow the same pattern via `allPrompts` in `src/prompt-configs.ts`.
>
> To add a tool:
>
> 1. Add a config to the right category file, or create a new file.
> 2. If you created a file, spread its array into `allTools`.
> 3. Add any new Google API call as a method on `YouTubeClient`.
>
> `schema` must be a `z.object(...)`, because `create-server.ts` passes `schema.shape` as the input schema.
>
> **Handler data flow (separation of concerns):**
>
> 1. `getYouTubeClient(channelId?)` returns the cached `YouTubeClient` for that channel. In `src/tool-configs.ts`, `forChannel` adds the optional `channelId` to analytics tools and binds it, so their handlers call `getYouTubeClient()`. Comment and upload tools require a channel ID and pass it themselves.
> 2. A `YouTubeClient` method returns the raw API response. This class is the only place that calls `googleapis`.
> 3. `src/utils/parsers/` turns analytics rows and column headers into objects.
> 4. `src/utils/transformers/` computes derived statistics.
> 5. `src/utils/formatters/<category>.ts` analyzes the data and renders the text.
> 6. The handler returns `{ content: [{ type: "text", text }] }`.
>
> Handlers catch their own errors and return `isError: true`. `create-server.ts` also wraps every handler as a fallback.
>
> **Context injection.** Handlers receive `{ channels, getYouTubeClient }` from `create-server.ts`. `ChannelAccess` caches one `YouTubeClient` per channel.
>
> **Auth.**
>
> - Each channel has one sign-in, used by every tool: `src/auth/token-<channel-ID>.json`. `authorize_channel`, the HTTP sign-in page, or `npm run authorize` creates it, always through `ChannelAccess.authorize`.
> - `ChannelAccess` resolves `src/auth/` against `process.cwd()`, so the server must be started from the repo root, and MCP client configs must set `cwd` to it. It rereads the token file on every call, so changes need no restart.
> - Over HTTP, apps sign in to this server, not to Google. `AppAccess` issues their tokens and saves only hashes, in `src/auth/token-apps.json`. Any allowed app can use every channel.
> - The HTTP server must stay on 127.0.0.1: `upload_video` reads local files. Keep app redirects limited to loopback addresses; registration is open to any web page, so that limit is what stops one from collecting a sign-in. The approval page does not stop programs already running on this computer, which can sign themselves in.
> - `src/auth/credentials.json` can be a Web or Desktop OAuth client.
> - A new Google API that needs another permission must be added to `SCOPES` in `src/auth/sign-in.ts`, and owners must authorize again.
> - Create OAuth clients with `google.auth.OAuth2` from `googleapis`, because `googleapis` silently drops clients built by other `google-auth-library` versions.
> - All of these auth files are gitignored. Never read or commit them.
>
> **Stdout is the JSON-RPC channel over stdio.** Log with `console.error` only; `console.log` corrupts the protocol stream. Log `error.message` rather than raw Google API error objects, which can contain credentials.
>
> **MCP capabilities.** The SDK registers the `tools` and `prompts` capabilities itself. Do not pass `capabilities` to `McpServer`. The server implements no resources.
>
> **Third-party text.** `get_public_channel_videos` returns titles, descriptions, and tags written by strangers. `src/utils/formatters/public-channel.ts` wraps them in randomized BEGIN/END markers so clients treat them as data. Do the same for any new tool that returns other people's text.
>
> **Quota.** `get_public_channel_videos` reads the uploads playlist and never calls `search.list`, which costs far more quota. Keep it that way.
>
> **Writes.** Send inserts with `{ retry: false }` and never wrap them in `withRetry`, because a repeat can create a duplicate. Video files go through `src/youtube/resumable-upload.ts`, which resumes inside one upload session. Work that can outlast a tool call runs through `JobTracker` in `src/utils/jobs.ts`.
>
> **Percentages and dates.** `formatPercentage()` already appends `%`. YouTube Analytics dates are date-only strings that parse as UTC, so read them with `getUTC*` methods.
>
> **ESM imports.** Relative imports must use the `.js` extension (`./types.js`), as required by Node16 module resolution.
>
> **Docs drift.** The README's registration example (`server.tool`, `allToolConfigs`) and its tool list are out of date. Treat `src/server/create-server.ts` and `src/tool-configs.ts` as the source of truth.
>
> **Task docs.** Planned work goes in `docs/tasks/backlog/NNNN-*.md` and moves to `docs/tasks/finished/` when done.

### 🤖 Model Routing & Token Enforcement

- **Spec Writers & Architecture Reviewers:**
  - **Model:** `GPT-5.5`
  - **Reasoning Tier:** `High` (or `Medium`)
  - *Use Case:* High-level context synthesis and architectural guardrails.
- **Implementers & TDD Repair Loops:**
  - **Model:** `GPT-5.4-Mini` OR route strictly to the `Speed` profile.
  - **Reasoning Tier:** `Light`
  - *Use Case:* Writing basic unit tests and localized file modifications. This stops execution loops from burning premium limits.
- **Max Iteration Loop Limit:** Subagents are capped at a maximum of **3 regression/repair loops** per task. If a test fails 3 times sequentially, the agent **MUST halt**, save an error state, and hand execution back to the human.
- **Tool-Call Hard Cap:** Hard-cap tool calls at a maximum of **12,000 input tokens** to prevent context blowout from massive files.
---

## Token-Saver File Boundaries

- Keep generated files, secrets, logs, coverage reports, dependency folders,
  local databases, and binary assets out of agent context by default.
- Projects should maintain:
  - `AGENTS.md` path guidance and LeanCTX path controls for Codex context-budget exclusions.
  - `.codexignore` only when local tooling is verified to consume it.
  - `.claude/settings.json` for Claude Code permissions and tool behavior.

- If this repository requires broader or narrower exclusions, update the local
  settings or context-layer files instead of weakening global behavior.
- Keep `.claude/settings.local.json` for private machine-local Claude settings
  only, and do not commit it.

---

## Development Workflow

This repository inherits the global session requirements:

- Use LeanCTX for AST-aware workspace scoping when available.
- Activate Caveman for conversational efficiency when available.
- Treat Superpowers as optional. Invoke it only when explicitly requested or
  when an active workflow already requires it.

When Superpowers is manually invoked, follow the active Superpowers skill
workflow, including its spec, plan, worktree, and verification requirements.

When Superpowers is not in use, follow this repository's normal development and
verification rules.

### 1. Planning And Subagents

Use subagents only when persistent task state, parallel investigation,
isolation, or review checkpoints materially help.

Do not spawn additional agents for docs-only edits, one-file fixes, simple
config changes, command output checks, formatting, linting, or tasks where all
steps must be performed sequentially.

Default flow:

```text
1. Clarify the goal or use the active Superpowers plan when one exists.
2. Split the work into atomic tasks with clear file ownership and verification.
3. Keep sequential or tightly coupled work in the main agent.
4. Use focused subagents only for independent tasks.
5. Use the main agent as supervisor and final reviewer.
```

### 2. Test-Driven Development

This repository prefers TDD by default for non-trivial code changes.

Follow the Red, Green, Refactor cycle when practical:

1. Write a failing test.
2. Verify the test fails with the project-native test command.
3. Implement the minimum code required.
4. Refactor while keeping tests green.

For trivial changes, documentation-only edits, or config-only changes, use the
most relevant verification command instead.

### 3. Code Review And Branch Completion

Workflow:

```text
Request code review
        |
Address feedback
        |
Run verification
        |
Merge or create PR
        |
Clean up branch
```

---

## Instruction Precedence

Instruction precedence is:

```text
Local AGENTS.md
        |
Applicable skills, including Superpowers when invoked
        |
Global ~/.codex/AGENTS.md
```

Project-specific overrides should be placed under the **Conventions** section
whenever possible.

---

## Memory Management

### Context & Active Knowledge
- State tracking, temporal facts, and session discoveries are managed natively by LeanCTX via `ctx_knowledge`.
- Do not attempt to automatically write correction logs, session journals, or lessons learned to an external Obsidian vault or personal notes.
- If high-leverage architectural changes or unique domain patterns are established, focus entirely on the engineering execution loop. 
- Provide a clean, markdown-formatted technical summary of the session *only* if explicitly requested by the human for manual curation.
