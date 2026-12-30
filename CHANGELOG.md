# Changelog

What changed for people who use Usagii. The app shows these notes in Settings, and they become the text of the GitHub
release. How to write them: [docs/RELEASING.md](./docs/RELEASING.md#release-notes).

## Unreleased

### Better

- **Calmer session list.** Long lists show 6 sessions and a Show more button; change the number in Session settings.
  Projects, folders and groups are easy to tell apart, and the status sits under the time. Search now slides open and
  closed, and the list fades at the top as you scroll.
- **Point at a session to learn more.** A card shows its full name, last reply, branch and pull requests, or what it is
  waiting for.
- **New session in a folder.** Point at a folder and press +. The session stays in that folder.
- **Icons and colors for projects.** Every project starts with its own random color. Choose another color or icon in the
  project's settings.
- **Cleaner Project card.** The card beside the chat shows the project's own icon and color, with the branch right under
  its name.
- **See where you are in a chat.** The dots at the left edge are now slim lines. The long bright one is the message on
  screen.
- **General.** Sessions without a project now sit under General instead of Chat.
- **Steady renaming.** Renaming a session, folder or group no longer makes the row jump.
- **More in the menus.** Open a session in a split pane. Edit a project, open its folder in Explorer, copy its path, or
  mark or archive all its sessions at once.

## 0.1.0 - 2026-12-29

### New

- **Crush.** Install and chat with Charm's coding agent. It uses the providers set up in Crush, or a key you added in
  Usagii.
- **Step Code.** Chat with StepFun's coding agent, with its own sign-in or a key you added in Usagii. Set up in
  Settings runs StepFun's installer, whose Windows version is a beta.
- **Nineteen more providers.** Add a key for Fireworks AI, Vercel AI Gateway, Vercel Token Pass, Perplexity, Zhipu AI,
  Charm Hyper, NanoGPT, OrcaRouter, FastRouter, ZDR Router, InferX, Herogpu, SubQ, Wafer, Tencent's TokenHub, Token
  Plan and Coding Plan, or Xiaomi's Token Plan in China or Singapore.
- **More clouds and model hosts.** Add a key for NVIDIA, Hugging Face, DeepInfra, DigitalOcean, Modal, Ollama Cloud,
  Baidu Qianfan, Runware, Neuralwatt, LongCat, CoralBricks, MartLLM, Jatevo, Agnes AI or AgentRouter.
- **Alibaba and StepFun by country.** Alibaba Qwen also works with keys from China, the US and Hong Kong, and its Coding
  Plan, StepFun and StepFun's Step Plan each have an international and a China entry.
- **Azure, Databricks, Cloudflare AI Gateway, Amazon Bedrock and Google Vertex AI.** Use them in OpenCode. It connects to
  them and asks for your account details in the terminal.

### Better

- **New History & Blame.** Open a commit in place to read its message, files and diffs. Blame groups lines by who last
  changed them, and a slider takes you through the file's older versions. Long histories load as you scroll.
- **Tidier Git card.** The Inspector's commit list matches History & Blame, and a click opens that commit there.
  In both, a branch shows as a small icon; point at it for the name.

### Fixed

- **Syntax colours are back.** Code in diffs, chat and blame could show as plain text.

## 0.1.0-beta.3 - 2026-12-27

### New

- **See long-running commands.** Commands an agent runs for more than 10 seconds show in the chat's title bar, with their latest output and a Stop button.
- **Jouzu.** Install and chat with Shisa AI's coding agent. It never asks before it acts, so it needs full access.
- **Nine more providers.** Add a key for Shisa AI, NaraRouter, CCode, APMix, Deeprelay, UnoRouter, AnyRouter, Deploy or
  Entrim.
- **Sessions by date.** Explorer Settings has a By date view that lists sessions from every project under Today, Yesterday and earlier.
- **A new tab page.** Search for a view or type an address to open it in the browser.
- **Every provider has its logo.** Token Harbor, OpenKodo and Experiential Labs no longer show a plug.

### Better

- **Approvals stay in reach.** A request you have scrolled past waits on top of the composer until you answer it.
- **Fewer repeated approvals.** Starting a subagent, a question from the agent and reading a file ask at most once.
- **Errors where you type.** A message that could not be sent says why on the composer, with a button to dismiss it.
- **Chat settings together.** Chat width and chat text size moved from Appearance to General.
- **Where you left off, in the chat.** The recap is now a line after the last message, with how long ago it was, the next step and your changed files.
- **Tidier sessions list.** Search is a button in the header, Sort by moved to Explorer Settings, and drafts have an italic title and a pencil.
- **Tabs that fill the bar.** Tabs share the width evenly and shorten long titles.
- **MCP servers in more harnesses.** Harnesses that only read MCP servers from a config file can use yours too.

### Fixed

- **Context ring.** Before the first reply it uses the size of the model you picked.
- **Approvals and switching chats.** Answering a request and opening another chat no longer brings you back to the first one.

## 0.1.0-beta.2 - 2026-12-26

### New

- **Unsent session drafts.** Typing or attaching something in a new session keeps it as a Draft at the top of its project (or the Workspace) in the sessions list, saved across restarts until you send or erase it.
- **More coding harnesses.** Install and chat with over 25 additional ACP harnesses, including Muse Code, MiMo Code, Perch AI, Command Code, Junie, GLM Agent, MiniMax Code, GitLab Duo, DeepAgents, and fx.
- **Harnesses inside WSL.** Projects in WSL use the distro's own harnesses, with install, sign-in, plans, MCP servers, subagents, and separate accounts per profile.
- **Provider keys for new harnesses.** Configure the newly added harnesses directly with provider API keys, plus OpenAI, xAI, and Mistral key support in OpenCode.
- **Your keys in more harnesses.** Pi, Goose, Cline, Copilot CLI, Gemini CLI, Codex and 12 more can use a key from Settings > Providers. Signing in still works as before.
- **More providers and API formats.** Add Moonshot AI, Kimi Coding Plan or Alibaba Qwen, and choose the API format of a custom endpoint.
- **Set up Kiro in one click.** Settings installs Kiro and opens its sign-in, then shows its version and whether you are signed in.
- **See what fills the context.** Click the ring in the composer for a breakdown of system prompt, tools, files and messages, with Compact right there.

### Better

- **Thinking and tool calls stay in order.** When a turn switches between thinking and tool calls, the earlier block seals and a new one opens below so the timeline stays chronological.
- **Browse harnesses as cards.** Browsing harnesses now uses the same card layout as Model providers, with one-click website, install, and sign-in actions.
- **Cleaner typography.** Labels, times, counts, and sizes use the standard interface font, keeping monospace strictly for code.
- **Easier-to-read notices.** Notices are wider and show up to three lines. A ring counts down the time left and pauses while you point at it.
- **Livelier tabs and thinking.** Tabs slide in and out when you open or close them, and a small moving label shows that the model is thinking.
- **Hints for slash commands.** The `/` menu and the composer show what a command expects, like `/review:pr <number> [focus]`.
- **A clearer effort slider.** Click or drag anywhere on it. It shows Auto until you pick a level, and one click goes back.
- **Calmer chat and composer.** Your messages sit in bubbles, the composer starts small and grows as you type, and chat colors follow your theme.

### Fixed

- **Attachment preview fade.** File previews now re-measure their fade edge when resized.
- **Harness versions and sign-in.** MiniMax and DeepAgents versions are read accurately, and new harnesses run their real sign-in commands and ask before running tools.
- **Codex and Chat Completions.** Codex is no longer offered for endpoints it cannot use. Endpoints used only in Codex switch to the Responses format by themselves.
- **Smooth calculator sliders.** Sliders in a chat calculator no longer lag while you drag them.

## 0.1.0-beta.1 - 2026-12-25

### New

- **Profiles.** Keep separate workspaces with their own sessions, projects, browser cookies and sign-ins. Share settings, projects or a project's sessions across profiles when you want to, or keep them to one profile.
- **Annotate live pages.** Pick an element, drag an area or draw on the built-in browser to send a highlighted screenshot and DOM targets straight to the composer.
- **Updates inside the app.** Usagii finds, downloads and installs new versions by itself, or asks you first.
- **Import from other agents.** Bring in your projects and chats from Claude Code, Codex, OpenCode, Antigravity, Copilot, DeepSeek Harness, CodeBuddy and Pi. Open the Add project menu to start.
- **Attach pull requests and issues.** Open the + menu in a message, search or paste a link, and the agent gets the description, changes, comments and failed checks. Click a chip to choose what goes along.
- **An About page.** Your version, what it runs on, and a quick way to report a problem.
- **Sessions name themselves.** A new session gets its name from your first message, on your device. Names you choose stay.
- **Copied an error?** Come back to Usagii and attach it with one click, together with the code it points to.
- **Where you left off.** After a break, a session shows what you last did, what changed and the next step.

### Better

- **Profiles settings & polish.** Give each profile its own image, see an Active badge on the open profile, and use updated interactive cards in Settings.
- **Clearer agents and permissions.** Built-in agents are now **Build** and **Ask**, with expanded permission levels (`always`, `ask`, `risky`, `full`).
- Updates & Backup has a new look, with your backups on a calendar strip.
- The Skills page tells you when you have more automatic skills than agents are told about.
- **Look inside a chip before you send.** Click a file or other context chip in your message for its size, hidden secrets and first lines.
- While the agent works, the send button tells you which key queues your message and which steers.
- **See why a check failed.** The result of your check command now sits under the reply it belongs to. Click it for the output.

### Fixed

- **Side panels follow the open chat.** Files, Git and the project panel now switch to the project or worktree of the chat you open.
- **Composer tags & session naming.** Composer mention tags now show readable names instead of raw IDs, and threads are consistently called sessions.
- **Browser split-pane resizing.** The built-in browser stays visible and in place while you resize a split pane.
- **Custom harnesses after restart.** A custom ACP harness stays available in the model picker after restarting Usagii.
- **OpenCode sign-in check.** Checking OpenCode sign-in status no longer starts its background service.
- The sidebar now shows all your chats. Before, only the 64 newest ones appeared.
