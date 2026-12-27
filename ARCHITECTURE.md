# Architecture

System map and repository layout for **Usagii** — a local-first desktop workspace for AI coding agents built with **Tauri v2 (Rust)**, **Bun (TypeScript engine sidecar)**, and **Solid 2.0 (WebView2 UI)**.

> Update this file whenever a top-level folder or workspace package is added, renamed, or removed — [`tests/architecture.test.ts`](tests/architecture.test.ts) enforces parity in CI.

---

## System Overview

Usagii runs as three cooperating local processes with strict trust boundaries:

```text
┌─────────────────────────────────────────────────────────────────────────┐
│  WebView2 UI  (packages/ui — Solid 2.0 + Vite :1420)                    │
│  Primitives · Registries · Features · Settings · 4-locale i18n          │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │ Tauri IPC (envelope-checked)
┌───────────────────────────────▼─────────────────────────────────────────┐
│  Desktop Host  (src-tauri — Rust / Tauri v2)                            │
│  Window/Tray · Native WebView2 Browser Panes · Win32 Credential Prompt  │
│  Keychain · Bounded Attachment Picker · Engine Watchdog                 │
└───────────────┬───────────────────────────────────┬─────────────────────┘
                │ NDJSON named pipe (Zod-validated) │ One-shot zeroized binary pipe
┌───────────────▼───────────────────────────────────▼─────────────────────┐
│  Local Engine Sidecar  (packages/engine — compiled Bun executable)      │
│  Durable Chat · Lean Switch Handoffs · SQLite WAL + FTS5 · Automations  │
│  43 CLI Harnesses (ACP / WSL2) · Direct API / Local Models · GenUI      │
└─────────────────────────────────────────────────────────────────────────┘
```

- **Single source of truth for contracts:** `@usagii/shared` (`packages/shared/`) defines the versioned IPC protocol, Zod payload schemas, auth route unions, and theme tokens shared by the engine and UI.
- **Enforcing security boundary:** The Rust host validates frame envelopes (`src-tauri/src/protocol.rs`) and blocks forbidden WebView message types; the Bun engine strictly validates every payload through `decodeMessage` before any handler runs.
- **Locked auth boundary:** Consumer subscriptions stay inside official installed vendor CLIs (`OfficialBinaryRoute`). Direct API keys enter via the native Win32 masked credential dialog (`CredUIPromptForWindowsCredentialsW`), cross a zeroized one-shot binary pipe, and are stored in the OS keychain (`DirectApiKeyRoute`). Secrets never enter standard IPC frames, SQLite, or logs.

---

## Project Structure

All packages and modules in this repository follow this layout:

```text
usagii/
├── .github/
│   ├── ISSUE_TEMPLATE/                  # Bug report & feature request forms
│   ├── PULL_REQUEST_TEMPLATE.md         # PR checklist (verify, changelog, boundaries)
│   └── workflows/                       # CI, draft CI, and signed release pipelines
├── docs/                                # User guides, design system, spikes & specs
│   ├── GETTING_STARTED.md               # Prerequisites, isolated dev & build guide
│   ├── HARNESSES_AND_PROVIDERS.md       # 43 CLI harnesses, auth boundary & cache policies
│   ├── WORKSPACE_AND_WORKFLOWS.md       # Handoffs, Automations, profiles, hooks & rewind
│   ├── DESIGN_SYSTEM.md                 # Tokens, radii, motion curves & WCAG AA rules
│   ├── PRIMITIVES.md                    # Living catalog of primitives, registries & services
│   ├── COMPONENT_LIBRARY.md             # Component workbench & "Use This, Not That" rules
│   ├── RELEASING.md                     # Changelog format, signing key & tag workflow
│   ├── assets/                          # Theme-adaptive SVGs & benchmark charts
│   ├── design/                          # VS Code theme mapping & design approvals
│   ├── specs/                           # Feature specifications
│   └── spikes/                          # Technical spike verdicts (abort, PTY, preview)
├── packages/                            # Bun workspaces (TypeScript)
│   ├── shared/                          # @usagii/shared — protocol, Zod schemas & tokens
│   │   ├── src/
│   │   │   ├── protocol.ts              # Versioned IPC envelope & decodeMessage/encodeMessage
│   │   │   ├── generative-ui.ts         # 6-macro GenUI schemas, RFC 6902 patches & ui://
│   │   │   ├── theme-tokens.ts          # Built-in --ura-* semantic token maps
│   │   │   ├── contrast.ts              # Pure WCAG 2.1 AA contrast evaluator
│   │   │   ├── worktree-path.ts         # Worktree-relative path validation
│   │   │   ├── usage.ts                 # Usage meter order/visibility schemas
│   │   │   ├── ahp/                     # Agent Hook Protocol shared schemas
│   │   │   └── app/                     # Shared app & project config schemas
│   │   ├── fixtures/                    # Cross-language TS/Rust protocol compat fixtures
│   │   └── test/                        # Schema, fixture & contrast unit tests
│   ├── engine/                          # @usagii/engine — per-user Bun engine sidecar
│   │   ├── src/
│   │   │   ├── acp/                     # Agent Client Protocol transport & framing
│   │   │   ├── adapters/                # Harness adapters (acp/, openrouter/, fake/)
│   │   │   ├── ahp/                     # Universal Agent Hook Protocol runner
│   │   │   ├── automations/             # Triggers, schedules, targets & approval flow
│   │   │   ├── blobs/                   # Content-addressed disk image & output blobs
│   │   │   ├── browser/                 # Browser preview coordination & takeover
│   │   │   ├── cache/                   # 20 provider prompt-cache governance policies
│   │   │   ├── checkpoints/             # Git worktree checkpoints & /rewind
│   │   │   ├── context/                 # Summary handoff compiler, delta reads & compactor
│   │   │   ├── db/                      # Serialized SQLite WAL worker, stores & migrations/
│   │   │   ├── genui/                   # Single-model Generative UI compiler & stream parser
│   │   │   ├── git/                     # Diff, log, blame, hunk apply & worktrees
│   │   │   ├── import/                  # Chat importers for 8 coding tools
│   │   │   ├── ipc/                     # NDJSON named-pipe server & binary private-key pipe
│   │   │   ├── mcp/                     # MCP server lifecycle & config bridge
│   │   │   ├── orchestrator/            # Parallel subagent runner & file-claim locks
│   │   │   ├── profiles/                # Isolated workspace profiles & sharing rules
│   │   │   ├── providers/               # Provider config, multi-harness bindings & probing
│   │   │   ├── pty/                     # ConPTY / terminal session management
│   │   │   ├── search/                  # Multilingual (EN/JA/ZH) external-content FTS5
│   │   │   ├── security/                # Env allowlists & path containment guards
│   │   │   ├── skills/                  # Built-in & workspace SKILL.md discovery
│   │   │   ├── theme/                   # VS Code JSONC theme parser & scope resolver
│   │   │   ├── turns/                   # Durable chat orchestrator & display batching
│   │   │   └── wsl/                     # WSL2 distro harness discovery & execution
│   │   └── test/                        # Engine unit & *.integration.test.ts suites
│   └── ui/                              # @usagii/ui — Solid 2.0 shell (Vite :1420)
│       ├── src/
│       │   ├── primitives/              # Domain-free layout hosts, controls & motion (0 feature imports)
│       │   ├── registries/              # Typed slot registries (panes, modals, settings, commands)
│       │   ├── features/                # Domain modules mounted strictly inside registry slots
│       │   │   ├── automations/         # Automations drawer, builder & approval cards
│       │   │   ├── browser/             # Native WebView2 browser pane & annotation overlay
│       │   │   ├── chat/                # Timeline, thinking/tool blocks & recaps
│       │   │   ├── composer/            # Input, mentions, attachments, effort & handoff toggle
│       │   │   ├── diff/                # Git diff viewer & hunk actions
│       │   │   ├── explorer/            # Project file tree & file preview
│       │   │   ├── genui/               # Interactive Generative UI renderers
│       │   │   ├── subagents/           # Parallel subagent timeline & status
│       │   │   └── terminal/            # Docked & split terminal panes
│       │   ├── components/              # AppShell, chat chrome & shell wiring
│       │   ├── pages/                   # Workspace views & grouped settings/ pages
│       │   ├── lib/                     # Engine IPC client, sessions, markdown & sync-signal
│       │   ├── i18n/                    # 4-locale catalog (en, ja, zh-Hans, zh-Hant)
│       │   ├── styles/                  # Design tokens (tokens.css) & layered stylesheets
│       │   ├── assets/                  # Bundled provider/harness SVGs & provenance manifest
│       │   └── dev/                     # Development-only ?dev=kit component workbench
│       └── test/                        # Isolated happy-dom UI & logic tests
├── src-tauri/                           # Tauri v2 Rust desktop host (built with Cargo)
│   ├── src/
│   │   ├── lib.rs                       # Tauri builder, plugins, state & command registration
│   │   ├── setup.rs                     # Boot sequence & early initialization hooks
│   │   ├── engine_boot.rs               # Engine sidecar launch, watchdog & window reveal gate
│   │   ├── protocol.rs                  # Envelope, version & forbidden-type IPC validation
│   │   ├── native_key_prompt.rs         # Win32 masked credential dialog & zeroized key pipe
│   │   ├── attachment_picker.rs         # Handle-bound, single-use native image picker
│   │   ├── preview*.rs                  # Isolated WebView2 browser panes, screencast & cutouts
│   │   ├── window_events.rs             # Window lifecycle, tray hide & close behavior
│   │   ├── tray.rs                      # System tray icon & menu
│   │   ├── updater.rs                   # Signed in-app update verification & installation
│   │   ├── commands/                    # Tauri invoke commands grouped by area
│   │   ├── platform/                    # OS-specific helpers
│   │   └── secrets/                     # OS keychain integration
│   ├── capabilities/                    # Strict main-window-only Tauri permissions
│   └── tauri.conf.json                  # App identity, CSP, devUrl & NSIS bundle config
├── scripts/                             # Build, verification, perf & release scripts
├── tests/                               # Repo-level architecture & token guardrail tests
├── AGENTS.md                            # Non-negotiable engineering rules for AI & humans
├── ARCHITECTURE.md                      # This file
├── CHANGELOG.md                         # User-facing release notes (rendered in-app & GitHub)
├── CLAUDE.md                            # Pointer to AGENTS.md for Claude Code
├── CONTRIBUTING.md                      # Setup, verification & PR workflow
├── DESIGN.md                            # Entry point to docs/DESIGN_SYSTEM.md
├── PRODUCT.md                           # Product scope, principles & platform constraints
├── README.md                            # Project overview, benchmarks & quick start
├── SECURITY.md                          # Vulnerability reporting & security boundaries
├── THIRD_PARTY_NOTICES.md               # Third-party license attributions
└── TRADEMARKS.md                        # Usagii trademark & vendor brand policy
```

---

## Top-Level Folders

- `docs/`: User guides (`GETTING_STARTED.md`, `HARNESSES_AND_PROVIDERS.md`, `WORKSPACE_AND_WORKFLOWS.md`), design system (`DESIGN_SYSTEM.md`), living contracts (`PRIMITIVES.md`, `COMPONENT_LIBRARY.md`), release process (`RELEASING.md`), feature specs (`docs/specs/`), and technical spike verdicts (`docs/spikes/`).
- `packages/`: Bun TypeScript workspaces matching the glob `packages/*` (`packages/shared/`, `packages/engine/`, `packages/ui/`).
- `scripts/`: Verification gates (`check-ui-tokens.ts`, `check-motion-boundaries.ts`, `check-file-sizes.ts`, `check-boundaries.ts`, `verify-changed.ts`), isolated dev runner (`tauri-dev-isolated.ts`), sidecar packaging (`build-engine.ts`), benchmarks (`perf-check.ts`), and version bumping (`version.ts`).
- `src-tauri/`: Tauri v2 Rust desktop host crate. Not a Bun workspace; built and tested with Cargo.
- `tests/`: Repository-level guardrail tests, including `tests/architecture.test.ts` (enforces this map) and `tests/check-ui-tokens.test.ts`.

---

## Workspace Packages

### `packages/shared/` (`@usagii/shared`)

Versioned IPC protocol, Zod schemas, and pure helpers shared by `@usagii/engine` and `@usagii/ui` (ES2022/ES2023 target for WebView2 compatibility):

- **Protocol & validation:** `src/protocol.ts` (`PROTOCOL_VERSION`, `decodeMessage`, `encodeMessage`), `src/errors.ts` (`ProtocolError`), `src/worktree-path.ts` (`hasWorktreeRelativeShape`), and cross-language compatibility fixtures in `fixtures/protocol-v1.json` and `fixtures/request-payloads-v1.jsonl`.
- **Auth & domain schemas:** Disjoint `OfficialBinaryRoute` vs. `DirectApiKeyRoute`, `MOD_API_VERSION = 1`, provider multi-harness bindings (`providerBindingsOf`), `src/generative-ui.ts` (6-macro GenUI schemas, RFC 6902 patches, `ui://` MCP UI resources), and `src/usage.ts` (usage meter layout).
- **Theme & contrast:** `src/theme-tokens.ts` (`--ura-*` semantic token maps with locked safety tokens) and `src/contrast.ts` (pure WCAG 2.1 AA contrast evaluator).

### `packages/engine/` (`@usagii/engine`)

Per-user local Bun engine compiled into the Tauri sidecar (ES2026 / Bun target):

- **Durable chat & handoffs:** `src/turns/durable-chat.ts` orchestrates turns and streaming; `src/context/` compiles zero-LLM-cost `Summary` snapshots (capped ~16 KB), delta file reads, passing-log collapse, and background compaction; `src/cache/` applies 20 provider prompt-cache policies.
- **Persistence & search:** `src/db/` runs a serialized SQLite WAL worker with schema migrations (`src/db/migrations/`), event journaling, and per-domain stores; `src/search/` provides pretokenized multilingual (`en`, `ja`, `zh-Hans`, `zh-Hant`) FTS5 search; `src/blobs/` stores content-addressed images and large tool outputs (>16 KiB) on disk.
- **Harnesses, providers & WSL2:** `src/acp/` and `src/adapters/` run 43 built-in coding CLIs plus custom ACP binaries and direct API/local endpoints; `src/providers/` manages multi-harness bindings and model probing; `src/wsl/` discovers and executes Linux CLIs inside WSL2 distros.
- **Automations, hooks & subagents:** `src/automations/` evaluates schedule, Git, session, and tool triggers with inline user approval; `src/ahp/` runs universal hooks across every CLI; `src/orchestrator/` runs concurrent subagents with file-claim locks.
- **Workspace tools:** `src/git/`, `src/checkpoints/` (`/rewind`), `src/pty/`, `src/import/` (8 coding tools), `src/profiles/` (isolated workspaces), `src/genui/` (single-model Generative UI), `src/mcp/`, `src/skills/`, and `src/theme/` (VS Code JSONC theme import).

### `packages/ui/` (`@usagii/ui`)

Solid 2.0 desktop shell served by Vite on port `1420` (ES2022/ES2023 target):

- **Strict 3-layer UI architecture:**
  1. `src/primitives/` — Domain-free layout hosts (`WorkspaceShell`, `RightSplitHost`, `BottomDrawerHost`, `PaneTabBar`, `ActivityRail`, `SecondaryDrawerHost`, `ModalHost`, `GlassPopover`, `InlineBlockHost`, `SmartScrollArea`, `ReorderList`) and `primitives/motion/` (the sole home of `motion` imports). Zero imports from `features/*` or domain schemas.
  2. `src/registries/` — Reactive slot registries (`rightPaneRegistry`, `bottomPaneRegistry`, `modalRegistry`, `settingsRegistry`, `slashCommandRegistry`, `mentionRegistry`, `inlineBlockRegistry`, `usageMeterRegistry`, `appHotkeys`).
  3. `src/features/` — Domain modules mounted strictly inside registry slots; features may import other features only through their `index.ts` (`bun run check:boundaries`).
- **Pages & localization:** `src/pages/` hosts workspace views and the grouped Settings hub (`App`, `Workspace`, `AI`, `Extensions`, `System`); `src/i18n/` provides 4 locales (`en`, `ja`, `zh-Hans`, `zh-Hant`).
- **Icon provenance:** `src/assets/provider-icons/manifest.ts` drives both `provider-icon-catalog.ts` and `harness-icon-catalog.ts`, with `PROVENANCE.md` generated by `bun scripts/gen-icon-provenance.ts`.

---

## Desktop Host (`src-tauri/`)

- **Boot & lifecycle:** `src/lib.rs`, `src/setup.rs`, `src/engine_boot.rs` (sidecar launch, watchdog, window reveal gate), `src/window_events.rs`, `src/tray.rs`, and `src/updater.rs`.
- **IPC & commands:** `src/protocol.rs` (envelope validation) and `src/commands/` (`engine`, `secrets`, `window`, `system`, `preview`, `tabs`, `tab_nav`, `tab_tools`).
- **Native WebView2 browser panes:** `src/preview*.rs` and `src/webview2_bridge.rs` coordinate isolated browser panes with `<ModalHost />` (off-screen parking + live screencast) and `<GlassPopover />` (`SetWindowRgn` cutouts).
- **Credential & file safety:** `src/native_key_prompt.rs` (Win32 masked prompt + zeroized binary private-key pipe), `src/secrets/` (Windows Credential Manager), and `src/attachment_picker.rs` (handle-bound, single-use image reader; no general `fs:` capability).
- **Config:** `tauri.conf.json` (CSP, `devUrl`, `frontendDist`, NSIS installer) and `capabilities/default.json` (permissions scoped to the `main` window only).

---

## Root Config

- `package.json`: Bun workspaces (`packages/*`) and verification, dev, test, and release scripts.
- `tsconfig.base.json` + `tsconfig.json`: Strict TypeScript project references for incremental `tsc -b`.
- `biome.json` + `oxlint.config.ts`: Formatting, lint rules, and type-aware linting (`@shadcn/lint`, `eslint-plugin-solid`).
- `knip.jsonc` + `.knip-suppressions.json`: Dead-code detection (`bun run check:dead-code`).
- `bunfig.toml` + `bunfig.integration.toml`: Default test suite config (70% coverage threshold) and serial isolated integration test config.
