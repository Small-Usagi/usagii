# Usagii Primitives & Invariants Index

Split into focused subsystem docs under `docs/internals/` so agents and reviewers only load the section their change touches.

| # | Subsystem | Lines | Size |
| :--- | :--- | ---: | ---: |
| 1 | [1. Shared Protocol & Core Data Elements (`packages/shared/src/`)](./internals/01_shared-protocol.md) | 147 | ~70 KB |
| 2 | [2. UI Layout & Surface Primitives (`packages/ui/src/primitives/`)](./internals/02_ui-primitives.md) | 192 | ~183 KB |
| 3 | [3. Typed UI Registries (`packages/ui/src/registries/`)](./internals/03_ui-registries.md) | 52 | ~27 KB |
| 4 | [4. Core Engine Primitives (`packages/engine/src/`)](./internals/04_engine-primitives.md) | 441 | ~352 KB |
| 5 | [5. Governance & Mechanical Invariants](./internals/05_governance-invariants.md) | 13 | ~6 KB |
| 6 | [6. Performance, Off-Thread Compute & Host Governance Primitives](./internals/06_performance-and-host.md) | 22 | ~16 KB |
| 7 | [7. Settings App Channel & Redesigned Pages](./internals/07_settings-pages.md) | 64 | ~70 KB |
| 8 | [8. Daily-Driver Polish: Titles, Clipboard Errors & Recap](./internals/08_daily-driver-polish.md) | 27 | ~12 KB |

## Quick References

- Motion timings & spring presets: `BLOOM_OPEN_DURATION_MS` (300ms), `ACCORDION_OPEN_DURATION_MS` (480ms), `ACCORDION_CLOSE_DURATION_MS` (360ms). See [UI Layout & Surface Primitives](./internals/02_ui-primitives.md).
- Chat status pill: `<OrbitalIconSpinner />` inside `<LiveStatusPill />` (no `<Collapse />` wrapper). See [UI Layout & Surface Primitives](./internals/02_ui-primitives.md) and [Core Engine Primitives](./internals/04_engine-primitives.md).
