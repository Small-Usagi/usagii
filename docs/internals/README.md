# Usagii Internals Index

This directory holds focused, subsystem-sized reference docs split from `docs/PRIMITIVES.md` so agents only read what their change touches.

Run `bun ./scripts/split-primitives-doc.ts` from the repository root to extract `docs/PRIMITIVES.md` into:

| # | File | Subsystem | Approx. Size |
| :--- | :--- | :--- | ---: |
| 1 | `01_shared-protocol.md` | Shared Protocol & Core Data Elements (`packages/shared/src/`) | ~71 KB |
| 2 | `02_ui-primitives.md` | UI Layout & Surface Primitives (`packages/ui/src/primitives/`) | ~184 KB |
| 3 | `03_ui-registries.md` | Typed UI Registries (`packages/ui/src/registries/`) | ~28 KB |
| 4 | `04_engine-primitives.md` | Core Engine Primitives (`packages/engine/src/`) | ~352 KB |
| 5 | `05_governance-invariants.md` | Governance & Mechanical Invariants | ~6 KB |
| 6 | `06_performance-and-host.md` | Performance, Off-Thread Compute & Host Governance Primitives | ~16 KB |
| 7 | `07_settings-pages.md` | Settings App Channel & Redesigned Pages | ~70 KB |
| 8 | `08_daily-driver-polish.md` | Daily-Driver Polish: Titles, Clipboard Errors & Recap | ~8 KB |

Running the script also replaces `docs/PRIMITIVES.md` with a ~1.6 KB index that preserves the required tokens checked by `packages/ui/test/design-system-enforcement.test.ts`.
