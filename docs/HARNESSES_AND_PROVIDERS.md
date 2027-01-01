# Harnesses, Providers & Auth Boundary

Usagii is designed to let you run multiple AI coding agents and model providers from a single workspace without compromising vendor security boundaries or losing thread history.

---

## The Locked Auth Boundary

Usagii enforces a strict, type-checked separation (`packages/shared/src/auth.ts`) between two authentication routes:

| Route | Used For | How Credentials Are Handled |
| :--- | :--- | :--- |
| **`OfficialBinaryRoute`** | Consumer subscriptions (e.g., Claude Pro/Max, ChatGPT Plus/Pro, Gemini CLI, GitHub Copilot, Antigravity, Cursor) | Authentication stays **100% inside the official vendor CLI binary**. Usagii spawns the binary you installed and never reads, scrapes, stores, or proxies subscription OAuth tokens or cookies. Harness `envAllowlist` rules explicitly reject secret-like environment variable names. |
| **`DirectApiKeyRoute`** | Direct API providers and custom endpoints (Anthropic, OpenAI, Google, Meta Muse, DeepSeek, OpenRouter, xAI, Mistral, Groq, custom OpenAI/Anthropic-compatible endpoints) | API keys are typed into a password field in Settings, sent to the desktop host through a dedicated Tauri command (`provider_key_store`), stored in the Windows Credential Manager (`keyring`), and passed to the engine over a one-shot binary private pipe. Keys are never written to SQLite, logs, or the engine's standard IPC frames. |

Local providers (such as **Ollama** and **LM Studio**) run over local HTTP endpoints with no external credentials required.

### Using a plan in more than one harness

A subscription runs in its vendor's own harness, plus the harnesses the vendor officially allows. Anything not on the list (`packages/shared/src/subscription-access.ts`) is refused.

| Plan | Own harness | Also allowed | Source |
| :--- | :--- | :--- | :--- |
| **ChatGPT** | Codex | OpenCode, Pi | [Sign in with ChatGPT](https://learn.chatgpt.com/docs/sign-in-with-chatgpt) |
| **GitHub Copilot** | Copilot CLI | OpenCode | [GitHub changelog](https://github.blog/changelog/2026-01-16-github-copilot-now-supports-opencode/) |
| **Claude** | Claude Code | None | [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) |
| **Gemini**, **Grok**, **Muse**, **OpenCode Go** | Antigravity, Grok Build, Muse Code, OpenCode | None in Usagii | |

OpenAI also allows Hermes, Amp, Devin and Kilo, but Usagii can't check those sign-ins yet, so they stay locked.

- **Choose harnesses in Settings → Providers**, under **Use your plan in** on the plan's page. The choice saves right away, and a harness that isn't signed in opens its own sign-in in the terminal.
- **Each harness signs in separately**, with its own official command. Being signed in to Codex doesn't sign you in to OpenCode. Usagii only asks the harness whether it is signed in.
- **A plan turn starts only when** the harness is on the list, you gave the plan to it, and it is signed in. Its plan models appear under that harness only then.
- **After upgrading**, every plan stays with its own harness until you choose another. A plan always keeps at least one harness, and taking it away from its own harness stops plan turns there.
- **WSL:** in a project inside WSL, the sign-in of the partner harness in that distro counts, not the Windows one.
- **Signed in but no models?** The harness itself may hide them, for example when `openai` is in OpenCode's `disabled_providers`.

---

## Built-In & Custom Harnesses

Usagii communicates with harnesses over **ACP (Agent Client Protocol)** and vendor-specific RPC dialects (`packages/engine/src/acp/`).

### Built-In Harness Roster

Manifests for the following harnesses are built into `packages/shared/src/acp-manifest.ts`:

- **Gemini CLI** (`gemini-cli`)
- **OpenCode** (`opencode`)
- **Claude Code** (`claude-code`)
- **OpenAI Codex** (`codex`)
- **Pi Coding Agent** (`pi`) & **oh-my-pi** (`oh-my-pi`)
- **Google Antigravity** (`antigravity`, alias `agy`)
- **Nous Hermes Agent** (`hermes`)
- **GitHub Copilot CLI** (`copilot-cli`)
- **Cursor Agent** (`cursor-agent`)
- **xAI Grok Build** (`grok-build`)
- **Kimi Code** (`kimi-code`)
- **Qwen Code** (`qwen-code`)
- **CommandCode** (`command-code`): `command-code acp` (1.93.0 or newer)
- **Block Goose** (`goose`)
- **Aider** (`aider`): `aider --message-file` through Usagii's own ACP bridge (only in chats with full access; needs a provider's key)
- **Tencent CodeBuddy Code** (`codebuddy-code`, aliases `codebuddy`, `workbuddy`): `codebuddy --acp`
- **Factory Droid** (`factory-droid`): `droid exec --output-format acp` (0.236.0 or newer)
- **Mistral Vibe** (`mistral-vibe`, alias `vibe`): `vibe-acp`
- **Kilo** (`kilo`, alias `kilocode`): `kilo acp`
- **Cline** (`cline`): `cline --acp`
- **Kiro CLI** (`kiro-cli`, alias `kiro`): `kiro-cli acp --agent-engine v3 --auth-method cli` (only in chats with full access)
- **Amp** (`amp`): `amp-acp` adapter (needs the signed-in Amp CLI; only in chats with full access)
- **Qoder CLI** (`qoder`, alias `qodercli`): `qodercli --acp --permission-mode default`
- **Devin** (`devin`): `devin acp --process-model in-process`
- **Augment Auggie** (`auggie`): `auggie --acp` with `--permission <tool>:ask-user` for `bash`, `edit` and `write`
- **JetBrains Junie** (`junie`): `junie --acp=true` (only in chats with full access)
- **Blackbox CLI** (`blackbox`): `blackbox --experimental-acp --approval-mode default`
- **DeepSeek Harness** (`deepseek-harness`, alias `dsh`): `dsh --profile acp`
- **MiMo Code** (`mimo-code`, alias `mimo`): `mimo acp`
- **Perch AI** (`perch`): `perch acp`
- **fx** (`fx`): `fx acp` (0.0.20 or newer; no Windows version, so only in projects inside WSL)
- **Muse Code** (`muse-code`, alias `muse`): `muse acp` with `MUSE_EXPERIMENTAL_ACP=on` (1.5.0 or newer; native Windows binary via ACP registry or Linux/WSL installer)
- **Autohand Code** (`autohand`): `autohand --acp` (0.9.0 or newer; native Windows binary via ACP registry)
- **Crow CLI** (`crow-cli`, alias `crow`): `crow-cli acp` (0.1.0 or newer; native Windows binary via ACP registry)
- **GLM Agent** (`glm-acp-agent`, alias `glm`): `glm-acp-agent` (1.0.0 or newer; npm package via ACP registry)
- **MiniMax Code** (`minimax-code`, aliases `minimax`, `mcode`): `code-acp acp` (0.9.0 or newer; npm package via ACP registry)
- **GitLab Duo** (`gitlab-duo`, alias `duo`): `duo acp` (10.0.0 or newer; native Windows binary via ACP registry)
- **IBM Bob** (`bob`): `bob acp` (2.0.0 or newer; npm package via ACP registry)
- **DeepAgents** (`deepagents`): `deepagents-acp` (0.1.0 or newer; npm package via ACP registry)
- **Poolside** (`poolside`, alias `pool`): `pool acp` (1.0.0 or newer; native Windows binary via ACP registry)
- **VT Code** (`vtcode`): `vtcode acp` with `VT_ACP_ENABLED=1` and `VT_ACP_ZED_ENABLED=1` (0.90.0 or newer; GitHub release via ACP registry)
- **Stakpak** (`stakpak`): `stakpak acp` (0.3.0 or newer; GitHub release via ACP registry)
- **Jouzu** (`jouzu`, alias `jz`): `jouzu acp` (0.2.7 or newer; npm package; needs Node.js 22.19; only in chats with full access)
- **Crush** (`crush`): `crush acp --normal` (1.2.0 or newer; npm package `@charmland/crush`)
- **Step Code** (`step-code`, alias `stepcode`): `step --mode acp --approval-mode confirm` (0.3.0 or newer; StepFun's own installer)
- **Typo** (`typo`): `typo acp --permission-mode ask` (0.1.55 or newer; npm package `free-typo-code`)

Each harness starts unverified until Usagii probes your local environment (Windows `PATH` or WSL2) in **Settings → Harnesses**, checking executable presence, version compatibility, and declared capabilities (`observableTurnEnd`, `toolIntents`, `enforceableReadOnly`, `modelSelection`, `sessionLoad`, `images`, `usage`, `nativeApprovals`, `mcpTools`).

> **Probing does not unlock a harness.** Only IDs in `ACP_CERTIFIABLE_HARNESS_IDS` (`packages/shared/src/certifiable-harnesses.ts`) plus `custom:<id>` harnesses can become available. Every built-in is in that set. For one that is not, the probe reports `route_undocumented`, but only when the earlier checks pass; a missing binary, an unsupported version or required sign-in is reported first as `binary_not_found`, `version_unsupported` or `auth_required`.

### Asking Before Tools Run

Many harnesses approve their own tools by default. Usagii starts each one in the mode that asks, at every permission level, and answers the requests itself at the wider levels. So the level in the composer decides, not the harness's own settings.

| Harness | How it is made to ask |
| :--- | :--- |
| Claude Code, CodeBuddy, Kimi Code, Qwen Code | Session mode `default` |
| Goose | Session mode `approve` |
| Blackbox CLI | `--approval-mode default` |
| Hermes | New sessions ask before edits; commands follow the user's Hermes profile |
| Mistral Vibe | Session mode `ask` |
| Factory Droid | Session mode `normal` |
| Kilo | Session mode `code` and `KILO_PERMISSION` |
| MiMo Code | Session mode `build` and `MIMOCODE_PERMISSION` |
| fx | Session mode `ask` and `FX_PERMISSION_MODE` |
| Perch AI, CommandCode, Autohand Code, GLM Agent | Session mode `default`, sent as `session/set_mode` |
| MiniMax Code | Session option `permissionMode` set to `default` |
| GitLab Duo, IBM Bob | They ask by default over ACP |
| Crush | `--normal` and session mode `normal`. Tools the user allowed in Crush's own settings (`permissions.allowed_tools`) still run without a request |
| Step Code | `--approval-mode confirm`, over any permission tier saved in it. Tools the user set to `allow` in its own settings still run without a request |
| Typo | `--permission-mode ask` and session mode `ask`. Tools the user allowed in Typo's own `permissions.json` still run without a request |
| oh-my-pi | `--approval-mode always-ask` |
| Grok Build, Qoder | `--permission-mode default` |
| Auggie | `--permission <tool>:ask-user` |
| DeepSeek Harness | `DSH_PERMISSION_MODE=read-only`; it asks for every wider step |
| Devin | Mode `ask` changes no files at all, so the two strict levels only answer questions. The two wider levels use `accept-edits`: file edits run without a request, commands ask |
| Amp, Kiro, Junie, Muse Code, Crow CLI, DeepAgents, VT Code, Stakpak, Poolside, Jouzu | They run tools without asking (Junie, Muse Code: edits inside the project; Stakpak: a built-in list), or their own settings can make them (Poolside). Without full access a turn is refused with `approvals_unsupported` |

### What Was Checked

Orca's launch settings (`stablyai/orca`) and the vendors' source or documentation are the basis for `oh-my-pi`, `grok-build`, `kimi-code`, `qwen-code`, `factory-droid`, `mistral-vibe`, `kilo`, `kiro-cli`, `amp`, `qoder`, `devin`, `auggie`, `deepseek-harness`, `mimo-code`, `perch`, `command-code`, `junie`, `fx`, `muse-code`, `autohand`, `crow-cli`, `glm-acp-agent`, `minimax-code`, `gitlab-duo`, `bob`, `deepagents`, `poolside`, `vtcode` and `stakpak`. No chat has been run with them in Usagii yet.

The way a provider's key reaches the ten harnesses from `autohand` to `stakpak` was run with the real programs and a stand-in API. The same was done for the older harnesses that take a key (table below), except that Muse Code's Meta key only got as far as Meta refusing a wrong one, and Junie got no usable answer from the stand-in. Not proven: a chat with a real key, IBM Bob's and Stakpak's own keys, and Gemini, MiniMax and Ollama in VT Code beyond the first request.

Jouzu 0.3.1 was run on Linux through Usagii's own check, model list and ACP adapter with a stand-in API: a chat that used a tool, a second message after a restart, a chosen model, and the sign-in message while nothing is signed in. Not proven: a real model or sign-in, and Windows.

Jouzu uses its own sign-in and models: run `jouzu`, then `/login`. It refuses a chat that brings MCP servers, so its chats have no subagents, browser tools or MCP servers from Usagii; servers set up in Jouzu itself still work. Keys from **Settings → Providers** don't reach it. `JOUZU_SANDBOX` and `JOUZU_SANDBOX_APPROVAL` are passed on.

Crush 1.2.1 was run on Linux with the settings Usagii launches it with and a stand-in API, in all three API formats: a chat that used a tool after a yes, one that didn't after a no, a chosen model, and the sign-in message while nothing is set up. It listed Azure and Bedrock models from its own settings. Not proven: a chat in Usagii's window, a real key or sign-in, Vertex past its missing Google sign-in, and Windows.

With a provider's key, Usagii tells Crush that the model holds 128,000 tokens and answers with at most 8,192, whatever the model is. So Crush sums up a long chat earlier than a bigger model needs. Models set up in Crush itself keep their own limits.

Crush also runs on what is set up in Crush itself: run `crush` and pick a provider. Its models then show in the model picker, **Azure**, **Amazon Bedrock** (Claude models) and **Google Vertex AI** included; for those, `AZURE_OPENAI_API_ENDPOINT`, `AZURE_OPENAI_API_VERSION`, `AWS_PROFILE`, `AWS_REGION`, `VERTEXAI_PROJECT` and `VERTEXAI_LOCATION` are passed on, but no variable with a key. It has no Databricks entry of its own. `CRUSH_DISABLE_METRICS` and `DO_NOT_TRACK` are passed on too.

Step Code is set up from its source and its documentation; the program has not been run with Usagii. It uses its own sign-in and models (`step login`), or a key from **Settings → Providers**. It refuses a chat that brings MCP servers, so its chats have no subagents, browser tools or MCP servers from Usagii; servers set up in Step Code itself still work. Its text arrives in whole blocks. StepFun calls its Windows version a beta and recommends WSL. Other programs are called `step` too; Usagii takes only one that answers over ACP.

Typo is Freepi's coding agent, a port of Pi to Rust and still a beta. The real 0.1.55 was run on Linux with a stand-in API; Windows and a Freepi sign-in are untried. It uses what is set up in Typo itself (run `typo`, then `/login`), or a key from **Settings → Providers**, which runs in a folder of its own without the user's Typo sign-ins. In these chats:

- It asks before edits and commands, and read-only mode refuses both.
- An MCP tool call may take a minute at most, so Usagii doesn't offer the questions that wait for an answer as a tool.
- Freepi's own models need a yes to Freepi's terms in Typo's terminal screen first. Freepi may store those chats, train on them and sell them; requests paid with bought credits are left out of training and sale. The harness page says so (`HARNESS_DATA_NOTES`). Chats on other providers' models don't go to Freepi, except for the text of a web search once the user is signed in to Freepi.
- `FREEPI_NO_GRAVITY_PIXEL` and `TYPO_OFFLINE` are passed on.

Freepi's first command line, `free-pi-cli`, is not a harness: it only runs in a terminal. Its inference API is not a provider, because Freepi is retiring it.

Blackbox CLI is installed from Blackbox's npm package, last updated in January 2026. It uses what `blackbox configure` saved, or a **Blackbox AI** key from **Settings → Providers**. It was set up from the package's code; the program has not been run with Usagii.

Usagii can't install `cursor-agent` on Windows; it works once installed by hand (in WSL, **Settings → Harnesses → Browse** runs Cursor's install script).

`hermes` has **Set up**: it runs Hermes's PowerShell installer in a terminal, which ends with Hermes's own setup. Usagii finds it in `%LOCALAPPDATA%\hermes\bin` without a restart. The installer was read, not run.

`kiro-cli` only has a Windows installer, so it can't live in Usagii's own folder. **Set up** on its row in **Settings → Harnesses → Browse** (`HarnessSetupGuide.tsx`, `SETUP_GUIDES`) runs Kiro's own install script in a terminal and then `kiro-cli login`. Usagii finds it in its install folders without a restart, reads the sign-in from `kiro-cli whoami`, and offers the same script as an update below 3.1.0. Kiro updates itself; users remove it in Windows. This was tested with stand-in programs, not with a real Kiro.

`aider` has **Set up** as well: it installs Aider with uv when the user has uv, and otherwise runs Aider's PowerShell installer. Usagii finds it in `%USERPROFILE%\.local\bin` without a restart. The installer was not run.

Aider has no ACP, so Usagii's engine speaks it (`packages/engine/src/bridges`) and runs Aider once for every message. The bridge was tried with Aider 0.86.2 on Linux against a stand-in API. In these chats:

- Aider edits files without asking, so they need full access. It runs no shell commands and commits nothing.
- It has no account of its own. A chat runs on a key from **Settings → Providers**, also when the project's `.env` holds another key or address.
- The conversation is kept in Aider's own history file, in the temporary folder.
- Its cache is left out of git through the repository's `.git/info/exclude`; no `.gitignore` is changed.
- There are no subagents, browser tools or MCP servers from Usagii, and no pictures. Aider inside WSL is not supported.
- To look up older messages, Aider answers with only a `usagii-lookup` line. Usagii looks it up and runs Aider once more with the result.

`step-code` has **Set up** too: it runs StepFun's PowerShell installer in a terminal and then `step login`. Usagii finds it in `%USERPROFILE%\.stepcode\bin` without a restart. Usagii doesn't ask it whether it is signed in, because it also works with a key or with models set up in Step Code. The installer was read, not run.

### Harnesses Inside WSL

A chat in a project inside a WSL distro uses that distro's own copy of the harness, never the Windows one (`packages/engine/src/acp/wsl-harnesses.ts`).

- Usagii looks only in distros that one of your projects lives in. It asks your own login shell there for its `PATH`, so npm, nvm and `~/.local/bin` installs are found. Windows folders under `/mnt` are skipped.
- The checks are the same as on Windows: version, an ACP answer and, for Claude Code, Codex and OpenCode, the sign-in. **Check again** in **Settings → Harnesses** repeats them.
- The variables that make a harness ask, and those of a custom endpoint, are passed on through `WSLENV`.
- fx has a guide for testers: **Set up** on its row in **Settings → Harnesses → Browse** (`HarnessWslGuide.tsx`). It goes from installing WSL to the first chat, and opens a filled-in GitHub report. Harnesses in `WSL_GUIDES` get it; take one out once it is known to work.
- **Settings → Harnesses → Browse** has a switch between Windows and each distro. Inside a distro, **Install** and **Sign in** open a terminal there and run the vendor's own command (`WSL_INSTALLS` in `harness-icon-catalog.ts`). The npm ones need Node.js in the distro. Usagii doesn't update or remove these copies.
- Plans on partner harnesses count the sign-in of the distro's own OpenCode or Pi.
- MCP servers, computer use, subagents and the other tools of Usagii work when the distro can start Windows programs (the default). The harness starts the Windows engine as a small relay (`entryFromWsl`); without that ability the chat works, but without these tools.
- Outside the Default profile every harness gets its own folder in `~/.usagii/accounts/<profile>` of the distro, and terminals there use it as well. Deleting the profile deletes that folder.

The lookup, the folders, the relay, hook commands and terminals were run in a real distro with stand-in programs. No chat has been run with a real harness inside WSL yet.

### MCP Servers

Add a server once in **Settings > MCP servers**. Usagii gives it to a harness in one of two ways:

- **Over ACP**, when the chat starts. Most harnesses work this way.
- **Through a config file** that Usagii writes for the chat and passes along, for a harness that only reads servers from a file. Auggie works this way today (`mcpConfigFlag` in its manifest).

For servers added there, the harness connects to Usagii's relay in both cases, so it never sees a server's address, key or sign-in.

Usagii also asks each installed harness what it accepts. Devin, Jouzu, Perch AI and Step Code start without your servers, and get them as soon as their version says over ACP that it takes them. Aider has no MCP support, so its chats go without.

These five can still look up older messages of their chat. Usagii gives them the command `usagii-lookup` for it, which reaches only that chat and stops working when the turn ends. It was tested with stand-in programs, not with the real harnesses.

### Custom ACP Harnesses

Any program that speaks the [Agent Client Protocol](https://agentclientprotocol.com) (ACP) over standard input and output can be added:

1. Open **Settings > Harnesses** and choose **Set up** beside **Custom harness**.
2. Fill in **Name** (shown in the model picker), **Command** (the program to start, such as `my-agent.exe`) and **Arguments** (what it needs to start in ACP mode, such as `--acp`).
3. Choose **Add harness**.

Usagii saves it as `custom:<id>`. It takes up to 16 arguments of 4,096 characters each, split at spaces, so a path with a space in it doesn't work as an argument. The harness uses its own sign-in. Usagii can't guarantee that it stays read-only.

---

## Providers & Multi-Harness Bindings

In **Settings → Providers** and **Custom Endpoints** (`docs/specs/custom-endpoints.md`):

- **Enable / Disable Providers:** Toggle providers without losing their saved configuration or model lists. Disabled providers are automatically excluded from turn routing and background compaction fallbacks.
- **Custom Endpoints:** Add any remote or local endpoint and pick its **API format** (below), probe available models, or add/remove model IDs persistently.
- **Multi-Harness Bindings (`useWiths`):** Bind a single provider or custom endpoint to multiple installed harnesses simultaneously. When a turn runs with a model from that provider, Usagii applies the harness's declarative `customEndpoint` mapping (environment variables, CLI args or a settings file) strictly to that launched process.
- **API format:** what the address understands. **OpenAI Chat Completions** is the usual one; **OpenAI Responses** is the only one Codex and Muse Code speak; **Anthropic Messages** is Claude's. **Custom** takes the format's name as Pi, Oh My Pi, DeepSeek Harness, Step Code and Typo write it, such as `google-generative-ai`; it works only in those five, its address is used as typed, and its key can't be tested. Usagii never converts between formats. Built-in providers that document both OpenAI formats work in harnesses for either.
- **Which key works where (`acceptsProvider`):** Most harnesses take every provider that speaks an API style. Some take only the providers they name, and the keys in `HARNESS_ONLY_PROVIDER_IDS` work nowhere but in their vendor's own harness. **Use this key in** on a provider's page lists exactly the installed harnesses that can use it.
- **Model lists:** Usagii reads the models of every connected provider when it starts and every six hours after that. **Find models** on a provider's page does it right away. The list comes from the provider itself. A custom endpoint is asked at its models path and then at the usual ones, such as `/models` and `/v1/models`. If it has none, or doesn't answer the first time, Usagii uses [models.dev](https://models.dev), a public list that can name models your key can't use. Factory, Amp, Junie and WorkBuddy keys get the models their own agent names, so that agent has to be installed. GitLab Duo, IBM Bob, Stakpak and Qoder choose the model themselves.
- **Providers from models.dev:** 242 more services take a key, among them Together AI, Cerebras, SambaNova, Cohere, Venice, Nebius, Scaleway, OVHcloud and Volcengine. Their names, addresses and marks come from models.dev as of December 30, 2026; none was tried with a real key, and Usagii hasn't checked who runs them. A key is saved without a test. The addresses ship with Usagii, so a key never goes to an address that was downloaded later.
- **Gateways:** Shisa AI (the API behind Jouzu), NaraRouter, CCode, APMix, Deeprelay, UnoRouter, AnyRouter, Deploy and Entrim each serve many makers' models with one key. CCode's API takes only the keys of its paid plans. Deploy documents no model list, so three of its models ship with Usagii and a key is saved without a test. Their addresses come from their documentation; none was tried with a real key.
- **More gateways and plans:** ZDR Router, OrcaRouter, Fireworks AI, Vercel AI Gateway, InferX, NanoGPT, Herogpu (called ZeroGPU until late 2026), Tencent TokenHub, FastRouter, Perplexity, SubQ, Wafer and Charm Hyper work the same way, and so does Zhipu AI, the mainland China service of the company behind Z.ai. A few things differ:
  - **Vercel Token Pass** uses the AI Gateway's address and keys and offers only the models the pass covers. Vercel bills the gateway's credits once the pass is used up, unless the key is restricted to the pass.
  - **Xiaomi Token Plan** has an entry each for China, Singapore and Europe, because a key works only on its own region's address.
  - **Tencent Coding Plan** is no longer sold; the entry is for keys that still run, and it offers only Tencent's **Auto** model. Tencent allows its **Token Plan** in AI tools only and may block a key used by scripts.
  - **Perplexity** is its Orchestrator API, which has many makers' models and tools. The Sonar API can't call tools.
  - A key is saved without a test for Vercel, NanoGPT, Herogpu, FastRouter, Wafer, Charm Hyper and the Tencent plans: they have no address that checks one.
- **Vendor clouds and model hosts:** NVIDIA, Agnes AI, AgentRouter, CoralBricks, DigitalOcean, LongCat, Modal, Neuralwatt, Ollama Cloud, Hugging Face, Runware, DeepInfra, MartLLM and Jatevo take a key too. What differs:
  - **AgentRouter** (agentrouter.org) accepts only coding tools that it has approved, such as OpenCode; others can be refused. Its docs could not be read, so the models that ship with Usagii come from models.dev. Agent Router at agent-router.net is another service and is not on the list; a custom endpoint with its address shows its mark.
  - **Modal** is its shared models (US West). The key is a proxy token: the token id, a period and the token secret (`wk-….ws-…`). An endpoint you deployed yourself is a custom endpoint.
  - **Hugging Face** needs a token with the "Make calls to Inference Providers" permission.
  - **Runware** ships with the models that take tools over Chat Completions. OpenAI's models are left out: Runware takes tools for some of them only over the Responses API.
  - **MartLLM** is a marketplace: third-party sellers and providers answer the requests and receive what is sent. A new key uses verified providers only. If a model can't call tools, MartLLM may answer with another one.
  - **Jatevo** serves DeepSeek V4.1 Flash, without or with thinking. It sends requests on to inference providers that it doesn't name.
  - **Ollama Cloud** is the hosted service; **Ollama** stays the one on your computer.
- **RouterPlus, OpenDesign, Synthetic and Numes** take a key too.
  - **OpenDesign** needs a paid plan or wallet credit; a free account's key can't call the API. It documents no model list, so its models ship with Usagii. Claude is left out, because OpenDesign serves it only in Anthropic's format.
  - **Numes** is a marketplace: other companies' servers answer the requests.
- **Services of companies that make a harness.** Their keys work in other harnesses as well:
  - **Kilo Gateway** also spends a Kilo Pass.
  - **ClinePass** is Cline's plan. Its models come from Cline's documentation.
  - **Command Code** takes its key in most harnesses and in Command Code itself. Its GOAT, Pro and Max plans answer only the coding tools it knows, such as Claude Code, Codex, OpenCode, Kilo, Goose, Crush, Oh My Pi, MiMo Code and DeepSeek Harness. Its Go plan has no API.
  - **OpenCode Zen**'s free models work only in OpenCode.
  - **Xiaomi MiMo** is pay as you go; its keys differ from Token Plan keys.
  - **Nous Portal** bills a key by use, apart from what a plan includes.
- **Keys for one harness:** a **WorkBuddy** key works in CodeBuddy, which is WorkBuddy's own command line; WorkBuddy has no other model API. International and China keys have an entry each. Keys for **Factory**, **Amp**, and **Junie** work in their own harness with models passed through Usagii (`ACP_MODEL`); **Qoder** picks the model itself. A **Blackbox AI** key works in Blackbox CLI.
- **Accounts that sign in through their harness:** Kiro, Devin, Augment Code (Auggie) and Perch AI. **Sign in** on their page opens the harness's own sign-in in the terminal. Switching one off also stops its harness. fx has no account of its own: `fx login` connects Vercel AI Gateway, Google, ChatGPT or Grok.
- RouterPlus, Numes and Xiaomi MiMo check a key when it is saved. The other entries of the key points above are saved without a test.
- **Services with an address per country.** A key works only in the country it was made in.
  - **Alibaba Qwen:** Singapore (the entry without a country), China, US and Hong Kong. Frankfurt and Tokyo have only an address with your workspace id in it, so add those as a custom endpoint.
  - **Alibaba Coding Plan:** international and China. Alibaba allows it only in coding tools.
  - **StepFun** and **StepFun Step Plan:** international and China each.
  - **Baidu Qianfan:** international and China.
- Agnes AI, AgentRouter, Runware, Jatevo, Baidu Qianfan outside China, and the Alibaba and StepFun plans have no documented model list, so they ship with their models and a key is saved without a test. NVIDIA, Neuralwatt, Ollama Cloud, Hugging Face and DeepInfra list their models without a key, so theirs is not tested either.
- **Azure, Databricks, Cloudflare AI Gateway, Amazon Bedrock and Google Vertex AI** run only in OpenCode, which connects to them and keeps their credentials. **Sign in** on their page opens `opencode auth login` in the terminal for that provider, and the models are the ones OpenCode lists. Usagii only asks OpenCode whether the provider has a saved connection.
  - **Cloudflare AI Gateway:** an API token. OpenCode also asks for your account id and gateway id.
  - **Azure:** a resource name and key, or the Azure CLI's sign-in. The models are your deployments.
  - **Databricks:** an access token. The workspace address comes from the `DATABRICKS_HOST` variable, which OpenCode doesn't ask for; set it on Windows and restart Usagii.
  - **Amazon Bedrock:** a Bedrock API key or an AWS profile. The region is `us-east-1` unless the `AWS_REGION` variable names another.
  - **Google Vertex AI:** a project and location, with the credentials of `gcloud auth application-default login`.

| Harness | Providers it takes | Good to know |
| :--- | :--- | :--- |
| Codex | Every provider with the OpenAI Responses API: OpenAI, OpenRouter, xAI, Groq, DeepSeek, Moonshot AI, Kimi Coding Plan, MiniMax, Alibaba Qwen, NaraRouter, APMix, Deeprelay, UnoRouter, AnyRouter, ZDR Router, OrcaRouter, Fireworks AI, Vercel AI Gateway, Vercel Token Pass, Xiaomi Token Plan, NanoGPT, Herogpu, Tencent TokenHub, Tencent Token Plan, FastRouter, Perplexity, SubQ, Wafer, Charm Hyper, Agnes AI, Alibaba Qwen (China and Hong Kong), CoralBricks, DigitalOcean, Modal, DeepInfra, MartLLM, Baidu Qianfan outside China, RouterPlus, OpenDesign, Kilo Gateway, Command Code, OpenCode Zen, Xiaomi MiMo, Ollama, LM Studio, and 21 of the services from models.dev | Chat Completions endpoints never worked in Codex and are no longer offered |
| Claude Code | Every Anthropic-style provider | |
| Crow CLI, Poolside | Every OpenAI-style provider | |
| VT Code | OpenAI, Anthropic, Google, OpenRouter, DeepSeek, Z.ai, MiniMax, Ollama, LM Studio | Over ACP it refuses xAI, Mistral and Meta |
| Stakpak | Stakpak, Anthropic, OpenAI | OpenAI models only when their name contains `gpt` |
| DeepAgents | OpenAI and every Anthropic-style provider | Usagii installs the LangChain libraries it needs |
| GLM Agent | Z.ai, Z.ai Coding Plan | |
| MiniMax Code | MiniMax | Saves the key in its own config too |
| GitLab Duo | GitLab | An access token for gitlab.com with the `api` scope; Duo picks the model |
| IBM Bob | IBM Bob | Asks to accept IBM's license in the first chat; it picks the model |
| Autohand Code | Autohand | Also works with its own sign-in |
| OpenCode, Crush, Pi, Oh My Pi, Goose, Kilo, MiMo Code, Cline, Copilot CLI, Mistral Vibe, Qwen Code, Junie, Hermes, Grok Build, DeepSeek Harness, Step Code, Typo | Every OpenAI-style and Anthropic-style provider | Pi, Hermes, Crush, Step Code, Typo, Grok Build (except with an xAI key) and DeepSeek Harness (except with a DeepSeek key) don't load the user's own settings in these chats. Hermes starts slowly and installs a package on the first message to an Anthropic-style provider; that message fails |
| Kimi Code | Every OpenAI-style and Anthropic-style provider | |
| CodeBuddy | Every OpenAI-style provider, WorkBuddy | |
| Command Code | Command Code | Also works with its own sign-in |
| Aider | Every OpenAI-style and Anthropic-style provider | Needs a key; the user's own `.aider.conf.yml` still applies |
| Blackbox CLI | Blackbox AI | Also works with what `blackbox configure` saved |
| Factory Droid, Amp, Qoder | Factory, Amp and Qoder, each its own | Also work with their own sign-in; Factory and Amp accept models from Usagii (`ACP_MODEL`), while Qoder picks the model itself |
| Muse Code | Meta, and the same as Codex | Only speaks OpenAI's Responses API |
| Gemini CLI | Google | Only speaks Google's own API. Has a home folder of its own in these chats, because a saved Google sign-in would win over the key |

Claude Code, Codex, Autohand Code and everything below Autohand Code except Aider keep their **Sign in** button; the key is an extra (`packages/shared/src/harness-key-recipes.ts`). Cursor, Devin, Auggie, Kiro, Perch, Jouzu and Antigravity only run on their own account, and fx is untested, so they take no key.

The others have no **Sign in** button and need a provider, also when you signed in to them in a terminal before. Their manifests set `requiresVendorLogin` without built-in `models` (`runsOnKeysOnly`); when `authState` is `unknown`, the check reports `auth_required` with `endpointOnly`. (Claude Code and Codex also set `requiresVendorLogin: true`, but keep their Sign in button because they declare built-in `models`.) Subagents that inherit the chat's harness don't get its provider, so they can't run on these yet, the same as Claude Code with only a key.

The key is only ever in the environment of that one process. Some harnesses also need a settings file; it is in `harness-settings` next to the profile's database and holds the address and the model, never the key.
- **Staged Edits:** Provider and endpoint forms use a floating `StickyActionBar` save bar with an unsaved-changes leave guard (`Discard` / `Stay` / `Save & Continue`).
- **Plan Usage Tracking:** View remaining quota and usage meters for supported subscription accounts (including ChatGPT, Google Antigravity, and GitHub Copilot) directly in the workspace.

---

## Prompt-Cache Governance

Long coding sessions can become expensive and slow if history mutations invalidate server-side prompt caches. Usagii ships **20 built-in per-provider cache policies** in `packages/shared/src/providers.ts` (`BUILTIN_CACHE_POLICIES`), summarized by family below:

| Provider Family | Default TTL | Extended TTL | Notes |
| :--- | :--- | :--- | :--- |
| **Anthropic** (API, Bedrock, Claude) | `4m 15s` | `55m` | Explicit `cache_control`; cache-sensitive (defers mid-window pruning) |
| **OpenAI** (API, ChatGPT) | `25m` | `11h` | Cache-sensitive |
| **Google Gemini / Vertex** | `45m` | — | Explicit cache control; cache-sensitive |
| **DeepSeek** | `12h` | — | Cache-sensitive |
| **OpenRouter** | `8m` | — | Sticky routing required to hit the same cache shard |
| **Local (Ollama, LM Studio)** | `0ms` | — | No remote cache window |

These policies inform the **Handoff Compiler**, **Background Compactor**, and **Durable Chat Service** so Usagii preserves prefix stability during active cache windows.
