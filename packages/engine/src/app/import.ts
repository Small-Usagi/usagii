import { Database } from 'bun:sqlite';
import {
  type ChatScan,
  importChats,
  importedChatHomes,
  pickChats,
  scanChats,
} from '../import/chat-importer';
import type { ChatSource } from '../import/chat-sources';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import { AppError, type AppRouter } from './router';

export interface ImportDeps {
  readonly router: AppRouter;
  readonly principalId: string;
  /** Projects of the sessions other profiles share, by project id. */
  readonly sharedHomes?: () => Promise<Record<string, string[]>>;
  /** A connection of its own, closed after each scan or import. */
  readonly openDb: () => Database;
  readonly home?: string;
  readonly sources?: readonly ChatSource[];
}

/**
 * @primitive registerImportFeature (chats of other agents)
 * @invariants
 * - `import.scan` and `import.start` answer at once; results arrive as events. One of them runs at a time (`busy`).
 * - Only folders of the last scan can be imported (`not_found` otherwise), so the window can't point it elsewhere.
 * - `import.found` and `import.finished` always follow, also when something went wrong.
 * - Shutdown stops after the chat being written and waits for it.
 * @consumers `features.ts`, `packages/engine/test/app-import.test.ts`
 */
export function attachImport(deps: ImportDeps): AppFeatureHandle {
  const { router, principalId } = deps;
  let scan: ChatScan | undefined;
  let running: Promise<void> | undefined;
  let stop = new AbortController();

  const run = (work: (db: Database) => Promise<void>): void => {
    stop = new AbortController();
    running = (async () => {
      const db = deps.openDb();
      try {
        await work(db);
      } finally {
        db.close();
      }
    })()
      .catch((error) => console.error('[import] failed', error))
      .finally(() => {
        running = undefined;
      });
  };

  router.handle('import.scan', () => {
    if (running) throw new AppError('busy');
    run(async (db) => {
      scan = undefined;
      try {
        scan = await scanChats({ db, principalId, home: deps.home, sources: deps.sources });
      } finally {
        router.emit('import.found', {
          projects: (scan?.projects ?? []).map(({ items: _items, ...project }) => project),
          failedSources: [...(scan?.failedSources ?? [])],
        });
      }
    });
    return {};
  });

  router.handle('import.start', (pick) => {
    if (running) throw new AppError('busy');
    const items = scan ? pickChats(scan, pick) : [];
    if (!scan || items.length === 0) throw new AppError('not_found');
    const picked = new Set(items);
    const progress = new Map(
      scan.projects.flatMap((project) => {
        const own = project.items.filter((item) => picked.has(item));
        const { folder, sources } = project;
        const state = { folder, sources, done: 0, total: own.length, added: 0 };
        return own.map((item) => [item, state] as const);
      }),
    );
    run(async (db) => {
      let result = {
        projects: 0,
        chats: 0,
        turns: 0,
        skipped: 0,
        failed: items.length,
        stopped: true,
      };
      try {
        result = await importChats({
          db,
          principalId,
          items,
          signal: stop.signal,
          onProgress: (done, item, added) => {
            const project = progress.get(item);
            if (!project) return;
            project.done += 1;
            if (added) project.added += 1;
            router.emit('import.progress', { done, total: items.length, project: { ...project } });
          },
        });
      } finally {
        const { turns: _turns, ...summary } = result;
        // The scan is older than what is here now.
        scan = undefined;
        router.emit('import.finished', summary);
      }
    });
    return { total: items.length };
  });

  router.handle('import.stop', () => {
    stop.abort();
    return {};
  });

  router.handle('import.homes', async () => {
    const shared = (await deps.sharedHomes?.()) ?? {};
    const db = deps.openDb();
    try {
      const projects: Record<string, string[]> = { ...shared };
      for (const [id, chats] of Object.entries(importedChatHomes(db, principalId))) {
        projects[id] = [...new Set([...chats, ...(projects[id] ?? [])])];
      }
      return { projects };
    } finally {
      db.close();
    }
  });

  return {
    async dispose() {
      stop.abort();
      await running;
    },
  };
}

/** Looks for chats of other agents on this computer and brings the picked ones in. */
export function registerImportFeature(ctx: AppFeatureContext): AppFeatureHandle {
  return attachImport({
    router: ctx.router,
    principalId: ctx.principalId,
    sharedHomes: () => ctx.sharedSettings.sessionHomes().catch(() => ({})),
    openDb: () => {
      // The worker already migrated the schema.
      const db = new Database(ctx.dbPath, { strict: true });
      db.run('PRAGMA busy_timeout = 5000');
      db.run('PRAGMA foreign_keys = ON');
      return db;
    },
  });
}
