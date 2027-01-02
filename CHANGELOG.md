# Changelog

What changed for people who use Usagii. The app shows these notes in Settings, and they become the text of the GitHub
release. How to write them: [docs/RELEASING.md](./docs/RELEASING.md#release-notes).

## Unreleased

### New

- **Direct Sign in with ChatGPT (OAuth).** Connect ChatGPT via OpenAI's official open-source dynamic-registration PKCE flow without installing Codex first, with model list discovery over `providers.oauth.models`.
- **Grok subscriptions in OpenCode.** Added `opencode` (`opencode auth login xai`) as an official partner harness for Grok subscriptions.
- **Custom ACP sign-in settings.** Custom ACP harnesses can configure optional login commands, non-interactive status args, and advertised ACP `authenticate` actions with pending/error feedback.

### Fixed

- **Provider login status stays accurate.** Auth probes for Perch, Devin, Auggie, Grok Build, Codex, and custom harnesses fail closed (`unknown` stays signed out with sign-in available); window focus re-probes once after terminal sign-in commands; and OAuth cancel, reauth, and refresh errors no longer leave stale or stuck states.

## 0.1.1 - 2027-01-01

### Better

- **Long chats do less work.** A long list of thoughts and tool calls builds only the rows on screen and
  adds the rest as you scroll. A large thought mounts its markdown one screen at a time, and a finished
  reply is no longer copied on every tick.
- **Pictures open in a zoom window.** A sent picture shows as a square beside its message and opens when
  clicked. Typed `[image: …]` markers stay plain text.
- **The composer floats over the chat.** The message box sits on a denser glass surface, with the jump
  button at the right above it.

### Fixed

- **Steers stay visible.** A message sent while the agent works sits between the work before and after it,
  and survives a reload.
- **Tool rows name their target.** Read, search, edit and browser rows say which file, pattern, page or
  command they act on, and search has a list icon.
- **The session list stays calm.** It no longer rebuilds every second while a turn runs.
- **Skills and comparisons are clearer.** Skills tell the agent to check for a match before starting, and
  frontier and guided models may draw a card, table or chart for a comparison.

## 0.1.0 - 2027-01-01

### New

- **Run a command from the message box.** Start a message with `!`: `!bun test` runs in the terminal below the chat, and
  nothing goes to the agent. The box shows which terminal and folder that is, and warns when a file name can't be used
  safely there. A `!` alone opens the terminal. This replaces `/sh`.
- **Snippets.** Save a text you often use as a file in `.usagii/snippets`, in a project or your home folder, and type `#`
  and its name to put it into a message. `{{places}}` in it are filled in one after the other with Tab.
- **Commands can do more.** A command file can attach files with `@`, use skills and snippets, and run shell commands,
  written as a `!` with the command in backticks right after it. Before a project's command runs anything, you see
  what it is and which file it comes from, and decide.
- **Separate windows.** Move a tab or a whole pane into its own window, with its running shells, drafts and scroll
  position. Close the window to bring it back. Browser tabs stay in the main window for now.
- **Rewind you can undo.** Take back only the files or the conversation too, and undo it until the next message in that
  folder. Where Usagii can take a Git snapshot, that includes changes made by commands. Elsewhere it covers the files
  the agent edited with its own tools.
- **Context Items.** View Items in the context card lists what fills the chat's context, by type with the largest
  first, or by prompt. Open one to see how it starts or to go to its message. × removes it, and Undo brings it back.
- **Chat lookup for agents.** After a summary or a switch of agents, an agent can search earlier parts of its own chat.
  Hide It in Context Items keeps a removed item out of it.
- **See when an agent controls your computer.** A small pill names the app it is using and has a Stop button. You can
  also stop it from the tray, and change the shortcut in Keybindings.
- **Devices in the browser's bar.** Pick phones, tablets and desktops in the bar and star your favourites. Drag the edges
  of the page to try other sizes.
- **Crush.** Install and chat with Charm's coding agent. It uses the providers set up in Crush, or a key you added in
  Usagii.
- **Step Code.** Chat with StepFun's coding agent, with its own sign-in or a key you added in Usagii. Set up in
  Settings runs StepFun's installer, whose Windows version is a beta.
- **Typo.** Install and chat with Freepi's coding agent, with its own sign-in or a key you added in Usagii. Its page says
  what Freepi may do with chats that use Freepi's own models.
- **Blackbox CLI.** Install and chat with Blackbox AI's coding agent, with its own setup or a key you added in Usagii.
- **Aider.** Set up and chat with Aider on a key you added in Usagii, in chats with full access.
- **Set up Hermes from Usagii.** Set up in Settings runs Hermes's own installer and opens its setup.
- **Nineteen more providers.** Add a key for Fireworks AI, Vercel AI Gateway, Vercel Token Pass, Perplexity, Zhipu AI,
  Charm Hyper, NanoGPT, OrcaRouter, FastRouter, ZDR Router, InferX, Herogpu, SubQ, Wafer, Tencent's TokenHub, Token
  Plan and Coding Plan, or Xiaomi's Token Plan in China or Singapore.
- **More clouds and model hosts.** Add a key for NVIDIA, Hugging Face, DeepInfra, DigitalOcean, Modal, Ollama Cloud,
  Baidu Qianfan, Runware, Neuralwatt, LongCat, CoralBricks, MartLLM, Jatevo, Agnes AI or AgentRouter.
- **Alibaba and StepFun by country.** Alibaba Qwen also works with keys from China, the US and Hong Kong, and its Coding
  Plan, StepFun and StepFun's Step Plan each have an international and a China entry.
- **RouterPlus, OpenDesign, Synthetic, Numes and Kilo Pass.** Add a key for any of them. A Kilo Pass works through Kilo Gateway.
- **Keys from the makers of coding agents.** Add a key for ClinePass, Command Code, OpenCode Zen, Xiaomi MiMo or Nous
  Portal and use it in other agents too. WorkBuddy keys work in CodeBuddy, and Factory, Amp, Qoder and Junie keys in
  their own agent.
- **242 more providers.** Add a key for Together AI, Cerebras, SambaNova, Cohere, Venice, Nebius, Scaleway and many others
  that models.dev lists. Usagii hasn't tried them, so check who runs a service before you give it a key.
- **Model lists that stay up to date.** Usagii reads the models of every connected provider when it starts and every six
  hours. If a provider sends no list, it uses the public one of models.dev. Custom endpoints are asked at all the usual
  addresses, such as `/models` and `/v1/models`.
- **Find a provider by any name.** Search for Claude, ChatGPT, 通义千问, 豆包 or 月之暗面, and the right provider comes up.
- **Kiro, Devin, Augment Code and Perch AI.** They are in the provider list too, with a Sign in button that opens their own
  sign-in.
- **Azure, Databricks, Cloudflare AI Gateway, Amazon Bedrock and Google Vertex AI.** Use them in OpenCode. It connects to
  them and asks for your account details in the terminal.

### Better

- **A much smaller line under each turn.** One line with the model and the buttons right after it; point at the model for
  the harness, effort and time. A turn that was stopped or failed now says so in the chat itself.
- **A calmer chat.** Thinking and tool calls share one block until the agent writes to you, and its messages stand between
  those blocks. When it is done, the work folds into one line, such as "Worked for 4m 12s", and the buttons under the
  reply appear.
- **Commands read like a terminal.** A command and its output share one panel with a copy button. A step that failed has a
  yellow triangle, and its block says how many there were.
- **See who is working.** The model's name and logo stay above the message box while it works, wherever you scroll. The
  button back to the end of the chat sits at the right of the same line.
- **See what OpenCode's subagents do.** Their steps are listed under their own row in the chat. The Subagents box shows
  them too, with which agent and model each one is, its latest steps and what it found.
- **A calmer Subagents box.** Each subagent is one closed row with its own icon and colour. Click it to open it; it opens
  by itself when it needs your permission. Point at a failed step to read why it failed.
- **Skills have a name.** The chat says "Using grilling" instead of "skill". Open the row to read what the skill is for.
- **Remove any harness.** Every harness in Settings has a bin. Hold Remove to delete a custom one or a copy Usagii
  installed, and Undo it from the notice that follows. One you installed yourself only leaves the list. The program
  stays, and Browse puts it back.
- **More providers opens faster.** The full list no longer stalls the window when it opens. It has a card of its own in
  Add provider, and Ollama and LM Studio are in there or under Local.
- **One sign for each thing.** `@` attaches files, changes, terminal output, agents and sessions, `$` skills and `#`
  snippets. Put a `\` in front to type a sign as plain text. Older chats and drafts still open.
- **A clearer `@` menu.** Files, changes, running things, agents and sessions each have a tab, and All shows the best
  matches first. Type `@file` or `@agents` to see only those. Only the list scrolls, and resting on a file shows its
  whole path.
- **Faster `$` and `@` menus.** Skills are found several times faster, and typing no longer redraws the whole list. A
  skill that several apps keep their own version of is listed once.
- **Agents can look up all of an older message.** They can read on to the end of a long one, and a search shows the part
  that matches. Harnesses that take no tools from Usagii, such as Aider and Devin, now have the lookup too, as the
  command `usagii-lookup`.
- **Go back to a harness later.** Going back continues the harness's own session for as long as the provider probably
  still has it cached: about 25 minutes with OpenAI and hours with DeepSeek, and never less than the 10 minutes it was.
- **Handoffs list what they leave out.** When a chat doesn't fit in a Summary or Full history, the next harness gets a
  short list of your earlier messages, so it knows what it can look up.
- **Calmer session list.** Long lists show 6 sessions and a Show more button; change the number in Session settings.
  Projects, folders and groups are easy to tell apart, and the status sits under the time. Search now slides open and
  closed, and the list fades at the top as you scroll.
- **Point at a session to learn more.** A card shows its full name, last reply, branch and pull requests, or what it is
  waiting for.
- **New session in a folder.** Point at a folder and press +. The session stays in that folder. Sessions without a
  project now sit under General instead of Chat.
- **Icons and colors for projects.** Every project starts with its own random color. Choose another color or icon in the
  project's settings.
- **Cleaner Project card.** The card beside the chat shows the project's own icon and color, with the branch right under
  its name.
- **See where you are in a chat.** The dots at the left edge are now slim lines. The long bright one is the message on
  screen.
- **Smaller chat heading.** The heading takes less room, and the chat fades out under it as you scroll. Click the title to
  rename the session.
- **Easier on the eyes.** The main text in Usagi Dark is a little less bright. For thinner text, choose Light under Font
  weight in Appearance.
- **Clearer save errors.** When a setting cannot be saved, a short message says so and lets you retry.
- **Session Overview.** This is the new name of the panel beside the chat, and it slides open and closed. Its commit
  list matches History & Blame, and a click opens that commit there. A branch shows as a small icon; point at it for the
  name.
- **Calmer icon buttons.** Icons no longer grow when you point at them.
- **Folders just open and close.** Double-clicking a folder or group no longer renames it. Rename it from its menu; the
  row no longer jumps when you do.
- **More in the menus.** Open a session in a split pane. Edit a project, open its folder in Explorer, copy its path, or
  mark or archive all its sessions at once.
- **New History & Blame.** Open a commit in place to read its message, files and diffs. Blame groups lines by who last
  changed them, and a slider takes you through the file's older versions. Long histories load as you scroll.
- **Tab menu.** Right-click a tab to move it to the other pane or close all tabs. The active tab stands out more, and a
  button folds the pane.
- **Slash commands you can switch off.** Turn single commands off in Settings.
- **Tidier Changes page.** Stash and pop are in the menu next to the branch name.

### Fixed

- **Asking before your environment is read.** When Usagii asks only about risky commands, it now also asks before one that
  can print your environment variables, such as `gh api ... --jq env` or `gci env:`. They can hold tokens.
- **A subagent shows the model that did the work.** When a backup model took over, its card still named the role's own
  model.
- **Folding steps no longer makes the chat jump.** The line under a turn and "Where you left off" move along smoothly,
  and the dashed line stays visible.
- **OpenCode no longer stops while its subagents work.** When it left a subagent in the background, the turn ended and the
  subagent was cut off. Now the turn goes on until the subagents are done and the agent has answered.
- **Long turns are not cut off.** A turn was ended after 15 minutes, also while the agent was still working. Now it only
  ends when nothing happens for two minutes, and a running command or an open question holds that off.
- **Less lag while the agent thinks.** A long chat slowed down with every word that came in.
- **Sentences stay whole.** A tool call could cut a sentence in two. Older chats are put right when you open them.
- **Thinking scrolls along.** It follows the newest text until you scroll, and shows code blocks.
- **The hint in the message box comes back** when you delete all your text.
- **Reading GitHub doesn't ask any more.** With "Ask on risky actions", looking at a pull request, an issue or a check
  with `gh` runs by itself. Merging, creating and commenting still ask.
- **Steer reaches the agent.** A message sent with Steer was shown in the chat, but the agent never got it. Now it gets the
  message after the step it is on, and carries on from there.
- **Backup models step in when a harness fails to start.** If a subagent's harness quits, needs a sign-in or reports an error
  before it has done anything, the next backup model gets the task. Before, the subagent just failed.
- **Stop all gets every dev server.** It missed one that was still starting for the first time. The list of dev servers
  now also says when some projects could not be checked.
- **Your changes to a model stay.** A model list that was already on its way could hide a model you had just changed.
- **`! npm test` no longer counts as passed.** With `!` in front, a check that failed could be shortened to "check passed"
  for the agent.
- **Rules see the command behind a name.** An agent could write the name of an allowed tool in front of a command and get
  past a rule that denies it. Now the command itself is checked too, and so is each line of a script in `bash -c`, with
  or without quotes.
- **A yes for the chat covers one command.** If you allowed a command for the whole chat, another one with the same title
  could run without asking. Now it asks. A yes to a tool shown only by its name still covers that tool, whatever it is
  given.
- **Read-only subagents follow your rules.** Explore, Review and Verify could read a file you had denied. Now they can't,
  and with Ask every time they ask before they read. Subagents you start with `/spawn:` follow your rules too.
- **A role that may not create files can't.** Turning off "Create or replace files" now also stops files the agent has
  Usagii write for it, even when the role may edit files.
- **Computer Use stays in its window.** Clicks and typing go only to the window you allowed, and nothing more happens
  after you stop it.
- **Subagents stay on the provider you picked.** If it is off or removed, they try their backup model instead of the
  agent's own sign-in.
- **Sign-in and API key are told apart.** When an agent offers a provider both ways, the model picker marks the API key
  one with "(API)".
- **Big model lists load.** Providers with more than 512 models, such as OpenRouter, NanoGPT and Vercel AI Gateway, could
  end up without any. A custom endpoint can have up to 4,096 models instead of 256. When a list can't be read, the
  provider's page now says so.
- **Only models you can use.** The model picker no longer lists models of a provider whose key isn't saved.
- **Syntax colours are back.** Code in diffs, chat and blame could show as plain text.
- **Keys work in every profile.** Outside the Default profile, Gemini CLI, Pi, Hermes, Grok Build, Crush, DeepSeek
  Harness and Step Code ignored the key you picked for a chat.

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
