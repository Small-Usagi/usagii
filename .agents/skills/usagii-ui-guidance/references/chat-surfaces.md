# Chat Surface Invariants

- **Thinking Pill:** `<ComposerStatus />` holds one `28px` `<LiveStatusPill />` directly above the composer left edge with no `<Collapse />` wrapper. Pair the model provider logo (still inside `<OrbitalIconSpinner />`) with `<ShimmerText />`. Hide it while waiting for user input.
- **Floating Glass Parity:** Inside `<ComposerOverlayDock overlay>`, match `.ura-live-status-pill` to the composer shell's frosted glass surface: `color-mix(in srgb, var(--ura-glass-floating-bg) 78%, var(--ura-bg-elevated))`, `-webkit-backdrop-filter` + `backdrop-filter` with `blur(var(--ura-glass-floating-blur)) saturate(var(--ura-glass-floating-saturation))`, `background-clip: padding-box`, and `border-color: var(--ura-border-subtle)`.
- **Overlay Pointer Events:** Keep overlay docks `pointer-events: none` and explicitly grant `pointer-events: auto` to interactive children (`.ura-chat-composer > *`, `.ura-chat-jump-btn`). Use explicit selectors rather than `:is(...)` so happy-dom tests match reliably.
- **Work Groups:** `<ThinkingBlock />` fills the column (`34px` header, `28px` rows, no dividers; inset text `12px`).
- **Turn Footer:** Single `20px` line of icon-only ghost buttons (`24x24px` hit area) inside `.ura-chat-hover-actions` (keep Retry inside the hover group). Use `TurnNotice` (`InlineAlert`) for stop/error endings.
- **CSS Caps:** Do not expand `composer-dock.css` (500-line cap) or `chat-transcript.css` (at ratchet ceiling) when rules fit cleanly in `activity-indicators.css`.
