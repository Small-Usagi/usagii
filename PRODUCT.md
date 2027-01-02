# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

Rendered in a Tauri v2 / WebView2 desktop shell on **Windows 10 and Windows 11 (x64)** with **WSL2** integration for Linux-installed harnesses (macOS and Linux desktop builds planned). The visual language is Usagii's own (`docs/DESIGN_SYSTEM.md`), not native Windows controls.

## Users

Developers who run AI coding agents daily across long sessions, multiple models, harnesses, and Git worktrees — switching harnesses mid-thread when hitting rate limits, requesting a second-opinion review, running background automations, or isolating work and personal accounts.

## Product Purpose

Usagii is a local-first desktop workspace for AI coding agents. It runs 47 built-in and custom ACP harnesses alongside 350+ built-in providers, local models (Ollama, LM Studio) and custom endpoints inside one fast desktop app, keeping one durable, replayable SQLite thread per task across harnesses — with Git worktrees, diff review, integrated terminals, a native isolated browser with annotation and agent takeover, dev server controls, computer use, tabs in separate windows, background Automations, parallel subagents, and `/rewind` that can be undone.

## Positioning

Coding agent tools are siloed per vendor: switching harness or model mid-refactor means starting a blank chat or dumping tens of thousands of raw tokens. Usagii stores canonical session history locally in SQLite and compiles compact **`Summary` handoffs** (under 2,000 tokens unless pinned context is larger, built locally with zero LLM calls) with lookup of earlier messages (a tool, or the command `usagii-lookup` for harnesses that take no MCP servers) and **`Full history`** replay on demand — plus short notes for files attached again, passing-log collapse, and 20 provider prompt-cache policies.

## Operating Context

Long desktop coding sessions with a main chat column, up to two right split panes (browser, Git diff, file explorer, side chat, terminal), and a docked bottom terminal drawer open side by side. Tabs and whole panes can move to their own window, except browser tabs. Settings is opened on demand with grouped vertical navigation on the left, then closed to return to the workspace.

## Capabilities and Constraints

- **Locked auth boundary:** Consumer subscriptions stay inside official installed vendor CLIs (`OfficialBinaryRoute`), except where a vendor officially permits open-source apps to use direct OAuth with dynamic registration (`DirectOAuthRoute`, e.g., OpenAI Sign in with ChatGPT, stored encrypted in `EngineSecretStore`). Usagii never scrapes vendor CLI credential files or impersonates third-party CLI client IDs. Direct API keys are typed into a password field in Settings, go to the desktop host through a dedicated command and are stored in Windows Credential Manager (`DirectApiKeyRoute`).
- **One setup for every harness:** MCP servers, skills, slash commands, `AGENTS.md` rules, agents (Build, Ask and your own) and subagent roles are set up once and reach whichever harness runs the chat. A few harnesses do not take MCP servers or subagents from Usagii; see [MCP servers](docs/HARNESSES_AND_PROVIDERS.md#mcp-servers).
- **Generative UI:** Agents can answer with forms, choices, charts, tables and diagrams.
- **Usage:** Shows what is left of each plan or prepaid credit that reports it. Nothing is estimated.
- **Workspace profiles:** Isolated profiles separate harness logins, API keys, MCP secrets, browser cookies, and usage stats while letting users share projects or settings when desired.
- **Automations & safety:** Visual Automations Builder and `/automate` support schedule, Git, session, and tool triggers; agent-proposed automations always require explicit inline approval before activating.
- **Computer use:** While an agent controls another app, a pill names that app and offers Stop. The tray and a shortcut stop it too.
- **Locales:** English (`en`), Japanese (`ja`), Simplified Chinese (`zh-Hans`), and Traditional Chinese (`zh-Hant`).
- **WebView2 overlay coordination:** Native WebView2 browser panes park off-screen with live screencast under `<ModalHost />` modals and cut `SetWindowRgn` holes under `<GlassPopover />` popovers so web content never clips over app chrome.
- **Settings sections:**
  - *App:* General, Profiles, Notifications, Keybindings, Appearance
  - *Workspace:* Browser, Computer use, Project
  - *AI & orchestration:* Providers, Harnesses, Context & Cache, Agents, Subagents, Usage
  - *Extensions:* Integrations, MCP servers, Skills, Commands, Plugins
  - *System:* Updates & Backup, About
- **Extensibility roadmap:** Custom Mods (`MOD_API_VERSION = 1`, versioned API + safe-mode boot) are planned for `v0.1.1`.

## Brand Commitments

- **Name:** Usagii (with the rabbit-and-moon emblem; see [`TRADEMARKS.md`](TRADEMARKS.md)).
- **Visual direction:** Recorded in [`docs/DESIGN_SYSTEM.md`](docs/DESIGN_SYSTEM.md) (Usagi Alabaster & Honey palette, recessed shell framing an elevated flat canvas, `9999px` pill standalone controls vs. `8px` stacked list rows, and expressive motion curves). Settings uses a grouped vertical navigation layout on the left.

## Evidence on Hand

Only reproducible local engine benchmarks (`bun scripts/readme-bench.ts`, `bun run scripts/perf-check.ts` and `docs/spikes/abort.md`) exist. Do not fabricate testimonials, customer counts, external benchmarks, or pricing.

## Product Principles

1. **One durable record across harnesses:** Never lose context, approvals, or evidence on a mid-thread switch.
2. **Respect vendor boundaries:** Official binaries own subscription auth; API keys stay out of the engine's IPC messages, SQLite and logs.
3. **Daily-driver reliability first:** Sub-second abort, crash recovery, checkpoint `/rewind`, and accessibility are core features, not polish.
4. **Fast to operate:** Dense, calm, scannable working surfaces over decoration.

## Accessibility & Inclusion

WCAG 2.1 AA contrast enforced in CI (`packages/ui/test/contrast.test.ts`), alongside Reduce motion, High contrast, Reduce transparency, forced colors, full keyboard navigation, and four locales (`en`, `ja`, `zh-Hans`, `zh-Hant`).
