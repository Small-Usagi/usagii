# Architecture

Usagii is a desktop app made of three local processes: a Rust host (Tauri v2), a TypeScript engine (Bun) and a Solid 2.0 interface in WebView2.

> Update this file when a top-level folder or workspace package is added, renamed or removed. [`tests/architecture.test.ts`](tests/architecture.test.ts) checks this in CI.

## How it runs

```text
┌──────────────────────────────────────────────────────────────┐
│ Interface: packages/ui (Solid 2.0, Vite on port 1420)        │
│ Chat, panes, settings                                        │
└───────────────┬──────────────────────────────────────────────┘
                │ Tauri IPC (the host checks the envelope)
┌───────────────▼──────────────────────────────────────────────┐
│ Desktop host: src-tauri (Rust, Tauri v2)                     │
│ Windows, tray, browser panes, key dialog, engine watchdog    │
└───────┬───────────────────────────────────┬──────────────────┘
        │ NDJSON over a named pipe          │ One-shot binary pipe
        │ (the engine checks every payload) │ (API keys only)
┌───────▼───────────────────────────────────▼──────────────────┐
│ Engine: packages/engine (Bun, compiled to an .exe)           │
│ Chats, handoffs, agents, automations, Git, terminals, SQLite │
└───────┬───────────────────────────────────┬──────────────────┘
        │ ACP or its own protocol           │ HTTPS or localhost
   Harnesses (Windows or WSL2)         Model providers
```

- **Contracts live in one place.** `packages/shared/` holds the IPC protocol, Zod schemas and sign-in routes that the engine and interface share.
- **The engine enforces the rules.** The host checks only the message envelope (`src-tauri/src/protocol.rs`). The engine runs every payload through `decodeMessage` before a handler sees it.
- **Two sign-in routes never mix.** Plans stay inside the vendor's CLI (`OfficialBinaryRoute`). API keys go from a password field in Settings through a dedicated Tauri command (`provider_key_store`) to the desktop host, which saves them in Windows Credential Manager and hands them to the engine over a one-shot pipe (`DirectApiKeyRoute`). They are never in the engine's IPC messages, SQLite or logs. See [`SECURITY.md`](SECURITY.md).

## Where things are

| Folder | What it holds |
| :--- | :--- |
| `packages/` | The three Bun workspaces below |
| `src-tauri/` | The Rust desktop host. Built with Cargo, not a Bun workspace |
| `docs/` | Guides, design system, specs and spike results ([index](docs/README.md)) |
| `scripts/` | Checks, builds, benchmarks and version bumps |
| `tests/` | Tests for the whole repository, such as the one that checks this file |

```text
packages/
├── shared/src/          protocol, schemas, provider and harness manifests, theme tokens
├── engine/src/
│   ├── turns/           runs chats: turns, streaming, queue and steer
│   ├── context/         Summary and Full history handoffs, compaction
│   ├── acp/ adapters/   talk to the harnesses and direct APIs
│   ├── bridges/         ACP for harnesses that don't speak it themselves
│   ├── providers/       provider settings and model lists
│   ├── orchestrator/    subagents and file claims
│   ├── automations/     triggers, schedules and approvals
│   ├── tools/ script/   tools Usagii gives to agents, and scripts that call them
│   ├── preview/ browser/   browser control (most of it is in preview/)
│   ├── computer-use/    control of other apps
│   ├── devserver/       finds, starts and stops dev servers
│   ├── git/ checkpoints/   diffs, worktrees and rewind
│   ├── db/ search/ blobs/  SQLite, full-text search and large output on disk
│   ├── ipc/             named-pipe server and private key pipe
│   └── app/             connects the services and handles requests
└── ui/src/
    ├── primitives/      layout hosts and controls, with no product knowledge
    ├── registries/      slots where features add panes, dialogs and settings
    ├── features/        chat, composer, diff, terminal, browser and more
    ├── components/ pages/  app shell, workspace views and settings
    ├── lib/             engine client, sessions and helpers
    └── i18n/ styles/    four languages, design tokens and stylesheets
src-tauri/src/
├── engine_boot.rs supervisor.rs   start the engine and watch over it
├── protocol.rs pipe.rs            message checks and the engine pipe
├── preview*.rs webview2_bridge.rs browser panes
├── detached_pane.rs               separate windows
├── computer/                      screen, mouse and keyboard for computer use
├── native_key_prompt.rs secrets/  key dialog and Credential Manager
└── commands/                      what the interface may call
```

Smaller engine folders are named after the one thing they do, such as `wsl/`, `pty/`, `mcp/` and `import/`.

## Packages

### `packages/shared/` (`@usagii/shared`)

- Runs in both Bun and WebView2, so it stays on ES2022/ES2023.
- `src/protocol.ts` has `PROTOCOL_VERSION`, `decodeMessage` and `encodeMessage`. The examples in `fixtures/` keep the TypeScript and Rust sides in agreement.
- `src/acp-manifest.ts` lists the 47 built-in harnesses. `src/providers.ts` lists the providers and their 20 prompt-cache policies.

### `packages/engine/` (`@usagii/engine`)

- One engine runs per user. It may use ES2026 and Bun APIs.
- SQLite is written by one worker. The event journal is the record of a chat, and handoffs are built from it.
- A Summary stays under 2,000 tokens (`SNAPSHOT_TOKEN_LIMIT` in `src/context/snapshot-builder.ts`) and is made without calling a model. Pins are never cut, so a chat with more pinned than that goes over the limit. A harness that returns in time gets only the changes, without the pins. In time means while the provider probably still has its session cached, and never less than 10 minutes (`src/context/harness-pool.ts`).
- Tool output over 16 KiB is stored on disk by `src/blobs/` and referenced from the journal. If saving it fails, the journal keeps the whole output.
- Tests that start real processes are named `*.integration.test.ts` and run one at a time.

### `packages/ui/` (`@usagii/ui`)

Imports go one way:

1. `src/primitives/` imports nothing from features or product schemas. Only `primitives/motion/` may import `motion`.
2. `src/registries/` defines the slots.
3. `src/features/` fills them. A feature imports another only through its `index.ts` (`bun run check:boundaries`).

Contracts for each primitive, registry and service are in [`docs/PRIMITIVES.md`](docs/PRIMITIVES.md). The icon list is `src/assets/provider-icons/manifest.ts`, and `bun scripts/gen-icon-provenance.ts` writes `PROVENANCE.md` from it.

## Desktop host

- **Browser panes** are native WebView2 views that sit on top of the interface. When a dialog opens, they move off-screen and a live picture takes their place. Popovers cut a hole in them instead.
- **Files:** the interface can't read files by itself. `attachment_picker.rs` reads only an image the user just picked, once.
- **Permissions** are in `capabilities/`. App settings, the content security policy and the installer are in `tauri.conf.json`.

## Root config

| File | Purpose |
| :--- | :--- |
| `package.json` | Workspaces and every script |
| `tsconfig.json`, `tsconfig.base.json` | Strict TypeScript project references |
| `biome.json`, `oxlint.config.ts` | Formatting and lint rules |
| `knip.jsonc`, `.knip-suppressions.json` | Dead-code check |
| `bunfig.toml`, `bunfig.integration.toml` | Default and integration test suites |
