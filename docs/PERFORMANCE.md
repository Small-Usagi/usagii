# Performance & On-Demand Loading

Usagii prioritizes responsive, low-overhead UI and fast startup without compromising functionality. Never load, hydrate, mount, or fetch everything at once when work can be deferred cleanly.

## Before Adding Eager Work

Whenever introducing an import, subscription, query, or mounted subtree, answer these three questions explicitly:

1. **Can this load lazily or on demand?** Consider dynamic imports, list virtualization, paginated hydration, and mount-on-first-open for collapsed rows, panels, or drawers (for example, `createDeferredAfterLayoutMotion` defers heavy pane hydration until layout slides settle).
2. **What does it cost while idle or offscreen?** Hidden or background surfaces should maintain zero idle CPU, memory, and GPU overhead—no polling loops, capture loops, or unused listeners.
3. **What does lazy loading sacrifice?** Weigh first-open latency, placeholder flashes, and search/offline availability before deferring, and confirm the trade-off keeps functionality intact.

## Scale, Targets & Measurement

- **Fix the scaling mechanism, not one report:** Identify the interaction, worst-known scale (multiples of the cold-open window), budget (time, CPU, frames, memory, or op/spawn count), and required semantics. Eliminate cost that grows with history/entity count rather than tuning for one snapshot.
- **Estimate hidden fanout:** Calculate cost at scale (`consumers × events × projects × sessions × candidates`). Memo checks skip renders, not upstream selectors, sorting, validation, or allocations.
- **Measure before claiming gains:** Compare the same scenario on equivalent production builds (median and tail across runs, plus operation/process counts for deterministic work). Unit tests and type-checks never prove a UI freeze is fixed.
- **Verify correctness separately and watch timing:** Changing execution order can expose latent races—test cold start, empty storage, restore/revert, and session switches. Revert experimental changes that show no measurable gain, and stop once a path sits comfortably within budget.

## Ways to Reduce Work (Start at the Top)

Address the multiplier the trace exposes, working from removing work to making unavoidable work cheaper:

1. **Skip:** Gate disabled or hidden paths and return early on no-op updates.
2. **Narrow:** Subscribe to the exact leaf signal/field needed, not a broad collection.
3. **Share:** Compute identical derived data once for all consumers.
4. **Index:** Key lookups by stable IDs in the direction the UI reads (bucket once instead of scanning all sessions per project).
5. **Increment:** Update only affected buckets/entities and preserve references for everything else.
6. **Cache:** Reuse pure results with explicit keys, invalidation, bounds, and isolation.
7. **Schedule:** Defer, chunk, or move genuinely unavoidable CPU work off the interaction path.
8. **Micro-optimize:** Tune regexes, loops, or allocations only when traces point there.

A worker moves cost and a global store extends retention; prefer the smallest owner that eliminates the repeated work.

## Hot-Path, Storage & Engine Costs

- **Isolate streaming state:** Keep token/delta-frequency updates out of broadly consumed stores and structural lists. Don't publish the global session list or re-sort sidebars on every step; coalesce repeated same-entity events and reorder at explicit lifecycle edges.
- **Honest comparators & memos:** Track every value a gated render reads; stable IDs do not guarantee unchanged content. Keep comparator work bounded so render fanout is not replaced by comparison fanout.
- **Avoid restyle cascades:** Don't flip inherited CSS custom properties, `inert`, `aria-hidden`, `pointer-events`, `user-select`, or Tailwind `group-focus-visible` on large transcript/list ancestors (scope them to the leaf, or register custom properties with `@property` and `inherits: false`).
- **Keep closed surfaces detached:** Don't keep reactive subscriptions alive inside closed dialogs, drawers, or collapsed panels—mount the data-reading body only while open or closing.
- **Keep `localStorage` small and sharded:** Values are parsed/rewritten whole and live in renderer memory (~10 MB origin quota). Avoid unbounded per-project or per-session caches under a single key.
- **Avoid per-entity hot-path validation & allocation:** Don't run full Zod `safeParse` (failed parses allocate formatted error objects) or repeated string splitting/key building per item during list rebuilds.
- **Count child processes on engine & Git paths:** Batch reads instead of spawning one command per item (spawns are especially costly on Windows), avoid network calls when local refs suffice, and parse CLI output with `/\r?\n/` for CRLF safety.
- **Prefer existing events over idle polling:** Refresh visible views from events the app already receives (tool calls, own mutations, window focus once per action), batched cleanly.

## Rendering, Motion & Virtualization

- **Animate only compositor-friendly properties** (`transform`, `opacity`) where possible; never animate `backdrop-filter`.
- **Keep `backdrop-filter` static** and never nest frosted glass elements inside a Chromium backdrop-filter root (`backdrop-filter`, `transform`, `opacity < 1`, `isolation: isolate`, or `contain: paint`).
- **Avoid layout thrashing** and continuous per-frame inherited CSS variable recalculations during pane slides.
- **Ongoing motion always pays:** Any infinite CSS animation (even `steps()`) keeps the GPU/compositor drawing every frame, and `will-change`, `translateZ(0)`, or `contain` don't remove that cost. Share one ticker/clock for on-screen indicators inside the leaf that changes, and stop animations/timers on hidden surfaces (don't rely solely on `document.visibilityState` in desktop webviews).
- **Virtualization contracts:** Preserve the real scrolling ancestor, tail reachability, dynamic/expanded row measurement, focus, selection, drag-and-drop, and accessibility traversal. For threshold-based activation, test `threshold - 1`, `threshold`, and `threshold + 1`. See [`.agents/skills/usagii-change-discipline/references/smooth-scroll-invariants.md`](../.agents/skills/usagii-change-discipline/references/smooth-scroll-invariants.md) for scroll/auto-pin invariants.

## Caching Rules

For every cache, explicitly define:

- exact key and source identity (plus runtime/profile/project isolation);
- invalidation events and stale-result behavior (distinguish complete, partial, failed, and empty reads);
- memory count and byte bounds where values can grow;
- the measurable work saved (compare cold vs. warm paths).

## Reuse & Primitive-First Gate

Before writing new UI or shared utilities, inspect `packages/ui/src/dev/kit/` and `packages/ui/src/primitives/*`. Compose existing primitives whenever possible. If a requirement genuinely needs a new primitive or shared component, propose its contract and invariants for approval before implementing.

> Agent rule copy: [`.agents/skills/usagii-change-discipline/references/architecture-and-performance.md`](../.agents/skills/usagii-change-discipline/references/architecture-and-performance.md).
