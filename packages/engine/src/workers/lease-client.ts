import type { SqliteWorkerClient } from '../db/worker-client';
import type {
  AcquireLeaseInput,
  LeaseGrant,
  WorkerLeaseManager,
  WorkerLeasePort,
} from './lease-manager';

/** The lease calls the SQLite worker answers (`leaseOp`), each with one message-sized input. */
export function createLeaseOps(manager: WorkerLeaseManager) {
  return {
    acquireAll: (inputs: readonly AcquireLeaseInput[]) => manager.acquireAll(inputs),
    renewAll: (input: {
      readonly workerId: string;
      readonly grants: readonly LeaseGrant[];
      readonly ttlMs?: number;
    }) => manager.renewAll(input.workerId, input.grants, input.ttlMs),
    releaseAllForWorker: (workerId: string) => manager.releaseAllForWorker(workerId),
  };
}

/**
 * @primitive createWorkerLeaseClient
 * @invariants Sends every lease call to the one `WorkerLeaseManager` in the SQLite worker, in call
 * order. A conflict or a lost lease is a normal answer; only a database failure rejects.
 * @consumers `main.ts` and `DurableChatService` (via `workerLeaseClientIfSupported`), which hand it to
 * `SubagentOrchestrator`
 */
export function createWorkerLeaseClient(
  worker: Pick<SqliteWorkerClient, 'leaseOp'>,
): WorkerLeasePort {
  return {
    acquireAll: (inputs) => worker.leaseOp('acquireAll', inputs),
    renewAll: (workerId, grants, ttlMs) => worker.leaseOp('renewAll', { workerId, grants, ttlMs }),
    releaseAllForWorker: (workerId) => worker.leaseOp('releaseAllForWorker', workerId),
  };
}

/** A lease client, or `undefined` for a worker double without `leaseOp`. */
export function workerLeaseClientIfSupported(
  worker: Partial<Pick<SqliteWorkerClient, 'leaseOp'>>,
): WorkerLeasePort | undefined {
  return typeof worker.leaseOp === 'function'
    ? createWorkerLeaseClient(worker as Pick<SqliteWorkerClient, 'leaseOp'>)
    : undefined;
}
