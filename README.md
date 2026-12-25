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
</div>

---

> **Status:** Pre-1.0 active development (Windows 10/11 + WSL2).

## Why Usagii?

[T3 Code](https://github.com/pingdotgg/t3code) and [Orca](https://github.com/stablyai/orca) are great open-source Electron workspaces. **Usagii** is a native **Tauri 2 + SolidJS 2 + Bun** desktop app built around cache-aware mid-thread switching, universal cross-harness hooks, and isolated workspace profiles.

| Capability | T3 Code | Orca | **Usagii** |
| :--- | :---: | :---: | :--- |
| **Desktop Runtime** | Electron + Web | Electron | **Tauri 2 + SolidJS + Bun** |
| **Mid-Thread Switching** | Budgeted transcript handoff | Separate worktree / bot | **Lean Switch (80–93% smaller) & Full Replay** |
| **Prompt-Cache Governance** | Delegated to CLI | Delegated to CLI | **18 provider TTL policies + 16 KiB blob offload** |
| **Universal Hooks** | Per-harness native | Per-harness native | **Enforced across every harness** |
| **Workspace Profiles** | No | No | **Isolated logins, keys, cookies & usage** |
| **Chat Import** | Claude Code & Codex | No | **8 coding harnesses** |
| **Local & Custom Models** | Frontier-focused | Primarily CLI agents | **Ollama, LM Studio & custom endpoints** |

### Key Highlights

- **Mid-Thread Switching Without Token Bloat:** Switch between Claude Code, Codex, Gemini, OpenCode, or local models mid-conversation. **Lean Switch** compacts the handoff by 80–93% with a cache-stable prefix while keeping tool outcomes and pinned plans — or use **Full Replay** when you want everything.
- **Universal Hooks Across Every Harness:** Import hooks and agents from `.usagii`, `.claude`, `.cursor`, `.gemini`, and `.opencode`, and enforce `onBeforeToolCall`, `onFileMutated`, and `onTurnCompleted` consistently across **every** CLI — even ones without native hook support.
- **Isolated Workspace Profiles:** Keep work, client, and personal setups strictly separated. CLI logins, API keys, MCP secrets, browser cookies, and usage ledgers stay profile-only, while projects and settings can be per-profile or global.
- **Day-One Migration:** Import past chats from **8 coding harnesses** automatically filed under their projects, and edit `AGENTS.md`, skills, commands, and subagents with built-in Markdown editors.
- **Safe Auth & Warm Caches:** Consumer plans stay strictly inside your official vendor CLI binaries (zero cookie/OAuth scraping); direct API keys live in **Windows Credential Manager**. Per-provider cache governance keeps prompt caches warm across long sessions.
- **Built for Windows + WSL2:** Steer or queue follow-ups mid-stream, `/rewind` file checkpoints, one-click clipboard error attachment, **"Where you left off"** recaps, live browser preview with agent takeover, Git diffs/worktrees, and multi-shell terminals (`pwsh`, `cmd`, `gitbash`, `wsl`).

---

## Ecosystem Coverage

| Capability | Coverage | Details |
| :--- | :---: | :--- |
| **Built-in CLI Harness Manifests** | **32** | **30** certified official routes + unlimited custom ACP binaries (`custom:<id>`) |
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
