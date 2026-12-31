import type { DevTarget } from '@usagii/shared';
import { createContext, createEffect, createSignal, useContext } from 'solid-js';
import type { usePrimitiveTranslate } from '../../primitives';
import type { DevServerEntry, DevServerStore } from './useDevServerStore';

/** What the shell gives every dev server view. */
export interface DevServersHost {
  readonly store: DevServerStore;
  /** The project a checkout belongs to, with the folder's name for a worktree. */
  readonly placeOf: (path: string) => string;
  /** Whether to offer a server there that is not running: a project's own folder, or the checkout that is open. */
  readonly offers: (path: string) => boolean;
  readonly sessionTitle: (threadId: string) => string | undefined;
  readonly openSession: (threadId: string) => void;
  readonly openDrawer: () => void;
  /** Whether the drawer shows. Closed, it stays mounted. */
  readonly drawerOpen: () => boolean;
  /** The folders of all projects: `undefined` until they were read, which is after the shell shows; `null` when that failed. */
  readonly folders: () => readonly string[] | null | undefined;
  /** Reads them again. */
  readonly readFolders: () => void;
  /** Puts the crash into the message box of the session that started the server, or else the open one, without sending it. */
  readonly askToFix: (entry: DevServerEntry) => void;
  /** Says so when work on a server fails. */
  readonly report: (work: Promise<unknown>) => void;
  readonly stopAll: () => void;
}

export const DevServersContext = createContext<DevServersHost | null>(null);

/** Call it in a component body. */
export function useDevServers(): DevServersHost {
  const host = useContext(DevServersContext);
  if (!host) throw new Error('useDevServers: no DevServersContext above this component');
  return host;
}

type Translate = ReturnType<typeof usePrimitiveTranslate>;

const MINUTE_MS = 60_000;
const CLOCK_MS = 10_000;

/** The time, moving on every ten seconds while `running`. Call it in a component body. */
export function useClock(running: () => boolean): () => number {
  const [now, setNow] = createSignal(Date.now());
  createEffect(running, (on) => {
    if (!on) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => clearInterval(timer);
  });
  return now;
}

/** "12 min" or "1 h 4 min"; nothing under a minute. */
export function spanText(t: Translate, ms: number): string | null {
  const minutes = Math.floor(ms / MINUTE_MS);
  if (minutes < 1) return null;
  if (minutes < 60) return t('devserver.minutes', { minutes: String(minutes) });
  return t('devserver.hours', {
    hours: String(Math.floor(minutes / 60)),
    minutes: String(minutes % 60),
  });
}

export function statusText(t: Translate, target: DevTarget | undefined, now: number): string {
  if (target?.status === 'running') {
    const span = spanText(t, now - (target.startedAt ?? now));
    return span ? t('devserver.runningFor', { time: span }) : t('devserver.running');
  }
  if (target?.status === 'starting') return t('devserver.starting');
  return t(target?.status === 'error' ? 'devserver.crashed' : 'devserver.idle');
}
