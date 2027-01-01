<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.svg" />
    <img src="docs/assets/banner-light.svg" alt="Usagii. One thread. Any harness. Claude Code starts the refactor, OpenAI Codex reviews the diff, OpenCode writes the tests." width="100%" />
  </picture>
</p>

<p align="center">
  <a href="#quick-start"><strong>Quick start</strong></a> ·
  <a href="docs/WORKSPACE_AND_WORKFLOWS.md">What you can do</a> ·
  <a href="docs/HARNESSES_AND_PROVIDERS.md">Harnesses and providers</a> ·
  <a href="CHANGELOG.md">What's new</a> ·
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

Usagii is a desktop app for the coding harnesses you already use, such as Claude Code, OpenAI Codex and OpenCode. When one hits its limit in the middle of a refactor, pick another and keep going in the same chat. Your chats stay on your PC.

> Runs on Windows 10 and 11, including harnesses inside WSL2. macOS and Linux are planned. Usagii is still before 1.0, so expect changes.

## Switch harnesses without paying for the whole chat again

Switching in the middle of a task can be slow and expensive. The next harness starts a new session with none of your chat cached. If it gets the full chat, it has to read all of it again at full price before it does any work. The longer the chat, the more it costs.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/bench-handoff-size-dark.svg" />
    <img src="docs/assets/bench-handoff-size-light.svg" alt="What the next harness has to read in a chat of 200 turns: 52,600 uncached tokens if it gets the whole chat again, or 880 tokens with Usagii's Summary." width="100%" />
  </picture>
</p>

Usagii hands over a short **Summary** instead: the goal, the plan, the changed files and the last messages. It stays under 2,000 tokens unless you pinned more than that. Usagii builds it on your PC without asking a model, so it works even when the last harness has hit its limit. When a chat doesn't fit, the harness also gets a short list of your earlier messages, and it can look them up when it needs them.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/handoff-flow-dark.svg" />
    <img src="docs/assets/handoff-flow-light.svg" alt="Claude Code works first. OpenAI Codex takes over with a Summary of under 2,000 tokens. Back in Claude Code, it gets only what changed while it was away." width="100%" />
  </picture>
</p>

**Switching is quick.** In a project of 2,700 files and a chat of 200 turns, the handoff is ready in 1.1 seconds. Then the new harness only has to start.

**Going back is light.** Return while the provider probably still has the chat cached, and the first harness usually picks up its own session. It gets only what changed while it was away. That works for at least 10 minutes, and longer with some providers. Usagii keeps the last two harnesses of a chat ready this way; an earlier one gets a Summary.

**Need the exact wording?** Choose **Full history** to send the messages themselves, up to a limit. The newest are kept first, and long ones may be shortened. In the chat above that is 12,400 tokens.

Usagii also saves tokens between switches:

- a file you attach again is sent as a short note, or as only the changed lines
- when a harness runs commands through Usagii, a passing test run becomes one line, and a failing one stays complete unless it is very long
- very long output of those commands is saved to disk, where it can be opened again

## Bring your own harness

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/coding-clis-dark.svg" />
    <img src="docs/assets/coding-clis-light.svg" alt="Claude Code, OpenAI Codex, OpenCode, Pi, Grok Build, Copilot CLI, Antigravity, Hermes Agent, Kimi Code, Qwen Code, Amp, Factory Droid, DeepSeek Harness, Kilo, Cline and Goose. 31 more are built in, and you can add your own." width="100%" />
  </picture>
</p>

A **harness** is the program that reads your code, runs commands and makes the edits. Usagii gives them all one app, so you can stay out of the terminal. Your plans stay with the official harnesses: Usagii never reads or copies their sign-ins.

**Add your own.** Any program that speaks the [Agent Client Protocol](https://agentclientprotocol.com) (ACP) works:

1. Open **Settings > Harnesses** and choose **Set up** beside **Custom harness**.
2. Enter a name, the program to start, such as `my-agent.exe`, and what it needs to start in ACP mode, such as `--acp`.
3. Choose **Add harness**, then pick it in the model picker.

## Pick from 350+ providers

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/providers-dark.svg" />
    <img src="docs/assets/providers-light.svg" alt="More than 350 providers are built in, such as Anthropic, OpenAI, Google, xAI, GitHub Copilot, OpenCode Zen, OpenRouter, DeepSeek, Z.ai, Moonshot AI, MiniMax, Alibaba Qwen, Mistral, Vercel AI Gateway and Kilo Gateway." width="100%" />
  </picture>
</p>

A **provider** is where the model comes from: a plan, an API key or your own PC. Add a key once and use it in every harness that supports that provider. Some harnesses only work with their maker's models, and Usagii shows which pairs work. You can add your own endpoint too.

Keys are kept in Windows Credential Manager. Most of the list comes from [models.dev](https://models.dev), and Usagii hasn't tried all of those services, so check who runs one before you give it a key. [More about harnesses, providers and sign-in](docs/HARNESSES_AND_PROVIDERS.md)

## Set it up once, use it in any harness

You don't have to configure each harness again. Usagii hands these to the one you pick:

| | What you get |
| :--- | :--- |
| **MCP servers** | Add a server once, or import the ones from your other tools. Usagii connects it over ACP, or writes the config file a harness expects. The harness never sees its keys. |
| **Skills** | Write one in Usagii, or use those you already have for Claude Code, Codex, OpenCode, Cursor, or `.agents/skills`. Type `$` to use one. |
| **Commands** | Save a prompt and send it with `/`. |
| **Rules** | Your project's `AGENTS.md`. Rules for all projects go in `.usagii\AGENTS.md` in your user folder. |
| **Agents** | Ways of working you pick for a chat. **Build** writes code and **Ask** only answers. Make your own with its instructions, model and permissions. |
| **Subagents** | Helpers for parts of a task, each with its own role. They can run checks by themselves as they work. Give a role up to four backup models, even from other harnesses, for when its own model isn't available or its harness fails to start. |

Plugins bundle commands and skills. Most harnesses get all of this. A few don't take MCP servers or subagents from Usagii yet, and the [guide](docs/HARNESSES_AND_PROVIDERS.md#mcp-servers) says how each one works.

## What else you can do

**In the chat**

- **Interactive answers (GenUI).** Agents can reply with forms, choices, charts, tables and diagrams. Answer with a click.
- **Queue and steer.** Send a follow-up while the agent works, or correct its course.
- **Context Items.** See what fills the context, and remove what you don't need.
- **Pull requests and issues.** Attach one from GitHub with its changes, comments and failed checks.
- **Where you left off.** After a break, see what changed and what comes next.

**Around your code**

- **Browser.** See your app next to the chat. Point at an element or draw on the page to show the agent what you mean, or let it click through the page.
- **Dev servers.** Start, watch and stop them from Usagii.
- **Git.** Review diffs, history and blame, and give each task its own worktree.
- **Rewind.** Take back the files, or the conversation too. You can undo it.
- **Your layout.** Keep up to two panes beside the chat, or move a tab into its own window.

**While you do something else**

- **Automations.** Run an agent on a schedule, after a commit or before a tool call. Agents can suggest automations, but only you can turn them on.
- **Subagents.** Up to four work at the same time, and Usagii keeps them from editing the same file at once.
- **Computer use.** Let an agent use other apps. A small pill shows which one, with a Stop button.

**Your accounts and setup**

- **Usage.** See what is left of each plan or prepaid credit that reports it, and when it resets. Keep the ones you care about in the sidebar.
- **Profiles.** Keep work and personal sign-ins, keys, cookies and usage apart.
- **Imports.** Bring in your chats from 8 other coding tools.
- **Themes and languages.** Import VS Code themes. Usagii speaks English, Japanese, and Simplified and Traditional Chinese.

Custom Mods, for adding your own panes and hooks, are planned for v0.1.1.

## Speed

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/bench-engine-dark.svg" />
    <img src="docs/assets/bench-engine-light.svg" alt="On a laptop: 20 ms to stop 6 chats and a busy terminal, 0.08 ms to search 25,000 entries, 1.1 seconds to switch harnesses in a chat of 200 turns, 17 ms to pass on 40,000 tokens." width="100%" />
  </picture>
</p>

These are times inside Usagii's engine with made-up data. They don't include the time a harness takes to start or a model takes to answer. Most of a switch is Git reading your changes. Measure them on your own PC:

```powershell
bun scripts/readme-bench.ts                        # switching, handoff size and search
bun run scripts/perf-check.ts                      # passing on tokens
bun packages/engine/src/spikes/measure-abort.ts    # stopping
```

## Quick start

**Install it:** get the latest `*-setup.exe` from [Releases](https://github.com/Small-Usagi/usagii/releases). You also need at least one harness, and Usagii can install many of them for you.

**Build it yourself:** you need Windows 10 or 11 (x64), [Bun](https://bun.sh) 1.5 or newer, and [Rust](https://rustup.rs) 1.94 or newer with the MSVC Build Tools.

```powershell
git clone https://github.com/Small-Usagi/usagii.git
cd usagii
bun install
bun run tauri dev
```

[Getting Started](docs/GETTING_STARTED.md) covers the installer, WSL2 and common problems.

## Learn more

- [Workspace and workflows](docs/WORKSPACE_AND_WORKFLOWS.md): every feature in detail
- [Harnesses, providers and sign-in](docs/HARNESSES_AND_PROVIDERS.md): the full list of harnesses and what each one needs
- [Architecture](ARCHITECTURE.md): how the app is built
- [All documentation](docs/README.md)

Want to help? Start with [CONTRIBUTING.md](CONTRIBUTING.md). Found a security problem? Report it privately, as [SECURITY.md](SECURITY.md) explains.

## License

[MIT](LICENSE). The Usagii name and the rabbit-and-moon emblem are trademarks of the Usagii project. Other names and logos belong to their owners. See [TRADEMARKS.md](TRADEMARKS.md) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
