# Verification, Ratchets & PR Workflow

## Testing & Verification Loop

- Run targeted tests: `bun test ./path/to/file.test.ts` (avoid bare `bun test` during iteration).
- Name any test file that touches the DOM `*.test.tsx` so it runs in the isolated DOM lane (`--isolate`).
- Format and lint touched files: `bunx biome check --write <files>`.
- Type-check: `bunx tsc -b`.
- Run guardrail scripts (include leading `./` under Bun 1.5+ if `bun run` fails to resolve):
  - `bun ./scripts/check-ui-tokens.ts`
  - `bun ./scripts/check-motion-boundaries.ts`
  - `bun ./scripts/check-file-sizes.ts`
  - `bun ./scripts/check-boundaries.ts`
- File-size baseline ratchets only move down: after shrinking a baselined file, run `bun ./scripts/check-file-sizes.ts --update-ratchet`. Never exceed the 500-line cap on new or unbaselined files.
- Run `bun run verify` (plus `check:dead-code` / `knip` and `oxlint --type-aware` on Node >= 22.18.0) before marking a PR ready.

## Git & PR Workflow

- Always cut a topic branch from `dev` (`fix/<slug>`, `feat/<slug>`, `docs/<slug>`, `refactor/<slug>`, `chore/<slug>`, `test/<slug>`).
- Never push directly to `main` or `dev`.
- Target `dev` as the PR base branch and follow `.github/PULL_REQUEST_TEMPLATE.md`.
- Use `bun run version:bump` to update all 7 version files together.
- Update `docs/DESIGN_SYSTEM.md`, the relevant `docs/internals/*.md` file, and primitive TSDoc `@invariants` whenever behavior changes.
