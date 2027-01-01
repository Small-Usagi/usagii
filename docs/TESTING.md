# Testing & Verification Guide

How Usagii splits its test suites, runs guardrails, and handles common UI test quirks.

## Test Lanes

| Command | Scope | Isolation | Notes |
| :--- | :--- | :--- | :--- |
| `bun run test:core` | `packages/engine`, `packages/shared`, `tests`, `scripts` | `--no-isolate` | Windows-only for engine named pipes, git.exe, wsl.exe, and ConPTY |
| `bun run test:ui:logic` | `packages/ui` `*.test.ts` | `--no-isolate` | Pure logic tests; fast shared process |
| `bun run test:ui:dom` | `packages/ui` `*.test.tsx` | `--isolate` | Per-file isolated `happy-dom` globals |
| `bun run test:ui` | `test:ui:logic` + `test:ui:dom` | Mixed | Run on Linux/macOS/Windows |
| `bun run test:integration` | `*.integration.test` | `--isolate` | Windows-only; gates `dev` → `main` |

- **Any test that touches the DOM must be named `*.test.tsx`** so `scripts/test-ui.ts` runs it in the isolated `dom` lane.
- Run a single targeted test file during iteration: `bun test ./packages/ui/test/<file>.test.tsx`.

## Full Verification Gate

`bun run verify:ci` runs the Linux-safe CI checks:

1. `bun run check:ui-tokens` — palette/raw-literal guardrails
2. `bun run check:motion-boundaries` — `motion/mini` import boundary
3. `bun run check:file-sizes` — 500-line cap & downward-only baseline ratchet
4. `bun run check:boundaries` — layer & feature import boundaries
5. `bun run check:dead-code` (`knip`) — requires **Node ≥ 22.18.0**
6. `oxlint --type-aware` — requires **Node ≥ 22.18.0**
7. `bunx biome check .` — formatting & lint
8. `tsc -b` — project-wide TypeScript build check
9. `bun run test:ui` — UI logic & DOM test suites

Under Bun 1.5+, include a leading `./` (`bun ./scripts/check-ui-tokens.ts`) if `bun run` fails to resolve a script path.

## Common Gotchas

- **`happy-dom` selector matching:** Avoid CSS `:is(...)` selectors for `pointer-events` rules asserted by DOM tests; `happy-dom` may fail to match `:is(...)`. Use explicit separate selectors instead.
- **Solid `STRICT_READ_UNTRACKED` warnings:** Reading a reactive signal directly in an effect callback or untracked `<Show>` condition logs a diagnostic warning. Move reactive reads into a tracking scope (JSX, a memo, or split `createEffect(compute, apply)`).
- **File-size baseline ratchets:** Baselines in `scripts/file-size-baseline.json` only move down. After shrinking a baselined file, run `bun ./scripts/check-file-sizes.ts --update-ratchet`.
- **Unreachable Node version checks:** If working on Node < 22.18.0, `knip` and `oxlint --type-aware` cannot run locally; note that explicitly and let GitHub Actions verify them.
