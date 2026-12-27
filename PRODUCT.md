# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

Rendered in a Tauri v2 / WebView2 desktop shell on **Windows 10 and Windows 11 (x64)** with **WSL2** integration for Linux-installed coding CLIs (macOS and Linux desktop builds planned). The visual language is Usagii's own (`docs/DESIGN_SYSTEM.md`), not native Windows controls.

## Users

Developers who run AI coding agents daily across long sessions, multiple models, vendor CLIs, and Git worktrees — switching agents mid-thread when hitting rate limits, requesting a second-opinion review, running background automations, or isolating work and personal accounts.

## Product Purpose

Usagii is a local-first desktop workspace for AI coding agents. It runs 43+ official vendor CLIs alongside direct API and local model endpoints (Ollama, LM Studio, custom endpoints) inside one fast desktop app, keeping one durable, replayable SQLite thread per task across harnesses — with Git worktrees, diff review, integrated terminals, a native isolated browser with annotation and agent takeover, background Automations, parallel subagents, and checkpoint `/rewind`.

## Positioning

Coding agent tools are siloed per vendor: switching harness or model mid-refactor means starting a blank chat or dumping tens of thousands of raw tokens. Usagii stores canonical session history locally in SQLite and compiles compact **`Summary` handoffs** (~16 KB in milliseconds, zero LLM calls) with just-in-time local recall and **`Full history`** replay on demand — plus delta file reads, passing-log collapse, and 20 provider prompt-cache policies.

## Operating Context

Long desktop coding sessions with a main chat column, up to two right split panes (browser preview, Git diff, file explorer, terminal), and a docked bottom terminal drawer open side by side. Settings is opened on demand with grouped vertical navigation on the left, then closed to return to the workspace.

## Capabilities and Constraints

- **Locked auth boundary:** Consumer subscriptions stay exclusively inside official installed vendor CLIs (`OfficialBinaryRoute`); Usagii never scrapes, stores, or proxies vendor OAuth tokens or cookies. Direct API keys enter via the native Win32 masked credential dialog and are stored in the OS keychain (`DirectApiKeyRoute`).
- **Workspace profiles:** Isolated profiles separate CLI logins, API keys, MCP secrets, browser cookies, and usage stats while letting users share projects or settings when desired.
- **Automations & safety:** Visual Automations Builder and `/automate` support schedule, Git, session, and tool triggers; agent-proposed automations always require explicit inline approval before activating.
- **Locales:** English (`en`), Japanese (`ja`), Simplified Chinese (`zh-Hans`), and Traditional Chinese (`zh-Hant`).
- **WebView2 overlay coordination:** Native WebView2 browser panes park off-screen with live screencast under `<ModalHost />` modals and cut `SetWindowRgn` holes under `<GlassPopover />` popovers so web content never clips over app chrome.
- **Settings sections:**
  - *App:* General, Profiles, Notifications, Keybindings, Appearance
  - *Workspace:* Browser, Computer, Project
  - *AI:* Providers, Harnesses, Context & Cache, Agents, Subagents, Usage
  - *Extensions:* Integrations, MCP, Skills, Commands, Plugins
  - *System:* Recovery & Updates, About (plus Diagnostics in development builds only)
- **Extensibility roadmap:** Custom Mods (`MOD_API_VERSION = 1`, versioned API + safe-mode boot) are planned for `v0.1.1`.

## Brand Commitments

- **Name:** Usagii (with the rabbit-and-moon emblem; see [`TRADEMARKS.md`](TRADEMARKS.md)).
- **Visual direction:** Recorded in [`docs/DESIGN_SYSTEM.md`](docs/DESIGN_SYSTEM.md) (Usagi Alabaster & Honey palette, recessed shell framing an elevated flat canvas, `9999px` pill standalone controls vs. `8px` stacked list rows, and expressive motion curves). Settings uses a grouped vertical navigation layout on the left.

## Evidence on Hand

Only reproducible local engine benchmarks (`bun run scripts/perf-check.ts` and `docs/spikes/abort.md`) exist. Do not fabricate testimonials, customer counts, external benchmarks, or pricing.

## Product Principles

1. **One durable record across harnesses:** Never lose context, approvals, or evidence on a mid-thread switch.
2. **Respect vendor boundaries:** Official binaries own subscription auth; secrets never touch IPC, SQLite, or logs.
3. **Daily-driver reliability first:** Sub-second abort, crash recovery, checkpoint `/rewind`, and accessibility are core features, not polish.
4. **Fast to operate:** Dense, calm, scannable working surfaces over decoration.

## Accessibility & Inclusion

WCAG 2.1 AA contrast enforced in CI (`packages/ui/test/contrast.test.ts`), alongside Reduce motion, High contrast, Reduce transparency, forced colors, full keyboard navigation, and four locales (`en`, `ja`, `zh-Hans`, `zh-Hant`).
