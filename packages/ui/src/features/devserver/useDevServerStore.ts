import type { DevServerAgentEvent, DevTarget } from '@usagii/shared';
import { createSignal } from 'solid-js';
import type { WorkspaceSessionIpc } from '../../lib/engine-ipc';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from '../../lib/sync-signal';
import { type DevServerRun, isLive, latestRuns, serverKey } from './runs';

/**
 * @feature useDevServerStore (`packages/ui/src/features/devserver/useDevServerStore.ts`)
 * @invariants
 * - Solid 2.0 imperative store (`EXTERNAL_STORE_SIGNAL` + `syncFlush`) with the `DevTarget[]` of every checkout it was
 *   told about, kept current by `dev_server_detected`, `dev_server_ready` and `dev_server_stopped`.
 * - A server belongs to the chat it was started from. Started for a checkout that is not open, it belongs to none.
 * - The last start or stop asked for wins: a stop during a restart leaves the server stopped.
 * - `runs` holds one entry per start from a chat, in memory only: its card stays where the server was started, through
 *   restarts, and keeps how long the server ran once it stopped.
 * - `dev_server_ready` opens the `'browser'` pane by itself only for `web` targets with `autoOpenPreview`, at most once
 *   per `(threadId, port)`, never on a suppressed renderer port and never stealing focus from the composer. Closing
 *   that pane is remembered, so a restart does not open it again.
 * @consumers `shellDevServers.tsx`, `DevServersContext`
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
  /** The WSL distro a checkout lives in. */
  readonly getDistro?: (worktreePath: string) => string | null | undefined;
  readonly onOpenBrowserPreview: (url: string, options: OpenBrowserPreviewOptions) => void;
  readonly onFocusTerminal?: (ptyId: string, target?: DevTarget) => void;
  readonly onPtyLaunched?: (ptyId: string, target: DevTarget) => void;
}

/** One dev server and the checkout it belongs to. */
export interface DevServerEntry {
  readonly path: string;
  readonly target: DevTarget;
}

export interface StoppedServers {
  /** Starts the ones that stopped again; `null` when none did. */
  readonly startAgain: (() => Promise<void>) | null;
  /** Whether some could not be stopped. */
  readonly failed: boolean;
}

export interface DevServerStore {
  /** Every known server of every checkout. */
  readonly entries: () => readonly DevServerEntry[];
  readonly find: (path: string, targetId: string) => DevTarget | undefined;
  readonly activeTargets: () => readonly DevTarget[];
  readonly primaryTarget: () => DevTarget | null;
  readonly runs: () => readonly DevServerRun[];
  /** Whether a server started from this chat is up. */
  readonly servesThread: (threadId: string) => boolean;
  readonly refresh: (worktreePath?: string | null) => Promise<readonly DevTarget[]>;
  readonly launch: (targetId: string, worktreePath?: string | null) => Promise<DevTarget | null>;
  readonly stop: (targetId: string, worktreePath?: string | null) => Promise<DevTarget | null>;
  /** Stops it if it is up and starts it again, for the chat and in the card of `run`, or else of its latest run. */
  readonly restart: (
    path: string,
    targetId: string,
    run?: DevServerRun,
  ) => Promise<DevTarget | null>;
  /** Stops every server that is up or on its way. */
  readonly stopAll: () => Promise<StoppedServers>;
  readonly openPreview: (target: DevTarget) => void;
  readonly focusTerminal: (ptyId: string) => void;
  readonly recordPreviewDismissed: (threadId: string, port: number) => void;
  readonly handleEvent: (event: DevServerAgentEvent) => void;
  readonly dispose: () => void;
}

/** The address a server answers on, for a desktop app the one of its web part. */
export function previewUrl(target: DevTarget): string | null {
  if (target.url) return target.url;
  const port = target.detectedPort ?? target.suppressedRendererPort;
  return port === undefined ? null : `http://127.0.0.1:${port}`;
}

function dismissKey(threadId: string, port: number): string {
  return `${threadId}:${port}`;
}

type Targets = Readonly<Record<string, readonly DevTarget[]>>;

/** Creates a reactive Solid 2.0 dev-server store for the workspace. */
export function useDevServerStore(options: CreateDevServerStoreOptions): DevServerStore {
  const [targetsByPath, setTargetsByPath] = createSignal<Targets>({}, EXTERNAL_STORE_SIGNAL);
  const [runs, setRuns] = createSignal<readonly DevServerRun[]>([], EXTERNAL_STORE_SIGNAL);

  const autoOpenedKeys = new Set<string>();
  const dismissedKeys = new Set<string>();
  /** Servers between the stop and the start of a restart: shown as starting, not as stopped. */
  const restarting = new Set<string>();
  /** Ended runs whose card a start has opened again, and when they ended, until the server is up. */
  const reopened = new Map<string, { readonly id: string; readonly endedAt: number }>();
  /** The last start or stop asked for of each server. An earlier one still under way gives way to it. */
  const latest = new Map<string, { readonly kind: 'start' | 'stop' }>();
  /** Starts the engine has not answered yet: a first one still shows its server as idle. */
  const launching = new Map<
    string,
    {
      readonly request: object;
      readonly path: string;
      readonly targetId: string;
      readonly threadId: string | undefined;
    }
  >();
  const ask = (key: string, kind: 'start' | 'stop'): { readonly kind: 'start' | 'stop' } => {
    const request = { kind };
    latest.set(key, request);
    return request;
  };

  const find = (path: string, targetId: string): DevTarget | undefined =>
    targetsByPath()[path]?.find((target) => target.id === targetId);

  const updatePath = (
    path: string,
    change: (list: readonly DevTarget[]) => readonly DevTarget[],
  ): void => {
    syncFlush(() => {
      const list = change(targetsByPath()[path] ?? []).map((target) =>
        target.status === 'idle' && restarting.has(serverKey(path, target.id))
          ? { ...target, status: 'starting' as const }
          : target,
      );
      setTargetsByPath((prev) => ({ ...prev, [path]: list }));
      setRuns((prev) => latestRuns(prev, path, list, restarting, Date.now()));
    });
  };

  const patchTarget = (path: string, updated: DevTarget): void =>
    updatePath(path, (list) =>
      list.some((item) => item.id === updated.id)
        ? list.map((item) => (item.id === updated.id ? updated : item))
        : [...list, updated],
    );

  const handleEvent = (event: DevServerAgentEvent): void => {
    switch (event.kind) {
      case 'dev_server_detected':
        updatePath(event.worktreePath, () => event.targets);
        return;
      case 'dev_server_ready': {
        patchTarget(event.worktreePath, event.target);
        const { target, port } = event;
        if (target.kind !== 'web' || !target.autoOpenPreview) return;
        if (target.suppressedRendererPort === port) return;

        const activeThreadId = options.getActiveThreadId();
        if (event.threadId) {
          if (activeThreadId && event.threadId !== activeThreadId) return;
        } else if (event.worktreePath !== options.getActiveWorktreePath()) return;

        const scopeThread = event.threadId ?? activeThreadId ?? 'default';
        const key = dismissKey(scopeThread, port);
        if (dismissedKeys.has(key) || autoOpenedKeys.has(key)) return;
        autoOpenedKeys.add(key);
        options.onOpenBrowserPreview(event.url, {
          preserveFocus: true,
          port,
          threadId: scopeThread,
        });
        return;
      }
      case 'dev_server_stopped':
        updatePath(event.worktreePath, (list) =>
          list.map((item) => {
            if (item.id !== event.targetId) return item;
            const { ptyId, threadId, startedAt, detectedPort: _, url: __, ...rest } = item;
            if (event.status !== 'error')
              return { ...rest, status: 'idle', errorMessage: undefined };
            // A crashed server keeps its place, its chat and its terminal, where the reason can be read.
            const { errorMessage } = event;
            return { ...rest, ptyId, threadId, startedAt, status: 'error', errorMessage };
          }),
        );
    }
  };

  const unsubscribe = options.ipc?.subscribeDevServerEvents?.(handleEvent);

  const entries = (): readonly DevServerEntry[] =>
    Object.entries(targetsByPath()).flatMap(([path, targets]) =>
      targets.map((target) => ({ path, target })),
    );

  const activeTargets = (): readonly DevTarget[] =>
    targetsByPath()[options.getActiveWorktreePath() ?? ''] ?? [];

  const primaryTarget = (): DevTarget | null => {
    const list = activeTargets();
    const inState = (status: DevTarget['status']): DevTarget | undefined =>
      list.find((target) => target.status === status);
    return inState('running') ?? inState('starting') ?? inState('error') ?? list[0] ?? null;
  };

  const distroOf = (path: string): { distro?: string } => {
    const distro = options.getDistro?.(path);
    return distro ? { distro } : {};
  };

  const refresh = async (worktreePath?: string | null): Promise<readonly DevTarget[]> => {
    const path = worktreePath ?? options.getActiveWorktreePath();
    if (!path || !options.ipc?.listDevServers) return [];
    const reply = await options.ipc.listDevServers({ worktreePath: path, ...distroOf(path) });
    updatePath(reply.worktreePath, () => reply.targets);
    return reply.targets;
  };

  /** Stops it in the engine, also as the first half of a restart. */
  const halt = async (path: string, targetId: string): Promise<DevTarget | null> => {
    if (!options.ipc?.stopDevServer) return null;
    const reply = await options.ipc.stopDevServer({ worktreePath: path, targetId });
    patchTarget(reply.worktreePath, reply.target);
    return reply.target;
  };

  const start = async (
    path: string,
    targetId: string,
    threadId: string | null | undefined,
    request: { readonly kind: 'start' | 'stop' },
  ): Promise<DevTarget | null> => {
    if (!options.ipc?.launchDevServer) return null;
    const key = serverKey(path, targetId);
    launching.set(key, { request, path, targetId, threadId: threadId ?? undefined });
    const reply = await options.ipc
      .launchDevServer({
        worktreePath: path,
        targetId,
        ...(threadId ? { threadId } : {}),
        ...distroOf(path),
      })
      .finally(() => {
        if (launching.get(key)?.request === request) launching.delete(key);
      });
    const last = latest.get(key);
    if (last !== request) {
      // The stop may have come before there was anything to stop.
      return last?.kind === 'stop' ? halt(path, targetId) : reply.target;
    }
    restarting.delete(key);
    reopened.delete(key);
    patchTarget(reply.worktreePath, reply.target);
    if (reply.target.ptyId) options.onPtyLaunched?.(reply.target.ptyId, reply.target);
    return reply.target;
  };

  /** Shows a server that did not start again as it is. `live`: it did not stop either. */
  const startFailed = async (path: string, targetId: string, live: boolean): Promise<void> => {
    const key = serverKey(path, targetId);
    restarting.delete(key);
    const was = reopened.get(key);
    if (was) {
      // It never ran again, so it still ended when it did.
      reopened.delete(key);
      const { id, endedAt } = was;
      syncFlush(() =>
        setRuns((prev) => prev.map((one) => (one.id === id ? { ...one, endedAt } : one))),
      );
    }
    await refresh(path).catch(() =>
      updatePath(path, (list) =>
        list.map((target) =>
          target.id === targetId && !live && target.status === 'starting'
            ? { ...target, status: 'idle' }
            : target,
        ),
      ),
    );
  };

  const launch = async (
    targetId: string,
    worktreePath?: string | null,
  ): Promise<DevTarget | null> => {
    const open = options.getActiveWorktreePath();
    const path = worktreePath ?? open;
    if (!path) return null;
    if (find(path, targetId)?.status === 'error') {
      // The crash is dealt with by starting anew here, so its card goes.
      syncFlush(() =>
        setRuns((prev) =>
          prev.filter(
            (run) =>
              run.endedAt !== undefined ||
              serverKey(run.path, run.targetId) !== serverKey(path, targetId),
          ),
        ),
      );
    }
    const key = serverKey(path, targetId);
    const request = ask(key, 'start');
    const threadId = path === open ? options.getActiveThreadId() : null;
    try {
      return await start(path, targetId, threadId, request);
    } catch (error) {
      // It overtook a restart, which leaves the cleaning up to it.
      if (latest.get(key) === request && restarting.has(key)) {
        await startFailed(path, targetId, false);
      }
      throw error;
    }
  };

  const stop = async (
    targetId: string,
    worktreePath?: string | null,
  ): Promise<DevTarget | null> => {
    const path = worktreePath ?? options.getActiveWorktreePath();
    if (!path) return null;
    const key = serverKey(path, targetId);
    ask(key, 'stop');
    restarting.delete(key);
    return halt(path, targetId);
  };

  /** Starts it for `threadId`, in the card of `run` or else of its last run there. */
  const resume = async (
    path: string,
    targetId: string,
    threadId: string | undefined,
    run?: DevServerRun,
  ): Promise<DevTarget | null> => {
    const key = serverKey(path, targetId);
    const request = ask(key, 'start');
    const givenUp = (): boolean => latest.get(key) !== request;
    const last =
      run ??
      runs().findLast(
        (one) => serverKey(one.path, one.targetId) === key && one.threadId === threadId,
      );
    let live = isLive(find(path, targetId));
    restarting.add(key);
    if (last) {
      if (last.endedAt !== undefined) reopened.set(key, { id: last.id, endedAt: last.endedAt });
      syncFlush(() =>
        setRuns((prev) =>
          prev.flatMap((one) => {
            if (one.id === last.id) return [{ ...one, endedAt: undefined }];
            // Another card may still show its crash, which this start deals with.
            const open = one.endedAt === undefined && serverKey(one.path, one.targetId) === key;
            return open ? [] : [one];
          }),
        ),
      );
    }
    try {
      if (live) {
        await halt(path, targetId);
        live = false;
      }
      if (givenUp()) return find(path, targetId) ?? null;
      return await start(path, targetId, threadId, request);
    } catch (error) {
      // A start asked for since then shows and reports how it went.
      if (givenUp() && latest.get(key)?.kind === 'start') return null;
      await startFailed(path, targetId, live);
      throw error;
    }
  };

  const restart: DevServerStore['restart'] = (path, targetId, run) => {
    if (run) return resume(path, targetId, run.threadId, run);
    const known = runs().findLast((one) => one.path === path && one.targetId === targetId);
    return resume(path, targetId, find(path, targetId)?.threadId ?? known?.threadId);
  };

  const stopAll = async (): Promise<StoppedServers> => {
    const up = entries()
      .filter(({ target }) => isLive(target))
      .map(({ path, target }) => {
        // Halfway through a restart the server has no chat, but its card does.
        const key = serverKey(path, target.id);
        const run = runs().find(
          (one) => one.endedAt === undefined && serverKey(one.path, one.targetId) === key,
        );
        return { path, targetId: target.id, threadId: target.threadId ?? run?.threadId };
      });
    const coming = [...launching].flatMap(([key, { request, ...one }]) =>
      latest.get(key) === request && !isLive(find(one.path, one.targetId)) ? [one] : [],
    );
    const live = [...up, ...coming];
    const results = await Promise.allSettled(
      live.map(({ path, targetId }) => stop(targetId, path)),
    );
    const stopped = live.filter((_, index) => results[index]?.status === 'fulfilled');
    const startAgain = async (): Promise<void> => {
      await Promise.all(
        stopped.map(({ path, targetId, threadId }) => resume(path, targetId, threadId)),
      );
    };
    return {
      startAgain: stopped.length > 0 ? startAgain : null,
      failed: stopped.length < live.length,
    };
  };

  return {
    entries,
    find,
    activeTargets,
    primaryTarget,
    runs,
    servesThread: (threadId) =>
      entries().some(({ target }) => target.threadId === threadId && isLive(target)),
    refresh,
    launch,
    stop,
    restart,
    stopAll,
    openPreview: (target) => {
      const url = previewUrl(target);
      const port = target.detectedPort ?? target.suppressedRendererPort;
      if (!url) return;
      options.onOpenBrowserPreview(url, {
        preserveFocus: false,
        ...(port !== undefined ? { port } : {}),
        threadId: options.getActiveThreadId() ?? 'default',
      });
    },
    focusTerminal: (ptyId) =>
      options.onFocusTerminal?.(
        ptyId,
        entries().find(({ target }) => target.ptyId === ptyId)?.target,
      ),
    recordPreviewDismissed: (threadId, port) => {
      dismissedKeys.add(dismissKey(threadId, port));
    },
    handleEvent,
    dispose() {
      unsubscribe?.();
    },
  };
}
