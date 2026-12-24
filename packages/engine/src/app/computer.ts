import type { AppFeatureContext, AppFeatureHandle } from './features';
import { AppError, type AppRouter } from './router';

/**
 * @primitive attachComputer
 * @invariants
 * - `computer.openApps` asks the desktop host (`host.request` kind `windows.list`) for visible programs with an open
 *   window; answers are checked and deduplicated by id, sorted by name. A missing host answer is `unavailable`.
 * - Computer use settings live in the `computer` app setting (off by default, app rules, control and pause).
 * @consumers `registerComputerFeature`, `ComputerPage`, `packages/engine/test/app-computer.test.ts`
 */
export function attachComputer(deps: {
  readonly router: AppRouter;
  readonly listWindows: () => Promise<unknown>;
}): void {
  deps.router.handle('computer.openApps', async () => {
    let raw: unknown;
    try {
      raw = await deps.listWindows();
    } catch {
      throw new AppError('unavailable');
    }
    const entries = Array.isArray(raw) ? raw : [];
    const byId = new Map<string, string>();
    for (const entry of entries) {
      if (typeof entry !== 'object' || entry === null) continue;
      const record = entry as { id?: unknown; name?: unknown };
      if (typeof record.id !== 'string' || typeof record.name !== 'string') continue;
      const id = record.id.trim().slice(0, 160);
      const name = record.name.trim().slice(0, 160);
      if (!id || !name || byId.has(id)) continue;
      byId.set(id, name);
    }
    return {
      apps: [...byId.entries()]
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  });
}

/** Computer use: open windows from the desktop host and the saved access rules. */
export function registerComputerFeature(ctx: AppFeatureContext): AppFeatureHandle | undefined {
  attachComputer({
    router: ctx.router,
    listWindows: () => ctx.host.request('windows.list'),
  });
  return undefined;
}
