---
name: usagii-ui-guidance
description: Applies Usagii's visual design system, Palette A (Usagi Alabaster & Honey) tokens, borderless container grammar, radius and concentric corner rules, typography, hybrid motion springs, frosted glass / anti-backdrop-filter-root invariants, and chat surface layout rules. Use when designing, reviewing, styling, or updating UI components, CSS, modals, popovers, pills, icons, or animations in Usagii (packages/ui).
---
# Usagii UI Guidance

Use this skill when building, reviewing, or debugging UI components and stylesheets in `packages/ui`.

Read only the reference file that matches your task:

- **Tokens, colors, borders, icons, radii, concentric corners, typography:** [references/tokens-and-radii.md](./references/tokens-and-radii.md)
- **Motion springs, glass bloom, `backdrop-filter` invariants, reduced motion:** [references/motion-and-glass.md](./references/motion-and-glass.md)
- **Chat pane surfaces (thinking pill, jump button, work groups, turn footer):** [references/chat-surfaces.md](./references/chat-surfaces.md)

## Quick Checks

- Check `packages/ui/src/dev/kit/` and `packages/ui/src/primitives/*` first; seek user approval before introducing a new primitive or shared component.
- Never hardcode hex/RGB colors, raw `px`/`rem` in `.tsx`, or arbitrary Tailwind brackets (`[...]`).
- Keep `backdrop-filter` static, always paired with `-webkit-backdrop-filter`, and never nested inside a Chromium backdrop-filter root.
- Defer heavy UI subtrees (collapsed cards, hidden panes, offscreen rows) until first open or viewport entry, and note any first-open trade-off.
- Verify changes with `bun ./scripts/check-ui-tokens.ts`, `bun ./scripts/check-motion-boundaries.ts`, and `bun test ./packages/ui/test/design-system-enforcement.test.ts`.
