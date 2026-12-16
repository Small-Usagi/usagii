# Security Policy

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, report vulnerabilities privately via **GitHub Security Advisories** ("Report a vulnerability" under the repository's **Security** tab).

Please include as much of the following as you can:

- A clear description of the vulnerability and its potential impact.
- Step-by-step reproduction instructions or a minimal proof of concept.
- Affected component(s) (e.g., `src-tauri`, `packages/engine`, `packages/shared`, `packages/ui`, IPC frame validation, WebView2 isolation, or credential handling).
- Relevant environment details (Windows version, WebView2 version, Bun/Rust versions).

We aim to acknowledge reports within 5 business days and coordinate a fix and disclosure timeline with you.

---

## Security Architecture Summary

Usagii is designed around strict process, credential, and UI isolation boundaries:

1. **Locked Auth Boundary (`OfficialBinaryRoute` vs. `DirectApiKeyRoute`):**
   - Consumer subscriptions are authenticated exclusively inside the official installed vendor CLI binary. Usagii never reads, scrapes, stores, or proxies vendor OAuth/session credentials, and harness `envAllowlist` rules explicitly reject secret-like environment variable names.
   - Direct API keys are collected through the native Win32 masked credential dialog (`CredUIPromptForWindowsCredentialsW` in `src-tauri/src/native_key_prompt.rs`), transmitted over a one-shot zeroized binary private pipe, and stored in the Windows Credential Manager (`keyring`). Key buffers are wiped with volatile writes (never optimized away), and the UTF-16 dialog output is decoded straight into a pre-sized byte buffer, so no intermediate `String` copy of the key is left in freed memory.
2. **No Secrets in IPC, SQLite, or Logs:**
   - Standard NDJSON IPC frames, the SQLite event journal, and telemetry/diagnostic surfaces are schema-checked (`packages/shared/src/`) to reject credential fields.
3. **Strict IPC Validation:**
   - The engine is the enforcing boundary: every IPC message it receives goes through the strict Zod schemas in `packages/shared/` (`decodeMessage`) before any handler runs. Unknown protocol versions, unknown message types and unknown keys are rejected.
   - The desktop shell checks only the envelope of what the WebView sends (`parse_envelope` in `src-tauri/src/protocol.rs`: protocol version, message id, known message type, object payload) and refuses message types the WebView may never send. It does not check payloads.
   - `validate_durable_request` in `src-tauri/src/protocol.rs` mirrors part of the payload contract in Rust for the protocol contract tests. It is not run on live messages.
4. **WebView2 & Content Security Policy:**
   - The Tauri main window enforces a strict CSP (`default-src 'self' ipc: http://ipc.localhost`) with locally bundled fonts (`@fontsource/inter`, `@fontsource/jetbrains-mono`) and icons.
   - Preview broker attach nonces (`random_nonce` in `src-tauri/src/preview_tabs.rs`) are 128 bits from the OS CSPRNG (`getrandom`), never derived from the process id, a counter, the clock or hash seeds.
   - Embedded browser preview panes run in isolated WebView2 surfaces and coordinate with `<ModalHost />` and `<GlassPopover />` so untrusted web content cannot spoof or clickjack application dialogs.
5. **Workspace Path Traversal Protection:**
   - Rewind, file explorer and preview (`explorer.list` / `explorer.read`), Git (`git.diff` / `git.log` / `git.blame` / `git.hunk.apply`), and external-app launch (`workspace.openExternal`) frames carry only worktree-relative paths: the engine's strict `decodeMessage` (`hasWorktreeRelativeShape` in `packages/shared/src/worktree-path.ts`) rejects absolute and UNC paths, drive prefixes, NUL bytes, and `..` traversal before any handler runs. `is_relative_worktree_path` in `src-tauri/src/protocol.rs` mirrors the rule for the Rust protocol contract tests; the shell's send path checks only the envelope and forbidden message types, so the engine is the enforcing boundary.
   - Explorer reads and external-app launches additionally resolve the path and require it to stay inside the worktree (`resolveContainedPath`, which also follows links). Git paths are not resolved this way: after the same wire validation they are passed to Git after `--` (never as options), and Git itself refuses paths outside the repository.
   - URLs opened in the system browser from a preview pane must be `http`/`https` with a host, and only the parser's normalized form (whitespace and control characters stripped, quotes percent-encoded) is handed to the shell opener.
6. **No General File Read from the WebView:**
   - The shell ships no `tauri-plugin-fs`, no asset protocol and no `fs:` capability. The one native file reader is `read_picked_file` (`src-tauri/src/attachment_picker.rs`, used by the composer's Attach file), and it is reachable from the main webview only. It reads only a file whose canonical path was returned by the shell's own `pick_attachment_file` dialog, so the user chose it, and only png / jpg / jpeg / webp / gif, judged on the resolved path so a renamed symlink cannot reach another file. The shell opens the picked file as soon as the dialog returns and keeps that open handle with the pick record, so the read is bound to the file the user chose: the pathname is never reopened, and renaming, replacing or relinking it afterwards cannot redirect the read to another file. Each pick can be read once, and at most 8 unread picks (and so at most 8 open handles) are kept. The shell checks on that handle that it is a regular file of at most 16 MiB, then reads from it through a bounded reader. Refusals are bare codes (`not_picked`, `unsupported_type`, `not_a_file`, `too_large`, `read_failed`) and never carry the path or OS error text.

---

<!-- coderabbit-ai-generated:v1 -->

<!-- coderabbit-ai-generated-section:v1:c9aff51067c335f477e251f62f713e88caa4d6f26aa366e2848caca640786247 -->

## GenUI credential entry

`SecretInput` opens the native masked credential dialog from the main window. The entered value never reaches the WebView: the native host stages it through the owner-only binary credential pipe. The dialog returns an unguessable, single-use reference, which ordinary interaction IPC carries as `inputRef`. Unused references expire after 60 seconds. The engine strips the reference from journal and model context and does not save these credentials in Windows Credential Manager.

## Supported Versions

<!-- /coderabbit-ai-generated:v1 -->

Usagii is currently in pre-1.0 development (`0.1.x`). Security fixes are applied directly to the default branch.
