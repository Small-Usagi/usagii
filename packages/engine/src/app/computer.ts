import { computerAbortKeysProblem } from '@usagii/shared';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import { AppError, type AppRouter } from './router';

/** Settings says every few seconds that it is still recording. */
const RECORDING_HOLD_MS = 8_000;

/**
 * @primitive attachComputer
 * @invariants
 * - `computer.openApps` asks the desktop host (`host.request` kind `windows.list`) for visible programs with an open
 *   window; answers are checked and deduplicated by id, sorted by name. A missing host answer is `unavailable`.
 * - `computer.abortKeys.check` only tries keys; saving them goes through `withStopKeys`, which has the last word.
 *   While Settings records keys, the host holds the stop shortcut for a few seconds at a time.
 * - Computer use settings live in the `computer` app setting (off by default, app rules, control and pause).
 * @consumers `registerComputerFeature`, `ComputerPage`, `packages/engine/test/app-computer.test.ts`
 */
export function attachComputer(deps: {
  readonly router: AppRouter;
  readonly listWindows: () => Promise<unknown>;
  readonly stopEverything: () => Promise<void>;
  readonly host: (kind: string, args: Record<string, unknown>) => Promise<unknown>;
}): void {
  deps.router.handle('computer.stopEverything', async () => {
    await deps.stopEverything();
    return {};
  });
  deps.router.handle('computer.abortKeys.check', async ({ keys }) => {
    const problem = computerAbortKeysProblem(keys);
    if (problem) return { problem };
    try {
      await deps.host('computer.abort_keys.check', { keys });
    } catch (error) {
      const code = error instanceof AppError ? error.code : '';
      if (code === 'host_abort_keys_taken') return { problem: 'taken' as const };
      // Not Windows: nothing to claim them from.
      if (code !== 'host_unsupported') throw new AppError('unavailable');
    }
    return { problem: null };
  });
  deps.router.handle('computer.abortKeys.recording', async ({ on }) => {
    await deps
      .host('computer.abort_keys.hold', { ms: on ? RECORDING_HOLD_MS : 0 })
      .catch(() => undefined);
    return {};
  });
  deps.router.handle('computer.openApps', async () => {
    let raw: unknown;
    try {
      raw = await deps.listWindows();
    } catch {
      throw new AppError('unavailable');
    }
    const entries = Array.isArray(raw) ? raw : [];
    const byId = new Map<string, { id: string; name: string; path?: string }>();
    for (const entry of entries) {
      if (typeof entry !== 'object' || entry === null) continue;
      const record = entry as { id?: unknown; name?: unknown; path?: unknown };
      if (typeof record.id !== 'string' || typeof record.name !== 'string') continue;
      const id = record.id.trim().slice(0, 160);
      const name = record.name.trim().slice(0, 160);
      if (!id || !name || byId.has(id)) continue;
      const path = typeof record.path === 'string' ? record.path : '';
      byId.set(id, { id, name, ...(path && path.length <= 1_024 ? { path } : {}) });
    }
    return {
      apps: [...byId.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 128),
    };
  });
}

/** Computer use: open windows from the desktop host and the saved access rules. */
export function registerComputerFeature(ctx: AppFeatureContext): AppFeatureHandle | undefined {
  attachComputer({
    router: ctx.router,
    listWindows: () => ctx.host.request('windows.list'),
    stopEverything: () => ctx.chat.abortAll(),
    host: (kind, args) => ctx.host.request(kind, args),
  });
  return undefined;
}
