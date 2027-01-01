# Performance & On-Demand Loading

Usagii prioritizes responsive, low-overhead UI and fast startup without compromising functionality. Never load, hydrate, mount, or fetch everything at once when work can be deferred cleanly.

## Before Adding Eager Work

Whenever introducing an import, subscription, query, or mounted subtree, answer these three questions explicitly:

1. **Can this load lazily or on demand?** Consider dynamic imports, list virtualization, paginated hydration, and mount-on-first-open for collapsed rows, panels, or drawers (for example, `createDeferredAfterLayoutMotion` defers heavy pane hydration until layout slides settle).
2. **What does it cost while idle or offscreen?** Hidden or background surfaces should maintain zero idle CPU, memory, and GPU overhead—no polling loops, capture loops, or unused listeners.
3. **What does lazy loading sacrifice?** Weigh first-open latency, placeholder flashes, and search/offline availability before deferring, and confirm the trade-off keeps functionality intact.

## Rendering & Motion Rules

- **Animate only compositor-friendly properties** (`transform`, `opacity`) where possible; never animate `backdrop-filter`.
- **Keep `backdrop-filter` static** and never nest frosted glass elements inside a Chromium backdrop-filter root (`backdrop-filter`, `transform`, `opacity < 1`, `isolation: isolate`, or `contain: paint`).
- **Avoid layout thrashing** and continuous per-frame inherited CSS variable recalculations during pane slides.
- **Measure before optimizing:** Check real render/test behavior and avoid speculative abstractions that make code fragile or harder to maintain.

## Reuse & Primitive-First Gate

Before writing new UI or shared utilities, inspect `packages/ui/src/dev/kit/` and `packages/ui/src/primitives/*`. Compose existing primitives whenever possible. If a requirement genuinely needs a new primitive or shared component, propose its contract and invariants for approval before implementing.

> Agent rule copy: [`.agents/skills/usagii-change-discipline/references/architecture-and-performance.md`](../.agents/skills/usagii-change-discipline/references/architecture-and-performance.md).
