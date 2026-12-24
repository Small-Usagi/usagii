<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/usagii-logo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/usagii-logo-light.svg" />
    <img src="docs/assets/usagii-logo-light.svg" width="320" alt="Usagii" />
  </picture>

  <p><strong>One fast, durable desktop workspace for all your coding agents — built natively for Windows + WSL2.</strong></p>

  <p>
    <a href="docs/GETTING_STARTED.md">Getting Started</a> ·
    <a href="docs/HARNESSES_AND_PROVIDERS.md">Harnesses &amp; Providers</a> ·
    <a href="docs/WORKSPACE_AND_WORKFLOWS.md">Workspace &amp; Workflows</a> ·
    <a href="ARCHITECTURE.md">Architecture</a>
  </p>

  <br />

  <img src="docs/assets/usagii-interface.png" alt="Usagii desktop workspace showing the Sessions sidebar, chat composer, and right split pane" width="100%" />
</div>

---

> **Status:** Pre-1.0 active development (Windows 10/11 + WSL2).

## Why Usagii? (How It Compares to T3 Code & Orca)

[T3 Code](https://github.com/pingdotgg/t3code) and [Orca](https://github.com/stablyai/orca) are great Electron-based agent workspaces, especially if you want mobile or remote phone supervision. **Usagii takes a different approach:** a native, local-first desktop app built on **Tauri 2 + SolidJS 2 + Bun** for developers who want to switch agents mid-thread, keep one universal hook & agent setup across every CLI, and isolate work vs. personal profiles without Electron overhead.

| Capability | T3 Code | Orca | **Usagii** |
| :--- | :---: | :---: | :---: |
| **Desktop Runtime** | Electron + Web | Electron | **Tauri 2 + SolidJS 2 + Bun (native, no Electron tax)** |
| **Switch Harnesses Mid-Thread** | New thread per agent | Separate worktree / bot | **Yes — Lean Switch (80–93% smaller) or Full Replay** |
| **Universal Lifecycle Hooks (Every Harness)** | Per-harness native only | Per-harness native only | **Yes — import & enforce across every harness** |
| **Isolated Workspace Profiles** | No | No | **Yes — isolated CLI logins, API keys, cookies & usage** |
| **Import Existing Chats** | No | No | **Yes — 8 coding harnesses under their projects** |
| **Prompt-Cache Governance** | Delegated to CLI | Delegated to CLI | **Built-in — 18 provider TTL policies + 16 KiB blob offload** |
| **Windows + WSL2 Native Integration** | Cross-platform + WSL | Cross-platform | **Windows-first + WSL2 CLI discovery & Win32 Credential Manager** |
| **Mobile / Remote Companion** | Yes (Web + Mobile) | Yes (Web + Mobile) | Local-first desktop |

### What Stands Out

1. **Switch coding agents mid-thread without starting over.**
   Start a refactor in Claude Code, hit a rate limit or want Codex to review the diff, and switch harnesses in the **same thread**. Usagii compiles a budget-capped **Lean Switch** handoff from its local SQLite journal (80–93% smaller than raw replay) while keeping prompt-cache prefixes stable — or **Full Replay** whenever you need the full record.

2. **One hook system that works across every harness.**
   Bring in your existing hooks and repo agent definitions (`.usagii/agents`, `.claude/agents`, `.cursor/agents`, `.gemini/agents`, `.opencode/agent`) and enforce lifecycle hooks (`onBeforeToolCall`, `onFileMutated`, `onTurnCompleted` with `block`, `auto-fix`, or `command`) consistently across **every** harness you run — even CLIs that don't support hooks natively.

3. **Isolated Workspace Profiles for work, clients, and personal projects.**
   Switch cleanly between profiles with hard credential isolation: CLI logins, API keys, MCP secrets, browser preview cookies, and usage ledgers are strictly profile-only and can never leak across profiles, while projects, threads, and preferences can stay per-profile or shared globally.

4. **Bring your existing chats and configs on day one.**
   Import past sessions directly from **8 coding harnesses** (Claude Code, Codex, OpenCode, Google Antigravity, GitHub Copilot CLI, DeepSeek Harness, CodeBuddy Code, and Pi) automatically filed under their matching projects, and edit `AGENTS.md`, skills, slash commands, and subagent instructions with built-in Markdown editors.

5. **Your subscriptions stay safe & your prompt caches stay warm.**
   Consumer plans stay **100% inside the official vendor CLI binary** you installed — never scraping cookies or OAuth tokens — while direct API keys live exclusively in **Windows Credential Manager**. Built-in per-provider cache governance (**18 policies**) defers mid-window pruning and offloads `>16 KiB` tool outputs to disk blobs so long sessions don't silently re-pay full context.

6. **Built for all-day shipping on Windows + WSL2.**
   Steer or queue follow-ups mid-stream inside the composer, `/rewind` worktree files to any prior turn's checkpoint, attach copied stack traces + referenced code with one click, resume after a break with **"Where you left off"** recaps, and work beside live dev-server previews (with agent takeover & device emulation), Git diffs, worktrees, and multi-shell terminals (`pwsh`, `cmd`, `gitbash`, `wsl`, `zsh`, `bash`, `fish`).

---

## Ecosystem Coverage

| Capability | Coverage | Details |
| :--- | :---: | :--- |
| **Built-in CLI Harness Manifests** | **29** | **12** certified official routes + unlimited custom ACP binaries (`custom:<id>`) |
| **Native Chat History Importers** | **8** | Claude Code, Codex, OpenCode, Antigravity, Copilot CLI, DeepSeek, CodeBuddy, Pi |
| **Prompt-Cache Policies** | **18** | Per-provider TTL & pruning governance across cloud and local endpoints |

---

## Benchmarks

All numbers below are real, reproducible measurements taken directly from Usagii's engine (`packages/engine/src/acp/handoff.ts`, `packages/engine/src/m10/benchmark.ts`, and `scripts/perf-check.ts`).

### Lean Switch Handoff Size & Compile Speed

Switching harnesses on a 200-turn session shrinks a **228.5 KB** raw journal down to **15.6 KB** (**93.2% smaller**) in **5.9 ms**:

<p align="center">
  <img src="docs/assets/bench-lean-switch.svg" alt="Lean Switch vs. Raw Session Journal benchmark chart" width="100%" />
</p>

### Local Search, Binary IPC & Multi-Agent Streaming

Sub-millisecond multilingual SQLite FTS5 search across 25,000 docs, **78× faster** binary preview transfers vs. JSON byte arrays, and **3.95M tokens/sec** coalesced multi-agent streaming:

<p align="center">
  <img src="docs/assets/bench-engine-throughput.svg" alt="Local Engine Performance Benchmarks chart" width="100%" />
</p>

Reproduce locally with `bun run scripts/perf-check.ts`.

---

## Quick Start

Requires **Windows 10/11 (x64)** with WebView2, **Bun 1.5+**, and **Rust 1.90+** (MSVC Build Tools). Optional **WSL2** for Linux-installed CLIs.

```powershell
git clone https://github.com/Small-Usagi/usagii.git
cd usagii
bun install
bun run tauri dev
```

For full prerequisites, isolated worktree development (`tauri:dev:isolated`), building the engine sidecar / NSIS installer, verification scripts, and troubleshooting, see [**Getting Started**](docs/GETTING_STARTED.md).

---

## Documentation

- [**Getting Started**](docs/GETTING_STARTED.md) — Prerequisites, dev mode, isolated worktree instances, build & verify commands, and troubleshooting
- [**Harnesses, Providers & Auth Boundary**](docs/HARNESSES_AND_PROVIDERS.md) — Official CLIs, custom ACP binaries, multi-harness bindings, subscription rules, and prompt-cache governance
- [**Workspace & Workflows**](docs/WORKSPACE_AND_WORKFLOWS.md) — 3-pane layout, Profiles, universal hooks, Lean Switch, chat imports, mid-stream queue/steer, `/rewind`, browser preview & takeover, and subagents
- [**Repository Architecture**](ARCHITECTURE.md) — Packages (`@usagii/shared`, `@usagii/engine`, `@usagii/ui`), Rust host (`src-tauri/`), and protocol parity
- [**Design System**](docs/DESIGN_SYSTEM.md) — Palette, shape grammar, motion curves, and WCAG 2.1 AA contrast guardrails
- [**Core Elements & Primitives Catalog**](docs/PRIMITIVES.md) — Authoritative contracts for UI primitives, registries, schemas, and engine services
- [**Documentation Index**](docs/README.md) — Full index of specs, spikes, and guides

---

## Contributing, Security & License

- **Contributing:** [`CONTRIBUTING.md`](CONTRIBUTING.md) · **Releasing:** [`docs/RELEASING.md`](docs/RELEASING.md)
- **Security:** Report vulnerabilities privately via [`SECURITY.md`](SECURITY.md)
- **Trademarks:** **Usagii** and the rabbit-and-moon emblem are trademarks of the Usagii project; vendor names/logos belong to their respective owners ([`TRADEMARKS.md`](TRADEMARKS.md))
- **License:** MIT — [`LICENSE`](LICENSE) & [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)
