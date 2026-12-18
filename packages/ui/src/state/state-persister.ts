import type {
  ThreadDraft,
  ThreadDraftAttachment,
  UiStateSnapshot,
  WorkspaceLayoutSnapshot,
} from '@usagii/shared';

/**
 * @primitive StatePersister
 * @invariants
 * - Solid 2.0 safe persistence: callers pass newly constructed IMMUTABLE snapshots directly into
 *   category-specific writers (`300 ms` debounced for `layout` and `drafts`; immediate for active
 *   thread/workspace/UI selection). NEVER reads reactive signals inside deferred timers.
 * - Wires `app:before-close` (Tauri) and `pagehide` (browser) to flush all dirty buffers
 *   immediately in one `state:flush` call and invokes `onFlushAck` so Rust closes cleanly within
 *   the `150 ms` shutdown budget.
 * - Zero `localStorage` writes (SQLite via IPC is the sole source of truth).
 * - Never persists Layer 4 ephemeral state (streaming, modals/popovers, approval gates, PTY PIDs).
 * @consumers `AppShell`, `Composer`, `<WorkspaceShell />`, `packages/ui/test/state-hydration.test.tsx`
 */

export const STATE_DEBOUNCE_MS = 300;

export interface StatePersistenceTransport {
  setUi(patch: Partial<UiStateSnapshot>): Promise<void> | void;
  setWorkspaceLayout(layout: WorkspaceLayoutSnapshot): Promise<void> | void;
  setThreadDraft(input: {
    readonly threadId: string;
    readonly text: string;
    readonly attachments: readonly ThreadDraftAttachment[];
  }): Promise<void> | void;
  flush(payload: {
    readonly uiPatch?: Partial<UiStateSnapshot>;
    readonly layout?: WorkspaceLayoutSnapshot;
    readonly drafts?: readonly ThreadDraft[];
  }): Promise<void> | void;
}

export interface StatePersisterOptions {
  readonly transport: StatePersistenceTransport;
  readonly debounceMs?: number;
  readonly onFlushAck?: () => Promise<void> | void;
  readonly now?: () => number;
}

export class StatePersister {
  private readonly transport: StatePersistenceTransport;
  private readonly debounceMs: number;
  private readonly onFlushAck?: () => Promise<void> | void;
  private readonly now: () => number;

  private pendingUiPatch: Partial<UiStateSnapshot> | null = null;
  private pendingLayout: WorkspaceLayoutSnapshot | null = null;
  private readonly pendingDrafts = new Map<string, ThreadDraft>();

  private layoutTimer: ReturnType<typeof setTimeout> | null = null;
  private draftTimer: ReturnType<typeof setTimeout> | null = null;
  private uiTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: StatePersisterOptions) {
    this.transport = options.transport;
    this.debounceMs = options.debounceMs ?? STATE_DEBOUNCE_MS;
    this.onFlushAck = options.onFlushAck;
    this.now = options.now ?? Date.now;
  }

  /**
   * Immediately persists discrete navigation/selection changes (active workspace, active thread,
   * sidebar filter, etc.) with zero debounce delay.
   */
  persistUiImmediate(immutablePatch: Readonly<Partial<UiStateSnapshot>>): Promise<void> {
    if (this.uiTimer !== null) {
      clearTimeout(this.uiTimer);
      this.uiTimer = null;
    }
    const merged: Partial<UiStateSnapshot> = {
      ...(this.pendingUiPatch ?? {}),
      ...immutablePatch,
    };
    this.pendingUiPatch = null;
    return Promise.resolve(this.transport.setUi(merged));
  }

  /**
   * Debounces continuous UI state changes (e.g., sidebar width resize) at `300 ms` using a frozen
   * immutable snapshot (never reads reactive signals inside the timer callback).
   */
  scheduleUiPatch(immutablePatch: Readonly<Partial<UiStateSnapshot>>): void {
    this.pendingUiPatch = {
      ...(this.pendingUiPatch ?? {}),
      ...immutablePatch,
    };
    if (this.uiTimer !== null) {
      clearTimeout(this.uiTimer);
    }
    this.uiTimer = setTimeout(() => {
      this.uiTimer = null;
      const patch = this.pendingUiPatch;
      this.pendingUiPatch = null;
      if (patch) {
        void this.transport.setUi(patch);
      }
    }, this.debounceMs);
  }

  /**
   * Debounces workspace layout writes at `300 ms` from an immutable `WorkspaceLayoutSnapshot`.
   */
  scheduleWorkspaceLayout(immutableLayout: WorkspaceLayoutSnapshot): void {
    this.pendingLayout = structuredClone(immutableLayout);
    if (this.layoutTimer !== null) {
      clearTimeout(this.layoutTimer);
    }
    this.layoutTimer = setTimeout(() => {
      this.layoutTimer = null;
      const layout = this.pendingLayout;
      this.pendingLayout = null;
      if (layout) {
        void this.transport.setWorkspaceLayout(layout);
      }
    }, this.debounceMs);
  }

  /**
   * Debounces per-thread composer draft writes at `300 ms` from immutable text + attachment chips.
   */
  scheduleThreadDraft(input: {
    readonly threadId: string;
    readonly text: string;
    readonly attachments?: readonly ThreadDraftAttachment[];
  }): void {
    const snapshot: ThreadDraft = {
      threadId: input.threadId,
      text: input.text,
      attachments: (input.attachments ?? []).map((a) => ({ ...a })),
      updatedAt: this.now(),
    };
    this.pendingDrafts.set(snapshot.threadId, snapshot);

    if (this.draftTimer !== null) {
      clearTimeout(this.draftTimer);
    }
    this.draftTimer = setTimeout(() => {
      this.draftTimer = null;
      const entries = [...this.pendingDrafts.values()];
      this.pendingDrafts.clear();
      for (const draft of entries) {
        void this.transport.setThreadDraft({
          threadId: draft.threadId,
          text: draft.text,
          attachments: draft.attachments,
        });
      }
    }, this.debounceMs);
  }

  hasPendingWrites(): boolean {
    return (
      this.pendingUiPatch !== null || this.pendingLayout !== null || this.pendingDrafts.size > 0
    );
  }

  /**
   * Cancels all pending debounce timers and flushes all dirty buffers immediately via `state:flush`,
   * then invokes `onFlushAck` (for `app:before-close` bounded shutdown).
   */
  async flushNow(): Promise<boolean> {
    if (this.uiTimer !== null) {
      clearTimeout(this.uiTimer);
      this.uiTimer = null;
    }
    if (this.layoutTimer !== null) {
      clearTimeout(this.layoutTimer);
      this.layoutTimer = null;
    }
    if (this.draftTimer !== null) {
      clearTimeout(this.draftTimer);
      this.draftTimer = null;
    }

    const uiPatch = this.pendingUiPatch ?? undefined;
    const layout = this.pendingLayout ?? undefined;
    const drafts = this.pendingDrafts.size > 0 ? [...this.pendingDrafts.values()] : undefined;

    this.pendingUiPatch = null;
    this.pendingLayout = null;
    this.pendingDrafts.clear();

    const hadDirty = Boolean(uiPatch || layout || (drafts && drafts.length > 0));
    if (hadDirty) {
      await this.transport.flush({
        ...(uiPatch ? { uiPatch } : {}),
        ...(layout ? { layout } : {}),
        ...(drafts ? { drafts } : {}),
      });
    }
    await this.onFlushAck?.();
    return hadDirty;
  }

  /**
   * Binds `pagehide` (window) and optional Tauri `app:before-close` listener so pending drafts and
   * layout edits flush immediately on app close. Returns an unbind/disposer callback.
   */
  bindLifecycleFlush(options?: {
    readonly targetWindow?: Pick<Window, 'addEventListener' | 'removeEventListener'>;
    readonly subscribeBeforeClose?: (handler: () => void) => () => void;
  }): () => void {
    const win = options?.targetWindow ?? (typeof window !== 'undefined' ? window : undefined);
    const onPageHide = () => {
      void this.flushNow();
    };
    win?.addEventListener('pagehide', onPageHide);
    const unsubBeforeClose = options?.subscribeBeforeClose?.(() => {
      void this.flushNow();
    });

    return () => {
      win?.removeEventListener('pagehide', onPageHide);
      unsubBeforeClose?.();
    };
  }

  dispose(): void {
    if (this.uiTimer !== null) {
      clearTimeout(this.uiTimer);
      this.uiTimer = null;
    }
    if (this.layoutTimer !== null) {
      clearTimeout(this.layoutTimer);
      this.layoutTimer = null;
    }
    if (this.draftTimer !== null) {
      clearTimeout(this.draftTimer);
      this.draftTimer = null;
    }
  }
}
