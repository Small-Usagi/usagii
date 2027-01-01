# Motion & Glass Invariants

## Hybrid Motion Model

- CSS handles simple transitions and one-shot keyframes.
- `motion/mini` (`packages/ui/src/primitives/motion/animate.ts`) drives interruptible, measured, or coordinated motion.

## Spring-Loaded Default (`primitives/motion/springs.ts`)

Use spring-loaded animations by default. Non-spring curves are allowed only for justified special cases (such as linear shimmers, reduced-motion snaps, or explicit close curves) — briefly document the reasoning whenever deviating from a spring.

| Preset | visualDuration | bounce | Use |
| :--- | :--- | :--- | :--- |
| `snappy` | 220ms | 0.14 | Sliders, switches, hover/press feedback, chevrons |
| `popover` | 300ms | 0.18 | Origin bloom (`BLOOM_OPEN_DURATION_MS = 300ms`, close `150ms`) |
| `soft` | 300ms | 0.08 | FLIP tab entry/reorder, segmented pills, modal entry |
| `pane` | 380ms | 0 | Docked drawer/split travel (`525ms` open / `325ms` close) |
| `expand` | 340ms | 0 | Accordions (`ACCORDION_OPEN_DURATION_MS = 480ms`, close `360ms`) |
| `exit` | 240ms | 0 | Legacy `<Collapse />` / exit transitions |

## Glitch-Free Animation Invariants

- Animate only GPU-composited properties (`transform`, `opacity`) where possible; never animate `backdrop-filter` or trigger continuous layout thrashing.
- Anchor transform origins and measured bounds accurately so surfaces never jump or animate to the wrong position across resizes or aspect-ratio changes.
- Survive rapid/repeated triggers: share element styles via `leaseStyles`, guard retained exits with generation checks so an interrupted exit never unmounts a reopened surface, and read exits from the last painted size so elements never lag or disappear unexpectedly.

## Frosted Glass & Backdrop-Filter Rules

- Keep `backdrop-filter` static and never animate blur values.
- Always pair `backdrop-filter` with `-webkit-backdrop-filter`.
- Rest glass bloom roots at `--ura-glass-rest-scale` (`1.00001`), never identity `1`, to prevent Chromium rasterization shifts when blooms settle.
- Never place a frosted glass element inside a Chromium backdrop-filter root (`backdrop-filter`, `transform`, `opacity < 1`, `isolation: isolate`, or `contain: paint`). Keep floating glass pills and composers as sibling overlays above the scrolling viewport.
- Honor reduced motion (`[data-reduced-motion="true"]`, `[data-instant-motion="true"]`, and `prefers-reduced-motion: reduce`) across all dots, shimmers, glides, and transitions.
