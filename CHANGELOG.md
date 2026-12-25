# Changelog

What changed for people who use Usagii. The app shows these notes in Settings, and they become the text of the GitHub
release. How to write them: [docs/RELEASING.md](./docs/RELEASING.md#release-notes).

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
