# Solid 2.0 & Layer Boundaries

## Layer Boundaries

- `packages/ui/src/primitives/*`: zero imports from `features/*`, `adapters/*`, or domain schemas.
- `packages/ui/src/features/*`: never render raw `position: fixed; inset: 0`, custom modals, resize handles, or feature-owned tab strips (except `BrowserTabStrip` and `AutomationBuilder`). Compose primitives instead.
- Cross-feature imports go strictly through each feature's public `index.ts`.
- Keep `@kobalte/core/*` imports strictly inside `primitives/**`.
- Keep `packages/shared` and `packages/ui` compatible with ES2022/ES2023 for WebView2.

## Solid 2.0 Rules

- Import DOM and JSX helpers from `@solidjs/web` and stores/reconcile from `solid-js`.
- Never use removed or deprecated APIs: `batch()`, `on()`, `produce()`, `onMount()`, `splitProps()`, `mergeProps()`, `createComputed()`, or `createTrackedEffect()`.
- Use split `createEffect(compute, apply)` instead of monolithic reactive effects.
- Use `omit()` and `merge()` instead of `splitProps()` and `mergeProps()`.
- Use `<Context value={...}>`, `createContext<T | null>(null)`, `<For keyed={false}>`, `<Loading>`, and `<Errored>`.
- Use `cn()` for class composition (never `classList`), lowercase HTML attributes, and string-literal ARIA booleans.
- For imperative or external store signals, use `EXTERNAL_STORE_SIGNAL`, `syncFlush()`, or `createSyncedSignal`. Reserve bare `flush()` for event handlers, timers, async callbacks, and tests.
