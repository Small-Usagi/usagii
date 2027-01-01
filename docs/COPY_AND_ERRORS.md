# Copy, Vocabulary & Error Messages

Every label, badge, tooltip, and error message in Usagii should be understood on first read—without forcing the user to guess internal jargon, shorthand counts, or raw exit codes.

## Vocabulary & Labels

- **Always include the noun and context:** Avoid clipped shorthand that omits what is being counted or compared.
  - Avoid: `ahead 3`, `behind 2`, `dirty`, `stale`
  - Prefer: `3 commits ahead of main`, `2 commits behind origin/dev`, `Uncommitted changes`, `Out of date with main`
- **Avoid insider jargon in user-facing UI:** Do not surface internal RPC names, harness keys, or git shorthand in buttons, badges, pills, or tooltips.
- **Name the subject of counts and states:** When a badge or pill shows a number, state *what* is counted and *relative to what*.
- **Keep terminology consistent:** Use the same plain-language terms across UI copy, docs, code comments, and i18n catalogs.

## Error Messages

- **Always explain why:** Every user-facing error (`InlineAlert`, `TurnNotice`, toast, or empty-state failure) must state the plain-language reason the operation failed—and include a recovery step when known.
- **Never show bare exit codes alone:** Messages like `exit 1` or `Command failed (code 127)` tell the user nothing. Map common failures to readable causes (missing dependency, permission denied, network timeout, syntax/type check failure).
- **Keep raw logs out of the primary message:** Put stderr, stack traces, and full command output behind an expandable disclosure or optional detail view rather than dumping them inline.

## Pre-Ship Checklist

1. Could a first-time user misread any badge, pill, or status label without extra context?
2. Does every error state explain *why* it failed (not just *that* it failed or an exit code)?
3. Are raw logs and stack traces kept out of the primary message body (behind a disclosure if shown)?
4. Are labels and errors routed through the i18n catalog rather than hardcoded where localized copy applies?

> Agent rule copy: [`.agents/skills/usagii-ui-guidance/references/microcopy-and-errors.md`](../.agents/skills/usagii-ui-guidance/references/microcopy-and-errors.md).
