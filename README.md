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

Most AI coding tools force a bad trade-off: get locked into one vendor's CLI/IDE, lose your thread the moment you hit a rate limit, or juggle brittle chat wrappers that burn through tokens and RAM. **Usagii lets you run every coding agent CLI you already pay for inside one native desktop workspace — without starting over.**

| What you care about | Single-Vendor CLI / IDE | Generic API Wrapper | **Usagii** |
| :--- | :---: | :---: | :---: |
| Switch between Claude Code, Codex, Gemini, OpenCode, etc. **mid-thread** | No | Loses CLI tools | **Yes (Lean Switch / Full Replay)** |
| Use your existing vendor subscriptions **without scraping OAuth tokens** | Single vendor only | Often scrapes / unsupported | **Yes (official CLI binaries)** |
| Import past chats from your existing coding tools | No | No | **Yes (8 harnesses)** |
| Protect server-side prompt caches across long sessions | Varies | Usually invalidates cache | **Yes (18 cache policies)** |
| Native desktop performance (no Electron RAM tax) | Varies | Usually Electron / Web | **Yes (Tauri 2 + SolidJS + Bun)** |
| Built Windows-first with native WSL2 CLI & shell parity | Often macOS-first | Limited | **Yes** |

### What Stands Out

1. **Never lose your place when you hit a rate limit or want a second opinion.**
   Start a refactor in Claude Code, hit a quota wall or want Codex to review the diff, and switch harnesses in the **same thread**. Usagii compiles a budget-capped **Lean Switch** handoff from its local SQLite journal (80–93% smaller than raw replay) while keeping prompt-cache prefixes stable — or **Full Replay** whenever you want the entire history.

2. **Bring your existing chats and agent configs on day one.**
   Import past sessions directly from **8 coding harnesses** (Claude Code, Codex, OpenCode, Google Antigravity, GitHub Copilot CLI, DeepSeek Harness, CodeBuddy Code, and Pi) automatically grouped under their projects. Reuse existing `.claude/agents`, `.cursor/agents`, `.gemini/agents`, and `.opencode/agent` definitions alongside built-in Markdown editors for `AGENTS.md`, skills, slash commands, and subagents.

3. **Keep your subscriptions and API keys safe.**
   Consumer plans stay **100% inside the official vendor CLI binary** you installed — Usagii never scrapes cookies, reads OAuth token files, or proxies subscription credentials. Direct API keys are collected via Windows' native masked credential prompt and stored exclusively in **Windows Credential Manager**, never in SQLite or logs.

4. **Stop paying twice for broken prompt caches.**
   Usagii tracks conservative per-provider cache windows (**18 built-in policies** across Anthropic, OpenAI, Gemini, DeepSeek, OpenRouter, and local models), defers mid-window pruning while caches are warm, and offloads tool outputs over `16 KiB` to content-addressed disk blobs so large logs don't inflate your token bill.

5. **Built for real all-day shipping on Windows + WSL2.**
   Steer or queue follow-ups mid-stream right inside the composer, `/rewind` worktree files to any prior turn's checkpoint, attach copied stack traces + referenced code with one click, pick up after a break with automatic **"Where you left off"** recaps, and work side-by-side with live dev-server previews (with agent takeover & device emulation), Git diffs, worktrees, and multi-shell terminals (`pwsh`, `cmd`, `gitbash`, `wsl`, `zsh`, `bash`, `fish`).

---

## By the Numbers

| Metric | Value | Notes |
| :--- | :---: | :--- |
| **Built-in CLI Harness Manifests** | **29** | **12** certified official routes + unlimited custom ACP binaries (`custom:<id>`) |
| **Native Chat History Importers** | **8** | Claude Code, Codex, OpenCode, Antigravity, Copilot CLI, DeepSeek, CodeBuddy, Pi |
| **Prompt-Cache Policies** | **18** | Per-provider TTL & pruning governance across cloud and local endpoints |
| **UI Locales & Search** | **4** | English (`en`), Japanese (`ja`), Simplified & Traditional Chinese (`zh-Hans`, `zh-Hant`) |
| **Automated Test Suite** | **4,160+** | Across **467** test files (unit, WCAG 2.1 AA contrast, TS/Rust protocol parity, integration) |

---

## Benchmarks

All numbers below are real, reproducible measurements taken directly from Usagii's engine (`packages/engine/src/acp/handoff.ts`, `packages/engine/src/m10/benchmark.ts`, and `scripts/perf-check.ts`).

### Lean Switch Handoff Size & Compile Speed

Switching harnesses on a 200-turn session shrinks a **228.5 KB** raw journal down to **15.6 KB** (**93.2% smaller**) in **5.9 ms**:

<p align="center">
  <img src="docs/assets/bench-lean-switch.svg" alt="Lean Switch vs. Raw Session Journal benchmark chart" width="100%" />
</p>

### Local Search, Binary IPC & Multi-Agent Streaming

Sub-millisecond multilingual SQLite FTS5 search across 25,000 docs (with CJK bigram accuracy), **78× faster** binary preview transfers vs. JSON byte arrays, and **3.95M tokens/sec** coalesced multi-agent streaming:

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
- [**Workspace & Workflows**](docs/WORKSPACE_AND_WORKFLOWS.md) — 3-pane layout, Lean Switch, chat imports, mid-stream queue/steer, `/rewind`, browser preview & takeover, subagents, and daily-driver features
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
