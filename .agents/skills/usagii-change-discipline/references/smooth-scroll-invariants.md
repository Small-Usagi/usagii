# Smooth Scroll & Auto-Pin Invariants

- In virtualized or pinned chat feeds (`Timeline.tsx`), set pinned state (`wasAtTail = true`) and hide the jump-to-bottom button *before* calling `scrollToTail({ smooth: true })`.
- Guard `handleScroll()` against unpinning or re-showing the jump button while a smooth scroll animation is active (`if (cancelSmoothScroll) return;`).
- Ensure the scrollable viewport is the actual element with `scrollHeight > clientHeight` and verify clicks reach `.ura-chat-jump-btn` with `pointer-events: auto`.
