---
name: usagii-change-discipline
description: Enforces Usagii's architecture boundaries, Solid 2.0 reactivity rules, ES2022/ES2023 WebView2 compatibility, test lanes, verification scripts, file-size ratchets, and git PR workflow. Use when writing, refactoring, testing, reviewing, or opening PRs for code in the Usagii repository.
---
# Usagii Change Discipline

Use this skill when making, verifying, or reviewing code changes in `UsagiiAI/usagii`.

Read only the reference file that matches your task:

- **Solid 2.0 APIs, layer boundaries, ES target:** [references/solid-2-rules.md](./references/solid-2-rules.md)
- **Tests, linters, guardrails, file-size ratchets, PR workflow:** [references/verification-and-ratchets.md](./references/verification-and-ratchets.md)
- **Virtualizer, smooth scroll, and auto-pin state:** [references/smooth-scroll-invariants.md](./references/smooth-scroll-invariants.md)

## Quick Checks

- Keep `packages/ui/src/primitives/*` domain-free: zero imports from `features/*`, `adapters/*`, or domain schemas.
- Cut topic branches from `dev` and target `dev` in PRs; never push directly to `main` or `dev`.
- Run targeted checks before finishing, and report anything blocked by environment versions explicitly.
