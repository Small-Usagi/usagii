import type { AppEventData, ImportProject, ImportSource } from '@usagii/shared';
import type { Accessor } from 'solid-js';
import { AppCallError, type AppRpc } from './app-rpc';
import { createSyncedSignal } from './sync-signal';

export type ImportResult = AppEventData<'import.finished'>;

export type ImportState =
  | { readonly phase: 'idle' | 'scanning' | 'scanFailed' }
  | {
      readonly phase: 'pick';
      readonly projects: readonly ImportProject[];
      readonly failedSources: readonly ImportSource[];
    }
  | {
      readonly phase: 'importing';
      readonly done: number;
      readonly total: number;
      readonly stopping: boolean;
    }
  | { readonly phase: 'done'; readonly result: ImportResult };

export interface ImportSession {
  readonly state: Accessor<ImportState>;
  /** Project of every imported chat, by chat id. */
  readonly homes: Accessor<Readonly<Record<string, string>>>;
  /** Looks for chats, unless an import is still running: then its progress stays. */
  scan(): void;
  start(folders: (string | null)[], recentOnly: boolean, total: number): void;
  stop(): void;
  loadHomes(): Promise<void>;
  dispose(): void;
}

/**
 * @primitive createImportSession
 * @invariants
 * - Outlives the window, so closing it does not stop an import and reopening it shows the progress.
 * - Follows the engine's events, also for a search or import it did not start itself (after a reload).
 * - `onFinished` runs once the project of each new chat is known.
 * @consumers `AppShell`, `ImportDialog`
 */
export function createImportSession(
  rpc: AppRpc,
  onFinished: (result: ImportResult) => void,
): ImportSession {
  const [state, setState] = createSyncedSignal<ImportState>({ phase: 'idle' });
  const [homes, setHomes] = createSyncedSignal<Readonly<Record<string, string>>>({});

  const loadHomes = async (): Promise<void> => {
    try {
      const { projects } = await rpc.call('import.homes');
      setHomes(
        Object.fromEntries(
          Object.entries(projects).flatMap(([projectId, threadIds]) =>
            threadIds.map((threadId) => [threadId, projectId]),
          ),
        ),
      );
    } catch {
      // The chats show without a project until the next start.
    }
  };

  const scan = (): void => {
    if (state().phase === 'importing' || state().phase === 'scanning') return;
    setState({ phase: 'scanning' });
    rpc.call('import.scan').catch((error: unknown) => {
      // Busy: a search or import from before a reload; its events follow.
      if (error instanceof AppCallError && error.code === 'busy') return;
      if (state().phase === 'scanning') setState({ phase: 'scanFailed' });
    });
  };

  const stops = [
    rpc.on('import.found', ({ projects, failedSources }) =>
      setState({ phase: 'pick', projects, failedSources }),
    ),
    rpc.on('import.progress', ({ done, total }) =>
      setState((now) => ({
        phase: 'importing',
        done,
        total,
        stopping: now.phase === 'importing' && now.stopping,
      })),
    ),
    rpc.on('import.finished', (result) => {
      setState({ phase: 'done', result });
      void loadHomes().then(() => onFinished(result));
    }),
    // The engine restarted, and whatever ran went with it.
    rpc.onReconnect(() => {
      const { phase } = state();
      if (phase === 'scanning' || phase === 'importing') setState({ phase: 'scanFailed' });
      else if (phase === 'pick') setState({ phase: 'idle' });
      void loadHomes();
    }),
  ];

  return {
    state,
    homes,
    scan,
    start(folders, recentOnly, total) {
      setState({ phase: 'importing', done: 0, total, stopping: false });
      rpc.call('import.start', { folders, recentOnly }).catch(() => {
        if (state().phase === 'importing') setState({ phase: 'scanFailed' });
      });
    },
    stop() {
      setState((now) => (now.phase === 'importing' ? { ...now, stopping: true } : now));
      rpc.call('import.stop').catch(() => undefined);
    },
    loadHomes,
    dispose() {
      for (const stop of stops) stop();
    },
  };
}
