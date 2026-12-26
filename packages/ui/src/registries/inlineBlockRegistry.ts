import { type Component, createSignal } from 'solid-js';
import { EXTERNAL_STORE_SIGNAL } from '../lib/sync-signal';

/** Every inline block kind the app registers itself, plus reserved ones; see `BUILT_IN_PANE_KINDS`. */
export const BUILT_IN_INLINE_BLOCK_KINDS = [
  'reasoning-pill',
  'subagent-card',
  'inline-diff',
  'git-graph',
  'inline_question',
  'approval-gate',
  'auto-verify-receipt',
  'ephemeral-secret',
  'jit-tool-install',
  'jit_install',
  'mcp-ui',
  'genui-block',
  'inline_script_run',
  'inline_shell_run',
] as const;

/** An inline block kind the app registers itself. */
export type BuiltInInlineBlockKind = (typeof BUILT_IN_INLINE_BLOCK_KINDS)[number];

/** Stream-embedded inline card block kinds (including SEP-1865 `ui://` MCP App resources). */
export type InlineBlockKind = BuiltInInlineBlockKind | (string & {});

/** Props passed to every component mounted inside `<InlineBlockHost />`. */
export interface InlineBlockComponentProps<TPayload = unknown> {
  readonly id: string;
  readonly kind: InlineBlockKind;
  readonly resourceUri?: string;
  readonly payload: TPayload;
}

/** Registration descriptor for an inline stream block or `ui://` MCP resource handler. */
export interface InlineBlockRegistration<TPayload = unknown> {
  readonly kind: InlineBlockKind;
  readonly label: string;
  readonly matchesUriPrefix?: string;
  readonly component: Component<InlineBlockComponentProps<TPayload>>;
}

/** Reactive registry API for inline stream cards. */
export interface InlineBlockRegistry {
  register<TPayload = unknown>(entry: InlineBlockRegistration<TPayload>): () => void;
  unregister(kind: InlineBlockKind): void;
  get(kind: InlineBlockKind): InlineBlockRegistration | undefined;
  resolve(kind: InlineBlockKind, resourceUri?: string): InlineBlockRegistration | undefined;
  has(kind: InlineBlockKind): boolean;
  list(): readonly InlineBlockRegistration[];
  clear(): void;
}

/**
 * @primitive InlineBlockRegistry
 * @invariants
 * - Maps `InlineBlockKind` and optional `ui://` URI prefixes to stream card components.
 * - `resolve(kind, resourceUri)` prefers exact `kind` match and falls back to matching `matchesUriPrefix`.
 * @consumers `<InlineBlockHost />`, `<CollapsibleCard />`, chat stream renderers
 */
export function createInlineBlockRegistry(
  initialEntries: readonly InlineBlockRegistration[] = [],
): InlineBlockRegistry {
  const entries = new Map<InlineBlockKind, InlineBlockRegistration>(
    initialEntries.map((entry) => [entry.kind, entry]),
  );
  const [version, setVersion] = createSignal(0, EXTERNAL_STORE_SIGNAL);
  const bump = (): void => {
    setVersion((v) => (v + 1) % 1_000_000);
  };

  return {
    register<TPayload = unknown>(entry: InlineBlockRegistration<TPayload>) {
      entries.set(entry.kind, entry as InlineBlockRegistration);
      bump();
      return () => {
        if (entries.delete(entry.kind)) {
          bump();
        }
      };
    },
    unregister(kind) {
      if (entries.delete(kind)) {
        bump();
      }
    },
    get(kind) {
      version();
      return entries.get(kind);
    },
    resolve(kind, resourceUri) {
      version();
      const direct = entries.get(kind);
      if (direct) return direct;
      if (!resourceUri) return undefined;
      for (const candidate of entries.values()) {
        if (candidate.matchesUriPrefix && resourceUri.startsWith(candidate.matchesUriPrefix)) {
          return candidate;
        }
      }
      return undefined;
    },
    has(kind) {
      version();
      return entries.has(kind);
    },
    list() {
      version();
      return Array.from(entries.values());
    },
    clear() {
      if (entries.size > 0) {
        entries.clear();
        bump();
      }
    },
  };
}

/**
 * @primitive inlineBlockRegistry
 * @invariants
 * - Default singleton registry for stream-embedded UI blocks.
 * @consumers `<InlineBlockHost />`
 */
export const inlineBlockRegistry: InlineBlockRegistry = createInlineBlockRegistry();
