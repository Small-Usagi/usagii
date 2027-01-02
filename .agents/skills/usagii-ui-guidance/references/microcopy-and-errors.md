# Microcopy, Vocabulary, and Error Messages

Write UI copy, status labels, tooltips, and error messages so a user understands what happened and what something means immediately—without guessing internal jargon or reading raw logs.

## Unambiguous Vocabulary and Labels

- **Never use clipped, cryptic shorthand:** Always include the noun and context when a label could be ambiguous.
  - Bad: `ahead 3`, `behind 2`, `dirty`, `stale`
  - Good: `3 commits ahead of main`, `2 commits behind origin/dev`, `Uncommitted changes`, `Out of date with main`
- **Avoid insider jargon in user-facing surfaces:** Labels, buttons, status pills, badges, and tooltips should read plainly without requiring knowledge of git internals, RPC names, or harness terminology.
- **Name the subject of counts and states:** If a badge shows a number, make it clear *what* is being counted and *relative to what*.

## Error Messages Must Explain Why

- **Always state the reason:** Every user-facing error message or `InlineAlert` / `TurnNotice` must explain **why** the operation failed in plain language—and suggest the next step or recovery action when known.
- **Never show bare exit codes alone:** Messages like `exit 1` or `Command failed (code 127)` tell the user nothing. Translate common failures into readable explanations (for example: missing dependency, permission denied, network timeout, syntax/type check failure).
- **Never dump raw error logs into the primary message:** Summarize the root cause cleanly at the top level. If raw stderr, stack traces, or full command output are useful for debugging, place them behind an expandable disclosure or optional detail view.

## Review Checklist

Before shipping UI text or error handling:

1. Could a first-time user misunderstand any badge, pill, or status label without context?
2. Does every error state explain *why* it failed (not just *that* it failed or an exit code)?
3. Are raw logs and stack traces kept out of the primary message body (behind a disclosure if shown)?
4. Are identifiers, docs, and code comments using the same unambiguous terms as the UI?
