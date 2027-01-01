# Getting Started with Usagii

This guide walks through setting up a local development environment, running Usagii on Windows (including isolated worktree instances), building the engine sidecar and desktop installer, and running the verification suite.

---

## Prerequisites

Usagii targets **Windows 10 and Windows 11 (x64)** with optional **WSL2** integration for Linux-installed harnesses.

1. **Bun (`1.5+`)** — Package manager, test runner, and runtime for `@usagii/engine`.
   - Install from [bun.sh](https://bun.sh/).
2. **Rust (`1.94+`) & MSVC Build Tools** — Required to compile the Tauri v2 desktop host (`src-tauri/`).
   - Install Rust via [rustup.rs](https://rustup.rs/).
   - Install the Visual Studio C++ Build Tools (Desktop development with C++ workload).
3. **Microsoft Edge WebView2 Runtime** — Pre-installed on Windows 11; on Windows 10, install the Evergreen Bootstrapper if not already present.
4. **Git** — Used for worktree management, diff inspection, and commit history views.
5. **WSL2 (Optional)** — If you run harnesses (e.g., Claude Code, Gemini CLI, OpenCode, Codex) inside a Linux distribution, Usagii can discover and launch them across the Windows/WSL2 boundary.

---

## Installation

```powershell
git clone https://github.com/Small-Usagi/usagii.git
cd usagii
bun install
```

---

## Running in Development Mode

### Full Desktop App (Tauri + Vite + Engine)

```powershell
bun run tauri dev
```

This starts:
- The SolidJS frontend via Vite on `http://localhost:1420` (`packages/ui`)
- The Tauri v2 Rust host (`src-tauri`), which launches and supervises the local Bun engine over a Windows named pipe


### Isolated Worktree / Side-by-Side Dev (`tauri:dev:isolated`)

Use `tauri:dev:isolated` when testing a branch or worktree alongside an already-running Usagii session so the two instances never share a port, pipe, or SQLite database:

| | `bun run tauri dev` | `bun run tauri:dev:isolated` |
| :--- | :--- | :--- |
| **Use when** | Running a single primary dev session | Testing a branch/worktree alongside an already-running Usagii session |
| **Vite dev port** | Fixed `1420` | Auto-picks a free port starting at `1421` (or `--port <n>`) |
| **Single-instance & WebView2** | Default `app.usagii.desktop` | Scoped `app.usagii.desktop.dev.<name>` (separate `localStorage` & preview profile) |
| **Engine pipe & mutex** | Shared per-user `\\.\pipe\usagii-<SID>` | Scoped `\\.\pipe\usagii-<SID>-dev-<name>` (never attaches to or stops your main engine) |
| **Session SQLite DB** | `%LOCALAPPDATA%\Usagii\profiles\default\profile.db` | `%LOCALAPPDATA%\Usagii\dev-instances\<name>\profile.db` (or `--profile-db <path>`) |
| **Automations** | Run | Paused until you resume them (`USAGII_DISABLE_AUTOMATIONS=1`; set it to `0` to let them run) |
| **Window title** | `Usagii` | `Usagii [dev:<name>]` |

```powershell
# Example: test a branch in a separate worktree without touching your active session
git worktree add ..\usagii-dev <your-branch>
cd ..\usagii-dev
bun install
bun run tauri:dev:isolated               # defaults --name to the folder name
bun run tauri:dev:isolated -- --name ui  # optional: --name, --port, --profile-db
```

> **Note:** Dev-instance overrides (`USAGII_DEV_INSTANCE`, `USAGII_PROFILE_DB`) are honored in debug builds only and ignored in release builds. Windows Credential Manager provider keys remain per-Windows-user.

### UI Token & Primitive Governance Dashboard

To inspect `--ura-*` theme tokens and live UI token/motion boundary checks without launching the full Tauri shell:

```powershell
bun run dev
```

This starts `scripts/dev-server.ts` on `http://localhost:3000` (override with `PORT`).

---

## Common Scripts

| Command | Description |
| :--- | :--- |
| `bun run tauri dev` | Launch the Tauri desktop app in dev mode (Vite UI on `:1420` + Rust host + Bun engine, using your default profile) |
| `bun run tauri:dev:isolated` | Launch an isolated dev instance for a worktree or side-by-side testing |
| `bun run dev` | Run the local UI Token & Primitive Governance dashboard (`http://localhost:3000`) |
| `bun run build` | Check UI tokens & motion boundaries, typecheck, and build `@usagii/ui` |
| `bun run build:engine` | Compile `@usagii/engine` into the Tauri sidecar binary |
| `bun run tauri build` | Build the Windows NSIS installer |
| `bun run test` | Run default unit, protocol, contrast, and architecture tests |
| `bun run test:changed` | Run only tests affected by uncommitted changes |
| `bun run test:integration` | Run real-process integration tests (`git.exe`, `wsl.exe`, ConPTY, compiled exes) |
| `bun run verify` | Final gate: UI token, motion, file-size, feature-boundary and dead-code checks, oxlint, Biome, `tsc -b`, and `test:all` |
| `bun run scripts/perf-check.ts` | Run 6 static source-invariant checks and 2 binary IPC / streaming micro-benchmarks |

---

## Building

### Typecheck & Build UI Bundle

```powershell
bun run build
```

This runs `bun run check:ui-tokens`, `bun run check:motion-boundaries`, compiles TypeScript project references (`tsc -b`), builds `packages/ui/dist`, and runs `bun run check:css-build`.

### Build the Standalone Engine Sidecar

```powershell
bun run build:engine
```

Compiles `packages/engine` into the Tauri external binary (`src-tauri/binaries/usagii-engine-<triple>.exe`, referenced as `"binaries/usagii-engine"` in `tauri.conf.json`).

### Build the Windows Installer (NSIS)

```powershell
bun run tauri build
```

`tauri.conf.json` automatically invokes `bun run build:engine` and `bun run --filter @usagii/ui build` before packaging the NSIS installer.

---

## Verification & Testing

Before submitting changes, run the full check pipeline:

```powershell
bun run verify
```

Individual checks:

| Command | What It Checks |
| :--- | :--- |
| `bun run check:ui-tokens` | Enforces zero raw hex/px literals, raw controls and restricted imports in UI features, and primitive import boundaries |
| `bun run check:motion-boundaries` | Enforces the motion import boundaries (run separately from `check:ui-tokens`; `verify` and `build` run both) |
| `bun run lint:oxlint` | Type-aware Oxlint (1.99+, `tsrs` 7.1 backend) + `@shadcn/lint` rules on `packages/ui/src/features/**` |
| `bun run lint` | Biome formatting and linting (`biome ci .`) |
| `bun run typecheck` | Strict `tsc -b` (TypeScript 7.1.2) across `shared`, `engine`, `ui`, `tests`, and `scripts` |
| `bun run typecheck:low-mem` | The same check with `--checkers 2`: about 20% less peak memory, slower on a cold build. For 16 GB machines, e.g. next to a Tauri/Rust build |
| `bun run test` | Default suite (WCAG AA contrast, protocol parity, `tests/architecture.test.ts`, ...), ~100 s: `test:core` (shared globals) then `test:ui` (`*.test.ts` files share globals, `*.test.tsx` files are isolated). Skips `*.integration.test.ts` |
| `bun run test:integration` | Real-process suite, run serially in isolated globals: real `git`/`wsl.exe`/ConPTY, compiled exes, the subagent permission and worktree merge-back checks, and `fake-adapter` |
| `bun run test:all` | Default + integration suites; every suite runs even if an earlier one fails, and the exit code is non-zero if any failed |
| `bun run verify` | Final gate: UI token, motion, file-size, feature-boundary and dead-code checks, oxlint, Biome, `tsc -b`, and `test:all` |
| `cargo test --manifest-path src-tauri/Cargo.toml` | Rust host unit and protocol parity tests |

### Type-Aware Lint Backend

`bun run lint:oxlint` gets its type information from [`tsrs`](https://github.com/oxc-project/tsrs), a Rust port of the TypeScript 7.1 compiler. `oxlint-tsgolint` is no longer used; do not add it back. `tsc -b` remains the canonical typecheck (`typeCheck: false` in `oxlint.config.ts`).

`OXC_LOG=debug` does not name the `tsrs` backend. To confirm it, look for a `tsrs --lint headless` process while the lint runs. A `Starting tsgolint` log line means the old backend is still installed: delete `node_modules` and run `bun install`.

### ECMAScript Targets

| Projects | `target` / `lib` | Why |
| :--- | :--- | :--- |
| `packages/engine`, `tests`, `scripts` | ES2026 / ES2026 | Run on Bun 1.5+, which implements the ES2026 APIs |
| `packages/shared`, `packages/ui` | ES2022 / ES2023 (`ui` adds DOM) | Run in WebView2. The full ES2026 API set needs Chromium 147, and the app enforces no minimum WebView2 version |

Vite's `build.target` (`chrome120`) lowers syntax only; it does not polyfill APIs. The `lib` setting is also not a complete guard: `Error.isError`, `Uint8Array.fromBase64` and `Array.fromAsync` typecheck in `shared` and `ui` despite `lib: ES2023`, so check browser support before using a newer API there.

---

## First-Run Configuration

Once Usagii opens:

1. **Open Settings → Harnesses** to probe which harnesses are installed on your machine (Windows or WSL2). **Install** or **Set up** adds a harness, and **Sign in** opens the vendor's own sign-in in the built-in terminal.
2. **Open Settings → Providers** to enable built-in providers, add custom OpenAI/Anthropic-compatible or local (Ollama / LM Studio) endpoints, store API keys (kept in Windows Credential Manager), and bind providers to installed harnesses.
3. **Import Existing Chats (Optional):** Bring in past sessions from Claude Code, Codex, OpenCode, Google Antigravity, GitHub Copilot CLI, DeepSeek Harness, CodeBuddy Code, or Pi — complete and automatically organized under their projects.
4. **Add a Project or Worktree** with the folder-plus New project button under the left sidebar's New session button, and start your first durable thread.
5. **Updates & About:** Check **Settings → Updates & Backup** for signed in-app updates and calendar-strip backups, or **Settings → About** for your version and quick issue reporting.

---

## Troubleshooting

- **`tests/architecture.test.ts` fails after adding a folder:** Update [`ARCHITECTURE.md`](../ARCHITECTURE.md) to document any new top-level directory or workspace package.
- **WebView2 blank window or missing runtime:** Ensure Microsoft Edge WebView2 Runtime is installed and up to date.
- **Harness shows as `unavailable`:** Open **Settings → Harnesses** and choose **Check again** to verify the CLI binary is on your `PATH` (or inside your configured WSL2 distro) and meets the manifest's minimum version.
- **Native credential prompt doesn't appear in web-only dev mode:** The Win32 credential prompt (`CredUIPromptForWindowsCredentialsW`) and Windows Credential Manager (`keyring`) are provided by the Tauri Rust host; run `bun run tauri dev` rather than Vite standalone.
