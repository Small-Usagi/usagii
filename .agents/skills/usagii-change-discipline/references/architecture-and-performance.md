# Architecture, Reuse & Performance Discipline

## Plan Before Major Changes

- Before making any significant architectural change, write down the scope, affected package/layer boundaries, trade-offs, and verification plan before editing code.
- Always question the first approach that works: ask whether there is a simpler, faster, more reusable, or less fragile implementation.
- Preserve full functionality while prioritizing performance and durability. Never ship a fragile or slow workaround, and never drop required behavior just to appear faster.

## Reusable Code & Primitive-First Gate

1. **Check the component library first:** Inspect `packages/ui/src/dev/kit/` (`?dev=kit`) and `packages/ui/src/primitives/*` before writing new UI or shared helpers.
2. **Compose before creating:** Build from existing primitives and components wherever possible instead of duplicating markup, styles, or state logic.
3. **Require approval for new primitives:** If a requirement genuinely cannot be built from existing primitives or components, pause and ask the user for approval before implementing. Explain why existing pieces fall short and outline the proposed primitive's contract and invariants.
4. **Register once approved:** Add the new primitive or component to the library alongside its kit/doc entry so future work reuses it.

## Performance & On-Demand Loading

Full guide: [`docs/PERFORMANCE.md`](../../../../docs/PERFORMANCE.md). Never load, hydrate, mount, or fetch everything at once when work can be deferred. Before adding eager imports, subscriptions, or mounted subtrees, explicitly answer:

1. **Can this load lazily or on demand?** Consider dynamic imports, virtualization, paginated hydration, and mount-on-first-open for collapsed rows, panels, or drawers.
2. **What does it cost while idle or offscreen?** Hidden or background surfaces should maintain zero idle CPU, memory, and GPU overhead (no polling loops, capture loops, running animations, or unused listeners).
3. **What does lazy loading sacrifice?** Weigh first-open latency, placeholder flashes, and search/offline availability before deferring, and confirm the trade-off keeps functionality intact.

## Hot-Path Quick Checks

- **Fix scaling, not one count:** Estimate `consumers × events × entities`; reduce work in order: skip → narrow → share → index → increment → cache → schedule → micro-optimize.
- **Isolate streaming & restyles:** Keep high-frequency state out of broad stores/lists, mount closed dialog/panel bodies lazily, and avoid flipping inherited CSS vars, `inert`, `aria-hidden`, or `group-focus-visible` on large ancestors.
- **Bound storage, validation & spawns:** Shard `localStorage` keys, avoid per-entity Zod `safeParse` or key-string allocation in list rebuilds, and batch Git/CLI spawns (parse with `/\r?\n/`).
- **Define caches & measure changes:** Specify key, invalidation, bounds, isolation, and failure semantics; compare equivalent production builds (median/tail), test timing-sensitive flows, and revert unmeasured changes.
