import { Database } from 'bun:sqlite';
import { createAcpStore } from '../../src/db/acp-store';
import { createCheckpointStore } from '../../src/db/checkpoint-store';
import { createContextStore } from '../../src/db/context-store';
import { createExtensibilityStore } from '../../src/db/extensibility-store';
import { runMigrations } from '../../src/db/migrations';
import { MIGRATIONS } from '../../src/db/migrations/index';
import { createProjectStore } from '../../src/db/project-store';
import { createProviderStore } from '../../src/db/provider-store';
import { callStoreMethod } from '../../src/db/store-dispatch';
import { createThreadOpsStore } from '../../src/db/thread-ops-store';
import { createTurnStore } from '../../src/db/turn-store';
import type { SqliteWorkerClient } from '../../src/db/worker-client';

/**
 * The real stores over an in-memory database, behind the calls `DurableChatService` makes to
 * `SqliteWorkerClient`. The worker itself opens Windows paths only; this runs on every host.
 */
export function memoryWorker(): {
  readonly db: Database;
  readonly worker: SqliteWorkerClient;
} {
  const db = new Database(':memory:', { strict: true });
  db.run('PRAGMA foreign_keys = ON');
  runMigrations(db, MIGRATIONS);
  let last = Date.now();
  // Never the same time twice, so "newest first" is always decided.
  const now = (): number => {
    last = Math.max(last + 1, Date.now());
    return last;
  };
  const over =
    (store: object, op: string) =>
    async (method: string, input?: unknown): Promise<unknown> =>
      structuredClone(await callStoreMethod(store, method, structuredClone(input), op));
  const worker = {
    turn: over(createTurnStore(db, now), 'turnOp'),
    threadOp: over(createThreadOpsStore(db, now), 'threadOp'),
    acpOp: over(createAcpStore(db, now), 'acpOp'),
    contextOp: over(createContextStore(db, now), 'contextOp'),
    checkpointOp: over(createCheckpointStore(db, now), 'checkpointOp'),
    providerOp: over(createProviderStore(db, now), 'providerOp'),
    projectOp: over(createProjectStore(db, now), 'projectOp'),
    extensibilityOp: over(createExtensibilityStore(db, now), 'extensibilityOp'),
  };
  return { db, worker: worker as unknown as SqliteWorkerClient };
}
