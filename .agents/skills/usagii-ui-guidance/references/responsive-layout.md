# Responsive Layout & Aspect-Ratio Safety

- **Account for window sizes up front:** Design every surface for narrow, standard, wide, and short/compact window heights rather than assuming a single desktop viewport.
- **Fluid sizing & container queries:** Prefer flexible grid/flex layouts with `min-width: 0` / `min-height: 0` and CSS container queries where panes resize independently from the viewport.
- **Dedicated responsive components when needed:** If a single layout cannot adapt cleanly across window sizes, build a responsive variant or dedicated component. Follow the primitive-first approval gate in `usagii-change-discipline` before adding new shared components or primitives.
- **Wrapping, truncation, and clipping:** Check that long labels, paths, tool names, and buttons wrap or truncate cleanly without overflowing, overlapping siblings, or clipping interactive controls across different aspect ratios and window sizes.
- **Safe scroll & overflow:** Keep scroll containers explicitly bounded (`min-height: 0`, `overflow: auto/hidden` on the intended layer) so content remains reachable at short heights without double scrollbars.
