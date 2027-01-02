# Architecture Decision Records (ADRs)

Lightweight records of permanent architectural decisions and their trade-offs. For short-lived technical experiments, see [`docs/spikes/`](../spikes/README.md). For visual mock approvals, see [`docs/design/approvals.md`](../design/approvals.md).

## When to Add an ADR

Write a short ADR whenever making a durable choice that future contributors or agents might otherwise question or accidentally reverse:

- Changing process boundaries, IPC contracts, or platform requirements
- Adopting or replacing a core library, runtime, or styling primitive system
- Changing repo-wide verification gates or documentation structure

Use [`0000-template.md`](0000-template.md) and number new records sequentially (`0001-short-slug.md`, `0002-...`).

## Existing Decisions Captured Elsewhere

| Decision | Current Reference |
| :--- | :--- |
| Windows-only engine (`named pipes`, `git.exe`, `wsl.exe`, `ConPTY`) | [`ARCHITECTURE.md`](../../ARCHITECTURE.md), `.github/workflows/ci.yml` |
| Auth boundary (`OfficialBinaryRoute` vs. `DirectApiKeyRoute`) | [`HARNESSES_AND_PROVIDERS.md`](../HARNESSES_AND_PROVIDERS.md) |
| Abort, PTY, and WebView2 preview isolation verdicts | [`docs/spikes/`](../spikes/README.md) |
| Split subsystem docs under `docs/internals/` | [`docs/internals/README.md`](../internals/README.md) |
