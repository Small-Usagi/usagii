import type { UpdateCheck, UpdateRelease, UpdateState } from '@usagii/shared';
import { createMemo, createSignal, onCleanup } from 'solid-js';
import type { SupportedLocale } from '../i18n/types';
import { useAppRpc } from './app-rpc';

export type UpdateMoment =
  | 'unknown'
  | 'idle'
  | 'checking'
  | 'current'
  | 'updated'
  | 'offline'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'busy'
  | 'waiting'
  | 'installing'
  | 'refused'
  | 'failed';

const LIT: Readonly<Record<UpdateMoment, number>> = {
  unknown: 0,
  // Half: nobody knows yet whether there is something newer.
  idle: 0.5,
  checking: 0.5,
  current: 1,
  updated: 1,
  offline: 0,
  available: 0.12,
  downloading: 0,
  ready: 1,
  busy: 1,
  waiting: 1,
  installing: 1,
  refused: 0,
  failed: 0,
};

const NOTHING: UpdateState = { phase: 'none', working: 0 };
/** An answer that never comes must not leave the button spinning. */
const CHECK_TIMEOUT_MS = 20_000;

/** Where updates stand right now, for the title bar and the Updates and About pages. */
export function createUpdateStatus() {
  const rpc = useAppRpc();
  const [version, setVersion] = createSignal('');
  const [releases, setReleases] = createSignal<readonly UpdateRelease[]>([]);
  const [canInstall, setCanInstall] = createSignal(false);
  const [updatedFrom, setUpdatedFrom] = createSignal<string>();
  const [state, setState] = createSignal<UpdateState>(NOTHING);
  const [last, setLast] = createSignal<UpdateCheck>();
  const [checking, setChecking] = createSignal(false);
  const [unknown, setUnknown] = createSignal(false);
  const [backupFailed, setBackupFailed] = createSignal(false);
  let alive = true;
  let seq = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const stopChecking = (): void => {
    clearTimeout(timer);
    setChecking(false);
  };
  const load = (): void => {
    const mine = ++seq;
    void rpc.call('updates.info', {}).then(
      (info) => {
        if (!alive || mine !== seq) return;
        setVersion(info.version);
        setReleases(info.releases);
        setCanInstall(info.canInstall);
        setUpdatedFrom(info.updatedFrom);
        setState(info.state);
        setLast(info.last);
        setUnknown(false);
      },
      () => {
        if (alive && mine === seq) setUnknown(true);
      },
    );
  };
  const stops = [
    rpc.on('updates.checked', () => {
      setBackupFailed(false);
      stopChecking();
      load();
    }),
    rpc.on('updates.state', (next) => {
      setBackupFailed(false);
      setState(next);
    }),
    // Another channel forgets what the last check found.
    rpc.on('settings.changed', ({ key }) => {
      if (key === 'updates') load();
    }),
    rpc.onReconnect(() => {
      setBackupFailed(false);
      stopChecking();
      load();
    }),
  ];
  load();
  onCleanup(() => {
    alive = false;
    clearTimeout(timer);
    for (const stop of stops) stop();
  });

  const moment = createMemo((): UpdateMoment => {
    const { phase, working } = state();
    if (phase === 'ready') return working > 0 ? 'busy' : 'ready';
    if (phase !== 'none') return phase;
    if (checking()) return 'checking';
    if (unknown()) return 'unknown';
    const status = last()?.status;
    if (status === 'available' || status === 'offline') return status;
    if (updatedFrom()) return 'updated';
    return status ?? 'idle';
  });
  const progress = (): number | undefined => {
    const { received = 0, total } = state();
    return total ? Math.min(1, received / total) : undefined;
  };

  return {
    version,
    releases,
    canInstall,
    updatedFrom,
    state,
    last,
    backupFailed,
    moment,
    /** The version the moment is about. */
    target: (): string => state().version ?? last()?.version ?? '',
    progress,
    lit: (): number =>
      moment() === 'downloading' ? 0.02 + 0.98 * (progress() ?? 0) : LIT[moment()],
    release: (which: string): UpdateRelease | undefined =>
      releases().find((entry) => entry.version === which),
    check(): void {
      if (checking()) return;
      setBackupFailed(false);
      setChecking(true);
      timer = setTimeout(stopChecking, CHECK_TIMEOUT_MS);
      void rpc.call('updates.check', {}).catch(() => {
        if (!alive) return;
        stopChecking();
        setLast({ status: 'offline', checkedAt: Date.now() });
      });
    },
    /** Downloads inside Usagii, or opens the download page where this copy can't update itself. */
    download(): void {
      setBackupFailed(false);
      const url = last()?.url;
      if (canInstall()) void rpc.call('updates.download', {}).catch(load);
      else if (url) void rpc.call('updates.open', { url }).catch(() => undefined);
    },
    cancel(): void {
      setBackupFailed(false);
      void rpc.call('updates.cancel', {}).catch(load);
    },
    install(when: 'now' | 'idle', stopAgents = false): void {
      setBackupFailed(false);
      void rpc.call('updates.install', { when, stopAgents }).catch((error) => {
        if (!alive) return;
        const code = (error as { readonly code?: unknown } | null)?.code;
        setBackupFailed(code === 'backup_failed');
        load();
      });
    },
  };
}
export type UpdateStatus = ReturnType<typeof createUpdateStatus>;

/** A release's date. One without a time is a calendar day, the same everywhere. */
export function formatDate(date: string, locale: SupportedLocale): string {
  const at = Date.parse(date);
  if (Number.isNaN(at)) return '';
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    ...(date.length === 10 ? { timeZone: 'UTC' } : {}),
  }).format(at);
}

export function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${bytes} B`;
}

export function formatWhen(at: number, locale: SupportedLocale): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(at);
}
