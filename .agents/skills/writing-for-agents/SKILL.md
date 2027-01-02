---
name: writing-for-agents
description: Guidelines for keeping AGENTS.md, .agents/skills/, and docs/internals/ concise, scannable, and maintainable for coding agents. Use when creating or updating repository docs, agent instructions, or skills.
---
# Writing for Agents

Keep repository instructions lean so agents spend context on code instead of boilerplate.

## Principles

1. **Thin router at the root:** `AGENTS.md` points to the right skill or subsystem doc. Do not duplicate full specs inline.
2. **Progressive disclosure:** Keep every `SKILL.md` short (routing + quick checks) and move deep invariants into `references/*.md`.
3. **One canonical source:** Store shared repo skills under `.agents/skills/` and keep `docs/internals/` split by subsystem rather than one monolith.
4. **Enforce mechanically:** If a linter, type-check, or test already enforces a rule, state only the one-line invariant and why it exists.
5. **Update in the same PR:** When behavior changes, fix the stale sentence in the nearest doc or TSDoc in the same change.
