# Workspace & Workflows

Usagii is built for long desktop coding sessions where chat, diffs, terminals, and live previews need to stay side-by-side without clutter.

---

## 3-Pane Workspace Layout

Usagii enforces a calm, predictable layout cap:

- **Activity Rail (`56px`) & Thread Sidebar:** Switch projects/worktrees, filter/sort threads, and search across your local history using multilingual FTS5 search (`en`, `ja`, `zh-Hans`, `zh-Hant`).
- **Main Chat Canvas:** The primary elevated card holding your active conversation, thought trails, tool call accordions, inline approvals/questions, and composer.
- **Up to 2 Right Split Panes (`MAX_RIGHT_PANES = 2`):** Open at most two concurrent right panes (`1 Main Chat + up to 2 Right Panes = 3 Total Panes max`), side by side. Right-click a tab to move it to the left or right pane or to close all tabs of its pane; the collapse button folds one pane away with its tabs kept, and the titlebar panel button brings it back. Each pane has a shared closable tab bar (`+` menu to spawn views), drag-resizable gutters, an LRU keep-alive cache (`PANE_KEEP_ALIVE_MAX = 4`), and auto-collapses when its last tab closes.
  - Available split-pane views: **Browser**, **Browser Preview**, **Terminal**, **Side Chat**, **Subagent Side Chat**, **Git**, **Git History**, **File Explorer**, **Context Items**, **Compaction Summary**, and **New Tab** (clicking `+` opens a New Tab directly, and its launcher offers **Browser**, Terminal, Side Chat, Git, and Git History; the rest open contextually).
- **Bottom Drawer (`Ctrl+\``):** A vertical drag-resizable drawer (`140px` min height, `65%` max height) docked strictly inside the Main Chat column so it never cuts underneath right split panes. Hosts interactive PTY terminals (PowerShell 7, Windows PowerShell, Command Prompt, Git Bash and WSL). A message that starts with `!` runs there as a command.
- **Command Palette & Auto-Port Dev Server Pill:** Jump between sessions, panes, and actions from the command palette, and track auto-detected project dev servers directly from the workspace header pill.

---

## Sessions, Projects, Imports & Drafts

The sessions pane on the left files every session under its project, with groups for projects you work on together and folders inside a project.

- **Import Past Chats (8 Harnesses):** Bring in existing chat history from **Claude Code**, **OpenAI Codex**, **OpenCode**, **Google Antigravity**, **GitHub Copilot CLI**, **DeepSeek Harness**, **CodeBuddy Code**, and **Pi**. Readers open local chat files read-only (never touching credential files) and file imported sessions automatically under their matching projects.
- **A session stays in its project.** A session runs in its project's folder or worktree, so it never moves to another project. Move to and dragging only offer the folders of the session's own project, plus Move out of folder. A session under General (no project) has no Move to.
- **Auto Session Titles:** New sessions automatically generate a concise title locally from your first message; titles you rename yourself are always preserved.
- **Unsent messages are kept as drafts.** New session opens a blank chat for that project. As soon as you type or attach something, it shows at the top of that project (or of General) in the sessions list, with its title in italics and a pencil mark (Draft Session on hover), and you can have as many as you like. Click one to go on writing; erase everything and it leaves the list. Drafts are saved and are still there after a restart, except pictures that had not finished uploading. The branch and worktree picked under the composer are not saved with a draft. The session itself is only created when you send the first message, and it is bound to the project before its first turn runs.
- **Attaching a session.** Attach session as context, from another session's `•••` menu, adds it to the draft as a chip in line with your text, at the caret, like attached files, pull requests and pasted images. Remove a chip with Backspace or its X; undo brings it back. When you send, the attached session's transcript goes in front of your prompt. Reading it never starts that session's queued follow-ups.
- **Deleting and removing.** Delete session and Remove project sit last in their menus, in red. Delete session goes through on one click and shows a toast with Undo for a few seconds; closing the app meanwhile still deletes it. Remove project asks you to confirm in a dialog. A running session can't be deleted until you stop it. A deleted session leaves every list and search (it is kept in the event log as a `thread.deleted` event). Removing a project only forgets it in Usagii: its folder and files stay on disk, and its sessions move to General. Side chats never appear in the sessions list: they are ephemeral, deleted when their tab closes or is cleared, and Promote moves the conversation into Main.
- **Subagents under their session.** A session that spawned subagents shows a small pill with a robot and their count where its age would be. The list starts collapsed; click the pill to show the subagents under the session (each with its progress or status), and Usagii remembers which ones you left open. Click a subagent to open it in the Subagent Side Chat pane; for another session, Main switches to that session first.

---

## Durable Threads, Handoffs & Compaction

Every turn, thought segment, tool call, full tool output (inline up to 16 KiB, or stored as a content-addressed blob ref on disk), file diff, and approval is persisted in Usagii's local SQLite event journal.

- **Switching Harnesses Mid-Thread:** You can switch models or harnesses at any point in a thread. By default the next harness gets a **Summary**: the goal, plan, changed files and last messages, in under 2,000 tokens unless you pinned more than that, built on your PC from the journal without asking a model. Choose **Full history** when the exact wording matters; it sends the messages themselves in order, up to a limit. The newest are kept first, and long ones may be shortened. A smooth wave divider marks each harness switch in the timeline.
- **In-Place Compaction Summary:** Compaction dividers expand inline into a full-width panel showing who wrote the summary, the token delta, and quick actions to copy or open beside the chat. While compacting, the live row opens automatically as text streams in unless folded.
- **Model Persistence:** Selecting a model in the composer automatically persists it as the default for new sessions.
- **Per-Turn Controls:** Configure model, reasoning effort, and permissions (**Ask every time**, **Ask on writes**, **Ask on risky actions** or **Full access**) directly from the composer (`docs/specs/composer-model-effort-permissions.md`).
- **Single-Model Generative UI:** Streams 17 interactive block types (`Diagram`, `Table`, `Choice`, `Form`, `Tabs`, `KeyValueCard`, `Steps`, `StatusCards`, `ArchitectureStack`, `MetricBars`, `StatRow`, `Chart`, `InfoCardGrid`, `MediaCards`, `CodeSnippet`, `SecretInput`, and `PagedPrompt`) via RFC 6902 patches, automatically adapting to model capability tiers (`frontier-spec`, `guided-tools`, `markdown-only`).

---

## Daily-Driver Productivity Features

### Mid-Stream Queue & Steer

While an agent turn is actively streaming, you don't have to wait for it to finish to give follow-up instructions:

- **Queue (`queue`):** Buffers your follow-up message to run automatically as soon as the current turn completes.
- **Steer (`steer`):** Corrects the active run. As soon as the agent finishes the step it is on, it gets your message and carries on from there. A message with an attachment waits until the turn is done.
- Pending items appear as quiet dashed rows inside the top of the composer box, above where you type, where you can promote, edit, or cancel them.

### Checkpoint Code Rewind (`/rewind`)

Before each turn, Usagii saves how your files are: as a Git snapshot where it can take one, which includes changes made by commands, and elsewhere the files the agent edits with its own tools.

- Use **`/rewind`** in the composer or the **Rewind** action on a turn in the timeline, then choose **Files Only** or **Files + Conversation**. The second also takes back the messages, and the agent starts a new session.
- **Undo Rewind** puts everything back, until the next message in that folder.
- Rewind restores files safely using worktree-relative paths (rejecting absolute paths or `..` traversal) and reports restored, removed, and skipped file counts.

### Clipboard Error Chip & Session Recap

- **Clipboard Error Chip:** Copy a stack trace or compiler error from your terminal or browser; when you return to Usagii, a one-click chip offers to attach the error together with the source lines it points to.
- **Where You Left Off (Session Recap):** Returning to a session after a break displays a compact recap banner summarizing what you last did, what changed, and the next step.

### Built-In Markdown Editors for Repo Instructions

In **Settings**, edit project `AGENTS.md`, skills, custom slash commands, and agent/subagent instructions directly with built-in Markdown editors — no jumping back and forth to an external editor.

---

## Native Isolated Browser Preview & Agent Takeover

Usagii embeds native **WebView2** browser panes directly inside the Right Split host for previewing local dev servers or documentation without leaving the workspace:

- **Overlay & Modal Coordination:** Opening any `<ModalHost />` dialog automatically parks native WebView2 surfaces off-screen (streaming a live screencast onto a canvas under the modal backdrop, or falling back to a snapshot) so web content can never clip over application modals. Floating popovers (`<GlassPopover />`, `<Select />`) cut `SetWindowRgn` holes in the native view.
- **Agent Browser Tools, Takeover & Device Emulation:** Agents can inspect and use a page, change its size (`browser_set_viewport`) and fill in credentials, and you can take over at any time. This is on by default; turn it off with **Browser control** in **Settings > Browser**. Playwright is an extra you can add there, for browser tests and faked network responses.

---

## Workspace Profiles

Usagii supports isolated **Workspace Profiles** (`packages/shared/src/profiles.ts`) so you can keep work, client, and personal environments completely separate:

- **Hard Credential & State Isolation:** CLI logins (`cli_login`), API keys (`api_key`), MCP secrets (`mcp_secret`), WebView2 preview cookies (`webview2_cookies`), and usage ledgers (`usage_event`) are strictly profile-only and can never be assigned global scope.
- **Flexible Project & Settings Scope:** Projects, threads, and settings can live inside a single profile or be shared globally across profiles, with custom profile names, icons, and colors.

---

## Subagent Orchestration & Universal Hooks

Usagii supports parallel, role-based subagents (`Settings → Subagents`) and a **universal hook runner** (`packages/engine/src/orchestrator/agent-hook-runner.ts`) that works across every harness:

- **Universal Cross-Harness Hooks:** Lifecycle hooks (`onBeforeToolCall`, `onFileMutated`, `onTurnCompleted` with `block`, `auto-fix`, or `command` actions) are enforced by Usagii's engine at the tool/turn boundary — so imported and custom hooks work uniformly across **every** harness, even CLIs without native hook support.
- **On by Default & Concurrency:** Enabled by default (`enableSubagents: true`); turn it off with **Use subagents** in Settings > Subagents. Supports 1–4 concurrent workers.
- **Per-Role Switch:** Each role has its own **Use this role** switch (on by default). A switched-off role stays saved and editable, but the agent is refused (`profile_disabled`) if it asks for it and its `/spawn:<role>` command is hidden. With every role off, turns get no `spawn_subagent` tool.
- **Profiles & Roles:** Configure a role with its model, allowed canonical tools, sandbox/approval policy, custom instructions, and lifecycle hooks.
- **Backup models:** Give a role up to 4, in order. Each can use another harness and provider. Usagii skips a model it can't use, for example because its provider is turned off, and takes the next one. It does the same when a harness quits, needs a sign-in or reports an error before it has done anything. Once the harness has written something or used a tool, a failure ends the subagent, so no work is done twice. The main chat has no backup models; you switch there yourself.
- **Explicit Invocation:** Trigger a specific role directly from the composer with `/spawn:<role> <prompt>`.
- **Repo Agent & Hook Import:** Import agent definitions and hooks directly from `.usagii/agents` (canonical) as well as `.claude/agents`, `.opencode/agent`, `.gemini/agents`, and `.cursor/agents` with conflict previews.

---

## Accessibility, Themes & Localization

- **Built-In Themes:** Light (`usagii-warm-light`), Dark (`usagii-dark`), High Contrast, and Windows Forced Colors support, all verified against WCAG 2.1 AA contrast ratios (`packages/ui/test/contrast.test.ts`).
- **VS Code Theme Import:** Import VS Code JSONC themes in **Settings → Appearance**; Usagii maps theme colors to `--ura-*` tokens while keeping safety/error/focus tokens locked for accessibility.
- **Motion & Transparency:** Supports Reduce Motion and Reduce Transparency preferences.
- **Locales:** Full UI localization in **English (`en`)**, **Japanese (`ja`)**, **Simplified Chinese (`zh-Hans`)**, and **Traditional Chinese (`zh-Hant`)**.
