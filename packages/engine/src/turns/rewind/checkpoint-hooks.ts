import type { WritePreparation } from '../../acp/worktree-broker';
import type { AcpApprovedPermissionCall } from '../../adapters/acp/acp-adapter';
import type { TurnCheckpointStore } from '../../checkpoints/turn-checkpoint-store';
import type { CheckpointManager } from '../../git/checkpoint-manager';
import { isMutatingCommand } from '../../git/command-classifier';
import { isFileWriteTool } from '../../orchestrator/tool-aliases';

/** What one ACP turn calls around its writes, commands and approved native edits. */
export interface CheckpointHooks {
  readonly onBeforeWrite: (safePath: string) => Promise<WritePreparation>;
  readonly onBeforeTerminal: (commandLine: string) => Promise<WritePreparation | undefined>;
  readonly onBeforeApprovedPermission: (call: AcpApprovedPermissionCall) => Promise<void>;
  readonly onApprovedPermissionReleased: (call: AcpApprovedPermissionCall) => void;
  readonly onApprovedPermissionCancelled: (call: AcpApprovedPermissionCall) => Promise<void>;
}

/** True when a native (non-brokered) tool call is about to edit files or run a mutating command. */
function isMutatingToolCall(call: {
  readonly name: string;
  readonly arguments: Record<string, unknown>;
}): boolean {
  const kind = typeof call.arguments.kind === 'string' ? call.arguments.kind : '';
  // Brokered writes/commands are snapshotted by the broker hooks themselves.
  if (kind === 'fs.write' || kind === 'terminal.exec') return false;
  if (kind === 'edit' || kind === 'delete' || kind === 'move') return true;
  if (kind === 'execute') {
    const title = typeof call.arguments.title === 'string' ? call.arguments.title : '';
    // Unwrap backticks only when the entire title is one quoted command; a mixed title such as
    // "Run `cat a.txt` then `rm -f b.txt`" is classified as a whole (fail closed).
    const wholeQuoted = title.trim().match(/^`([^`]+)`$/)?.[1];
    return isMutatingCommand(wholeQuoted ?? title);
  }
  return isFileWriteTool(call.name);
}

/**
 * @primitive createCheckpointHooks
 * Snapshot hooks for one ACP turn: the turn's single shadow checkpoint is taken at the first
 * brokered write, mutating terminal command, or native edit/execute permission request. A
 * capture failure never blocks the mutation.
 *
 * Every capture before a brokered write or native permission is provisional (`release: false`)
 * until the mutation commits; the checkpoint is marked released (`markReleased`) only then.
 *
 * - Brokered writes: `onBeforeWrite` captures the file with `capturePreEditDetailed` (legacy
 *   per-file fallback when no checkpoint exists or the file itself was not captured) and returns
 *   a `WritePreparation`: `commit` (the broker attempted the write) marks the checkpoint
 *   released; `cancel` (a stop won before the write) discards it via `discardIfUnreleased`.
 * - Mutating brokered terminals: `ensureCheckpoint({ release: true })`.
 * - Native permissions (edit/delete/move/mutating execute): `onBeforeApprovedPermission`
 *   finishes all async preparation — `ensureCheckpoint` without release plus a non-releasing
 *   first-touch capture of every file the request names (`call.paths`), for Git and `blobs`
 *   checkpoints alike. `onApprovedPermissionReleased` is synchronous: it marks the checkpoint
 *   released and captures uncaptured named files into the legacy store (which cannot be
 *   discarded, so only then). `onApprovedPermissionCancelled` drops only that request's
 *   preparation.
 * - A cancel discards (`discardIfUnreleased`) only once no other provisional write or native
 *   request of the turn is pending; the manager itself keeps a checkpoint any mutation was
 *   released against, so a later mutation never reuses a stale or missing baseline.
 */
export function createCheckpointHooks(
  { manager, files }: { readonly manager: CheckpointManager; readonly files: TurnCheckpointStore },
  input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly worktreeRoot: string;
    readonly distro?: string;
  },
): CheckpointHooks {
  const base = {
    threadId: input.threadId,
    turnId: input.turnId,
    worktreeRoot: input.worktreeRoot,
    ...(input.distro ? { distro: input.distro } : {}),
  };
  /** Provisional captures: `true` when the shadow checkpoint holds the file's pre-edit state. */
  const captureProvisional = async (filePath: string): Promise<boolean> => {
    const res = await manager
      .capturePreEditDetailed({ ...base, filePath, release: false })
      .catch(() => ({ record: null, captured: false }));
    return res.record !== null && res.captured;
  };
  /**
   * The legacy entry's manifest key (its capture-time `relativePath`) and whether this call created
   * it; `null` when the capture failed.
   */
  const captureLegacy = (filePath: string): { key: string; created: boolean } | null => {
    try {
      const res = files.capturePreEditDetailed({ ...base, filePath });
      return { key: res.snapshot.relativePath, created: res.created };
    } catch {
      // Best effort: the write proceeds; rewind will report the file as not captured.
      return null;
    }
  };
  /**
   * Legacy entries captured for brokered writes not yet committed, per path: the entry is
   * published for good once any write holding it commits, and removed when the last holder is
   * cancelled without a commit (the broker never wrote, so a rewind must not restore it). Keyed by
   * the capture-time manifest key, so a path replaced by a link meanwhile cannot redirect the
   * discard to another file's entry. A released native edit of the same file commits the entry.
   */
  const legacyProvisional = new Map<string, { holders: number; committed: boolean }>();
  const releaseLegacy = (key: string, committed: boolean): void => {
    const entry = legacyProvisional.get(key);
    if (!entry) return;
    entry.holders -= 1;
    if (committed) entry.committed = true;
    if (entry.holders > 0) return;
    legacyProvisional.delete(key);
    if (entry.committed) return;
    try {
      files.discardPreEdit({ ...base, relativePath: key });
    } catch {
      // Best effort: a leftover entry only means rewind may restore pre-edit bytes.
    }
  };
  /** Provisional writes / native requests prepared but neither committed nor cancelled. */
  let pending = 0;
  const settle = (): void => {
    pending = Math.max(0, pending - 1);
  };
  const commit = (): void => {
    settle();
    manager.markReleased(input.threadId, input.turnId);
  };
  const cancel = async (): Promise<void> => {
    settle();
    // Another write/request may still be about to mutate against this baseline.
    if (pending > 0) return;
    await manager.discardIfUnreleased(input.threadId, input.turnId);
  };
  /** Per native call object (primary) and callId fallback (for tests constructing fresh objects). */
  const nativePreparedByObj = new WeakMap<AcpApprovedPermissionCall, string[]>();
  const nativePreparedById = new Map<string, string[][]>();
  const takePrepared = (call: AcpApprovedPermissionCall): string[] | null => {
    const byObj = nativePreparedByObj.get(call);
    if (byObj !== undefined) {
      nativePreparedByObj.delete(call);
      if (call.callId) {
        const queue = nativePreparedById.get(call.callId);
        if (queue) {
          const idx = queue.indexOf(byObj);
          if (idx >= 0) queue.splice(idx, 1);
          if (queue.length === 0) nativePreparedById.delete(call.callId);
        }
      }
      return byObj;
    }
    if (!call.callId) return null;
    const queue = nativePreparedById.get(call.callId);
    const head = queue?.shift() ?? null;
    if (queue && queue.length === 0) nativePreparedById.delete(call.callId);
    return head;
  };
  const isNativeMutation = (call: AcpApprovedPermissionCall): boolean =>
    isMutatingToolCall({
      name: call.name,
      arguments: { title: call.title, kind: call.kind },
    });
  return {
    onBeforeWrite: async (safePath) => {
      pending += 1;
      // The legacy fallback runs before the write: it must hold the pre-edit bytes. It stays
      // provisional until the broker commits this write.
      let legacyKey: string | null = null;
      if (!(await captureProvisional(safePath))) {
        const legacy = captureLegacy(safePath);
        const entry = legacy ? legacyProvisional.get(legacy.key) : undefined;
        if (legacy && entry) {
          entry.holders += 1;
          legacyKey = legacy.key;
        } else if (legacy?.created) {
          legacyProvisional.set(legacy.key, { holders: 1, committed: false });
          legacyKey = legacy.key;
        }
      }
      return {
        commit: () => {
          if (legacyKey !== null) releaseLegacy(legacyKey, true);
          commit();
        },
        cancel: async () => {
          if (legacyKey !== null) releaseLegacy(legacyKey, false);
          await cancel();
        },
      };
    },
    onBeforeTerminal: async (commandLine) => {
      if (!isMutatingCommand(commandLine)) return undefined;
      pending += 1;
      await manager.ensureCheckpoint(base);
      return { commit, cancel };
    },
    onBeforeApprovedPermission: async (call) => {
      if (!isNativeMutation(call)) return;
      pending += 1;
      const uncaptured: string[] = [];
      nativePreparedByObj.set(call, uncaptured);
      if (call.callId) {
        const queue = nativePreparedById.get(call.callId) ?? [];
        queue.push(uncaptured);
        nativePreparedById.set(call.callId, queue);
      }
      const record = await manager.ensureCheckpoint(base);
      for (const filePath of call.paths ?? []) {
        if (!record || !(await captureProvisional(filePath))) uncaptured.push(filePath);
      }
    },
    onApprovedPermissionReleased: (call) => {
      if (!isNativeMutation(call)) return;
      const uncaptured = takePrepared(call);
      if (uncaptured === null) {
        manager.markReleased(input.threadId, input.turnId);
        return;
      }
      commit();
      for (const filePath of uncaptured) {
        const legacy = captureLegacy(filePath);
        // The native edit has been applied: a provisional entry a brokered write still holds for
        // this file is now needed by it too, so a later broker cancel must not discard it.
        const entry = legacy ? legacyProvisional.get(legacy.key) : undefined;
        if (entry) entry.committed = true;
      }
    },
    onApprovedPermissionCancelled: async (call) => {
      if (!isNativeMutation(call)) return;
      if (takePrepared(call) === null) return;
      await cancel();
    },
  };
}
