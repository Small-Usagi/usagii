import type { DevServerAgentEvent, DevTarget } from '@usagii/shared';
import { createSignal } from 'solid-js';
import type { WorkspaceSessionIpc } from '../../lib/engine-ipc';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from '../../lib/sync-signal';

/**
 * @primitive useDevServerStore (`packages/ui/src/features/devserver/useDevServerStore.ts`)
 * @invariants
 * - Solid 2.0 imperative store (`EXTERNAL_STORE_SIGNAL` + `syncFlush`) managing per-worktree
 *   `DevTarget[]` state from `dev_server_detected`, `dev_server_ready`, and `dev_server_stopped`.
 * - Enforces the Web-only anti-thrash auto-open invariant: `dev_server_ready` automatically opens
 *   the `'browser'` pane in `<RightSplitHost />` only when `target.kind === 'web'`,
 *   `target.autoOpenPreview === true`, `autoOpenEnabled() === true`, and `target.suppressedRendererPort !== port`,
 *   at most once per `(threadId, port)` and never stealing keyboard focus from `ComposerBar`.
 * - Manual close of a preview pane records `(threadId, port)` in session dismissal state so HMR
 *   restarts never force-reopen it; the pill remains active for one-click manual reopen.
 * - Never auto-opens WebView2 for `desktop-tauri`, `desktop-electron`, `desktop-native`, or
 *   `api-backend` targets.
 * @consumers `<DevServerPill />`, `AppShell.tsx`, `dev-server-pill.test.tsx`, future Browser Error Radar
 */

export interface OpenBrowserPreviewOptions {
  readonly preserveFocus: boolean;
  readonly port?: number;
  readonly threadId?: string;
}

export type DevServerStoreIpc = Pick<
  WorkspaceSessionIpc,
  'listDevServers' | 'launchDevServer' | 'stopDevServer' | 'subscribeDevServerEvents'
>;

export interface CreateDevServerStoreOptions {
  readonly ipc?: DevServerStoreIpc;
  readonly getActiveWorktreePath: () => string | null;
  readonly getActiveThreadId: () => string | null;
  readonly getActiveDistro?: () => string | null | undefined;
  readonly onOpenBrowserPreview: (url: string, options: OpenBrowserPreviewOptions) => void;
  readonly onFocusTerminal?: (ptyId: string, target?: DevTarget) => void;
  readonly onPtyLaunched?: (ptyId: string, target: DevTarget) => void;
  readonly onOpenExternalUrl?: (url: string) => void;
  readonly onCopyUrl?: (url: string) => void;
  readonly initialAutoOpenEnabled?: boolean;
}

export interface DevServerStore {
  readonly targetsForWorktree: (worktreePath: string | null) => readonly DevTarget[];
  readonly activeTargets: () => readonly DevTarget[];
  readonly primaryTarget: () => DevTarget | null;
  readonly autoOpenEnabled: () => boolean;
  readonly setAutoOpenEnabled: (enabled: boolean) => void;
  readonly refresh: (worktreePath?: string | null) => Promise<readonly DevTarget[]>;
  readonly launch: (targetId: string, worktreePath?: string | null) => Promise<DevTarget | null>;
  readonly stop: (targetId: string, worktreePath?: string | null) => Promise<DevTarget | null>;
  readonly openInWebView: (url: string, port?: number) => void;
  readonly focusTerminal: (ptyId: string) => void;
  readonly openExternal: (url: string) => void;
  readonly copyUrl: (url: string) => void;
  readonly recordPreviewDismissed: (threadId: string, port: number) => void;
  readonly isPreviewDismissed: (threadId: string, port: number) => boolean;
  readonly handleEvent: (event: DevServerAgentEvent) => void;
  readonly dispose: () => void;
}

function dismissKey(threadId: string, port: number): string {
  return `${threadId}:${port}`;
}

function upsertTarget(list: readonly DevTarget[], updated: DevTarget): readonly DevTarget[] {
  const idx = list.findIndex((item) => item.id === updated.id);
  if (idx === -1) return [...list, updated];
  return list.map((item, i) => (i === idx ? updated : item));
}

/** Creates a reactive Solid 2.0 dev-server store for the workspace. */
export function useDevServerStore(options: CreateDevServerStoreOptions): DevServerStore {
  const [targetsByWorktree, rawSetTargetsByWorktree] = createSignal<
    Readonly<Record<string, readonly DevTarget[]>>
  >({}, EXTERNAL_STORE_SIGNAL);
  const [autoOpenEnabled, rawSetAutoOpenEnabled] = createSignal<boolean>(
    options.initialAutoOpenEnabled ?? true,
    EXTERNAL_STORE_SIGNAL,
  );

  const autoOpenedKeys = new Set<string>();
  const dismissedKeys = new Set<string>();

  const setWorktreeTargets = (worktreePath: string, targets: readonly DevTarget[]): void => {
    syncFlush(() =>
      rawSetTargetsByWorktree((prev) => ({
        ...prev,
        [worktreePath]: targets,
      })),
    );
  };

  const patchTarget = (worktreePath: string, target: DevTarget): void => {
    syncFlush(() =>
      rawSetTargetsByWorktree((prev) => ({
        ...prev,
        [worktreePath]: upsertTarget(prev[worktreePath] ?? [], target),
      })),
    );
  };

  const handleEvent = (event: DevServerAgentEvent): void => {
    switch (event.kind) {
      case 'dev_server_detected': {
        setWorktreeTargets(event.worktreePath, event.targets);
        return;
      }
      case 'dev_server_ready': {
        patchTarget(event.worktreePath, event.target);

        const isWebAutoOpen =
          autoOpenEnabled() &&
          event.target.kind === 'web' &&
          event.target.autoOpenPreview &&
          event.target.suppressedRendererPort !== event.port;

        if (!isWebAutoOpen) return;

        const activeThreadId = options.getActiveThreadId();
        if (event.threadId && activeThreadId && event.threadId !== activeThreadId) {
          return;
        }
        const scopeThread = event.threadId ?? activeThreadId ?? 'default';
        const key = dismissKey(scopeThread, event.port);
        if (dismissedKeys.has(key) || autoOpenedKeys.has(key)) {
          return;
        }

        autoOpenedKeys.add(key);
        options.onOpenBrowserPreview(event.url, {
          preserveFocus: true,
          port: event.port,
          threadId: scopeThread,
        });
        return;
      }
      case 'dev_server_stopped': {
        syncFlush(() =>
          rawSetTargetsByWorktree((prev) => {
            const current = prev[event.worktreePath];
            if (!current) return prev;
            return {
              ...prev,
              [event.worktreePath]: current.map((item) =>
                item.id === event.targetId
                  ? {
                      ...item,
                      status: event.status,
                      ptyId: undefined,
                      detectedPort: undefined,
                      url: undefined,
                      errorMessage: event.errorMessage,
                    }
                  : item,
              ),
            };
          }),
        );
      }
    }
  };

  const unsubscribe = options.ipc?.subscribeDevServerEvents?.((event) => {
    handleEvent(event);
  });

  const targetsForWorktree = (worktreePath: string | null): readonly DevTarget[] => {
    if (!worktreePath) return [];
    return targetsByWorktree()[worktreePath] ?? [];
  };

  const activeTargets = (): readonly DevTarget[] =>
    targetsForWorktree(options.getActiveWorktreePath());

  const primaryTarget = (): DevTarget | null => {
    const list = activeTargets();
    if (list.length === 0) return null;
    // Prefer an actively running target, then starting, otherwise the first declared target.
    return (
      list.find((t) => t.status === 'running') ??
      list.find((t) => t.status === 'starting') ??
      list[0] ??
      null
    );
  };

  const refresh = async (worktreePath?: string | null): Promise<readonly DevTarget[]> => {
    const path = worktreePath ?? options.getActiveWorktreePath();
    if (!path || !options.ipc?.listDevServers) return [];
    const threadId = options.getActiveThreadId() ?? undefined;
    const distro = options.getActiveDistro?.() ?? undefined;
    const reply = await options.ipc.listDevServers({
      worktreePath: path,
      ...(threadId ? { threadId } : {}),
      ...(distro ? { distro } : {}),
    });
    setWorktreeTargets(reply.worktreePath, reply.targets);
    return reply.targets;
  };

  const launch = async (
    targetId: string,
    worktreePath?: string | null,
  ): Promise<DevTarget | null> => {
    const path = worktreePath ?? options.getActiveWorktreePath();
    if (!path || !options.ipc?.launchDevServer) return null;
    const threadId = options.getActiveThreadId() ?? undefined;
    const distro = options.getActiveDistro?.() ?? undefined;
    const reply = await options.ipc.launchDevServer({
      worktreePath: path,
      targetId,
      ...(threadId ? { threadId } : {}),
      ...(distro ? { distro } : {}),
    });
    patchTarget(reply.worktreePath, reply.target);
    if (reply.target.ptyId) {
      options.onPtyLaunched?.(reply.target.ptyId, reply.target);
    }
    return reply.target;
  };

  const stop = async (
    targetId: string,
    worktreePath?: string | null,
  ): Promise<DevTarget | null> => {
    const path = worktreePath ?? options.getActiveWorktreePath();
    if (!path || !options.ipc?.stopDevServer) return null;
    const reply = await options.ipc.stopDevServer({
      worktreePath: path,
      targetId,
    });
    patchTarget(reply.worktreePath, reply.target);
    return reply.target;
  };

  const openInWebView = (url: string, port?: number): void => {
    const threadId = options.getActiveThreadId() ?? 'default';
    options.onOpenBrowserPreview(url, {
      preserveFocus: false,
      ...(port !== undefined ? { port } : {}),
      threadId,
    });
  };

  const focusTerminal = (ptyId: string): void => {
    const matched = activeTargets().find((t) => t.ptyId === ptyId);
    options.onFocusTerminal?.(ptyId, matched);
  };

  const openExternal = (url: string): void => {
    if (options.onOpenExternalUrl) {
      options.onOpenExternalUrl(url);
    } else if (typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const copyUrl = (url: string): void => {
    if (options.onCopyUrl) {
      options.onCopyUrl(url);
    } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(url);
    }
  };

  const recordPreviewDismissed = (threadId: string, port: number): void => {
    dismissedKeys.add(dismissKey(threadId, port));
  };

  const isPreviewDismissed = (threadId: string, port: number): boolean =>
    dismissedKeys.has(dismissKey(threadId, port));

  const setAutoOpenEnabled = (enabled: boolean): void => {
    syncFlush(() => rawSetAutoOpenEnabled(enabled));
  };

  return {
    targetsForWorktree,
    activeTargets,
    primaryTarget,
    autoOpenEnabled,
    setAutoOpenEnabled,
    refresh,
    launch,
    stop,
    openInWebView,
    focusTerminal,
    openExternal,
    copyUrl,
    recordPreviewDismissed,
    isPreviewDismissed,
    handleEvent,
    dispose() {
      unsubscribe?.();
    },
  };
}
