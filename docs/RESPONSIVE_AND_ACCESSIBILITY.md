# Responsive Layout & Accessibility

Design every surface in `packages/ui` to adapt across window sizes, aspect ratios, input modes, and visual accessibility settings without clipping, overflow, or unreachable controls.

## Responsive Layout & Aspect-Ratio Safety

- **Design for multiple window sizes up front:** Check narrow, standard, wide, and short/compact window heights rather than assuming a single desktop viewport.
- **Fluid sizing & container queries:** Prefer flexible flex/grid layouts with `min-width: 0` / `min-height: 0` and CSS container queries where panes resize independently of the window.
- **Dedicated responsive components when needed:** When one layout cannot adapt cleanly across window sizes, build a responsive variant or dedicated component (following the primitive-first approval gate before adding new shared components or primitives).
- **Wrapping, truncation, and clipping:** Verify long labels, file paths, tool names, and buttons wrap or truncate cleanly without overflowing, colliding with siblings, or clipping interactive controls across aspect ratios.
- **Bounded scroll containers:** Keep `overflow: auto/hidden` on the intended scroll layer with explicit height bounds (`min-height: 0`) so content stays reachable at short heights without double scrollbars.

## Accessibility Checklist

- **Keyboard navigation & focus:** Every interactive control is reachable via keyboard, uses native/semantic roles, and restores focus cleanly when a popover, menu, or dialog closes.
- **Screen readers & live regions:** Icon-only buttons carry accessible names; live status updates (`<LiveStatusPill />`) announce politely via `role="status"` and `aria-live="polite"`.
- **Contrast & forced colors:** Meet WCAG 2.1 AA contrast across Light, Dark, High Contrast, and Windows Forced Colors. Keep `--ura-edge-container` transparent by default and visible in High Contrast / Forced Colors.
- **Reduced motion:** Honor `[data-reduced-motion="true"]`, `[data-instant-motion="true"]`, and `prefers-reduced-motion: reduce` across springs, transitions, shimmers, and dots.

> Related: [`DESIGN_SYSTEM.md`](DESIGN_SYSTEM.md) and [`.agents/skills/usagii-ui-guidance/references/responsive-layout.md`](../.agents/skills/usagii-ui-guidance/references/responsive-layout.md).
