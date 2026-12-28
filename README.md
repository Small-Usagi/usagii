<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/usagii-logo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/usagii-logo-light.svg" />
    <img src="docs/assets/usagii-logo-light.svg" width="320" alt="Usagii" />
  </picture>

  <p><strong>One fast desktop workspace for all your coding agents.</strong></p>
  <p>Switch agents mid-thread without losing context or burning through your quota.</p>

  <p>
    <a href="docs/GETTING_STARTED.md">Getting Started</a> ·
    <a href="docs/HARNESSES_AND_PROVIDERS.md">Harnesses &amp; Providers</a> ·
    <a href="docs/WORKSPACE_AND_WORKFLOWS.md">Workspace &amp; Workflows</a> ·
    <a href="ARCHITECTURE.md">Architecture</a>
  </p>
</div>

---

> **Status:** Pre-1.0 active development (Windows 10/11 + WSL2 today; macOS and Linux planned).

Hitting a rate limit mid-refactor shouldn't mean opening a new chat and re-explaining your entire codebase. Neither should asking a second model to review a diff, running background automations, or keeping work and personal accounts separate.

**Usagii** runs the official coding CLIs you already use inside one lightweight, local-first desktop app.

---

## Where Other Agent Tools Break Down

Most AI coding tools solve chat well enough, then fall apart once you work across long sessions or multiple providers:

| Pain Point | Typical Agent Tools | **Usagii** |
| :--- | :--- | :--- |
| **Switching agents mid-thread** | Start a blank chat, or dump 50k+ raw tokens and spike your bill | **15.6 KB `Summary` snapshot in 5.9 ms** with just-in-time recall |
| **Long-session quota drain** | Re-send full files, flood logs, and drift prompt prefixes | **Delta file reads, passing-log collapse, and 20 cache policies** |
| **Multi-CLI setup & safety** | Re-configure hooks per CLI; mix work & personal logins; scrape cookies | **One universal hook system, isolated profiles, zero OAuth scraping** |
| **Stopping runaway loops** | Wait seconds for child processes to unwind or leave orphans | **20.3 ms p95 abort** across active runs and subagents |

---

## Switch Agents Mid-Thread Without Context Loss

Usagii keeps your full conversation locally in SQLite and hands off **only what the new agent needs right now**, then lets it pull older details on demand.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/handoff-flow-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/handoff-flow-light.svg" />
    <img src="docs/assets/handoff-flow-light.svg" alt="Mid-thread handoff flow: Claude Code to Codex via 15.6 KB Summary snapshot in 5.9 ms, just-in-time local recall in 17 microseconds, and diff-only return to Claude Code" width="100%" />
  </picture>
</p>

You can flip between two handoff modes right from the composer:

| Mode | What gets sent on switch | When to use it |
| :--- | :--- | :--- |
| **`Summary`** *(default)* | A compact snapshot (capped around 16 KB) of your goal, plan, touched code, live diff, and recent turns. | Everyday switching, rate-limit handoffs, and keeping token usage low. |
| **`Full history`** | Verbatim messages up to the target model's context window. | Deep audits where exact wording from dozens of turns ago matters. |

**Why `Summary` keeps almost zero context loss:**
* **Zero tokens spent summarizing:** Usagii builds the snapshot locally in milliseconds from your session history and live Git state. It works even when the previous model is completely out of quota.
* **Just-in-time context:** Instead of stuffing 200 KB of stale file reads and terminal logs into Turn 1, the new agent gets file pointers and code structure upfront, then fetches earlier messages or full files only when it actually needs them.
* **Nothing is ever thrown away:** Your full verbatim history stays intact on disk, and switching between models on the *same* provider adds zero handoff overhead so server-side prompt caches stay warm.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/bench-lean-switch-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/bench-lean-switch-light.svg" />
    <img src="docs/assets/bench-lean-switch-light.svg" alt="Summary handoff vs. full history payload size across 10 to 200 turns" width="100%" />
  </picture>
</p>

---

## Where Your Tokens Actually Get Saved

Every optimization below runs locally before a prompt ever leaves your machine:

| Scenario | Without Usagii | With Usagii | Impact |
| :--- | :--- | :--- | :--- |
| **Mid-thread switch (200 turns)** | 228.5 KB raw replay | **15.6 KB** `Summary` snapshot (`5.9 ms`, 0 LLM calls) | **93.2% smaller** |
| **Re-reading an unchanged file** | Full file sent again | Short receipt (`~15 tokens`) | **~98% smaller** |
| **Re-reading a modified file** | Full file sent again | Unified diff only (when smaller than full file) | **Up to 65%+ smaller** |
| **Passing test / build output** | Hundreds of lines of stdout | 1-line summary (failures stay 100% verbatim) | **Zero log bloat** |
| **Large tool outputs (>16 KiB)** | Stuffed into chat history | Stored on disk, viewable on demand | **Excluded from handoffs** |
| **Long same-provider sessions** | Prefix drift busts prompt cache | Frozen prefix + 20 provider cache policies | **75–90% cache read discount** |

---

## What Else You Can Do

### Automations You Stay in Control Of
Turn repetitive checks and workflows into background automations using the visual **Automations Builder**, or ask an agent directly with `/automate`.
* **Flexible triggers:** Run on schedules, Git activity (commits, pushes, fetches), session events, or before/after tool calls (including blocking guardrails).
* **Scoped targets:** Choose the project, agent, model, access level, and whether runs happen in a temporary session (auto-cleaned after 7 days, or promoted to keep), a new session, or an existing thread.
* **Approval first:** Agents can propose rules, never activate them silently. Proposals show an inline approval card with clear warnings for shell, script, or full-access actions.

### One Setup Across Every Agent
* **43 coding CLIs out of the box:** Run official CLIs side by side with local models (Ollama, LM Studio) and custom API endpoints, including Linux CLIs inside WSL2 right next to local repos.
* **Bring your existing work:** Import past chats from 8 coding tools automatically grouped under their projects, and reuse your existing workspace agent configs and hooks across *every* CLI, even ones without native hook support.
* **Parallel subagents:** Delegate tasks to specialized subagents running concurrently with file-claim locks so they don't overwrite each other.

### Isolated Profiles & Safe Auth
* **Separate work and personal:** Workspace profiles strictly isolate CLI logins, API keys, MCP secrets, browser cookies, and usage stats, while letting you share projects and preferences when you want.
* **Zero cookie or token scraping:** Consumer subscriptions stay completely inside the official vendor CLIs you installed. Direct API keys are stored in your OS credential store, never in SQLite or logs.

### Built for Daily Shipping
* **Never wait to type:** Queue follow-ups or steer an agent mid-stream without killing the active turn.
* **Instant `/rewind`:** Roll worktree files back to any prior turn's checkpoint in one click.
* **Everything side by side:** Live native browser preview with agent takeover, Git diffs, worktrees, integrated terminals, one-click clipboard error attachment, and *"Where you left off"* session recaps.

### Custom Mods *(Coming in v0.1.1)*
* **Make the workspace your own:** Extend Usagii with custom UI panes, workflow hooks, and local integrations without forking the app.
* **Safe by default:** Built around a versioned mod API, isolated crash recovery, and safe-mode boot so a broken mod never locks you out of your sessions.

---

## Engine Benchmarks

All numbers below are reproducible locally with `bun run scripts/perf-check.ts` and `docs/spikes/abort.md`:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/bench-engine-throughput-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/bench-engine-throughput-light.svg" />
    <img src="docs/assets/bench-engine-throughput-light.svg" alt="Usagii local engine benchmarks: 17 microsecond search across 25,000 docs, 78x faster binary frame transfer, 3.95M tokens per second streaming, and 20.3 ms p95 abort latency" width="100%" />
  </picture>
</p>

| Benchmark | Measured Result | What It Means in Practice |
| :--- | :--- | :--- |
| **200-turn `Summary` handoff** | **15.6 KB** in **5.9 ms** (vs. 228.5 KB raw) | Instant mid-thread switching with zero LLM summarization delay |
| **Multilingual local search (25k docs)** | **17 µs** warm / **0.105 ms** cold (100% EN/JA/ZH match) | Sub-millisecond just-in-time history recall and sidebar search |
| **10 MiB preview frame transfer** | **9.5 ms** (vs. 737.7 ms JSON, **78× faster**, 0 MiB heap delta) | Smooth live browser preview overlays without UI stutter |
| **4 parallel agent streams** | **3.95M tokens/sec** (40k tokens in **10.1 ms**) | Zero UI lag even when multiple agents stream at full speed |
| **Abort under load (`abort.all`)** | **20.3 ms** p95 (20-trial suite, 250 ms budget) | Clicking Stop cancels active runs and child processes immediately |

---

## Quick Start

Currently supports **Windows 10/11 (x64)** with WebView2, **Bun 1.5+**, and **Rust 1.90+** (MSVC Build Tools), with optional **WSL2** for Linux-installed CLIs. macOS and Linux support are planned.

```powershell
git clone https://github.com/Small-Usagi/usagii.git
cd usagii
bun install
bun run tauri dev
```

For isolated worktree dev (`tauri:dev:isolated`), building the installer, and troubleshooting, see [**Getting Started**](docs/GETTING_STARTED.md).

---

## Documentation

* [**Getting Started**](docs/GETTING_STARTED.md) - Setup, isolated dev instances, build commands, and troubleshooting
* [**Harnesses, Providers & Auth**](docs/HARNESSES_AND_PROVIDERS.md) - Supported CLIs, custom endpoints, subscription boundaries, and cache policies
* [**Workspace & Workflows**](docs/WORKSPACE_AND_WORKFLOWS.md) - Handoffs, Automations, profiles, hooks, subagents, `/rewind`, and browser preview
* [**Architecture**](ARCHITECTURE.md) - Native desktop shell, packages, and protocol design
* [**Design System**](docs/DESIGN_SYSTEM.md) - Tokens, motion, themes, and WCAG 2.1 AA contrast checks
* [**Documentation Index**](docs/README.md) - Full list of guides and specs

---

## Contributing, Security & License

* **Contributing:** [`CONTRIBUTING.md`](CONTRIBUTING.md) · **Releasing:** [`docs/RELEASING.md`](docs/RELEASING.md)
* **Security:** Report vulnerabilities privately via [`SECURITY.md`](SECURITY.md)
* **Trademarks:** **Usagii** and the rabbit-and-moon emblem are trademarks of the Usagii project; vendor names/logos belong to their respective owners ([`TRADEMARKS.md`](TRADEMARKS.md))
* **License:** MIT ([`LICENSE`](LICENSE) & [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md))
