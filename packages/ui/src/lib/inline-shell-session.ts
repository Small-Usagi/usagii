import {
  INLINE_SHELL_MAX_UI_OUTPUT_BYTES,
  type InlineShellRun,
  type InlineShellStatus,
} from '@usagii/shared';
import type { ChatSessionIpc } from './engine-ipc';
import { createSyncedSignal } from './sync-signal';

/** What a runnable code block shows for its latest run. */
export interface CodeRunView {
  readonly runId: string;
  readonly threadId: string;
  readonly command: string;
  readonly status: InlineShellStatus;
  readonly exitCode: number | null;
  readonly output: string;
  readonly startedAt: number;
  readonly durationMs: number | null;
  readonly maskedSecretCount: number;
  readonly spilledArtifactId: string | null;
  readonly includeInNextPrompt: boolean;
  /** The turn the run was sent with; `null` while it can still join the next prompt. */
  readonly attachedToTurnId: string | null;
  readonly errorMessage?: string;
  /** False for a run loaded from history the engine no longer holds (toggle/stop do nothing). */
  readonly live: boolean;
}

export type InlineShellSessionIpc = Pick<
  ChatSessionIpc,
  'runInlineShell' | 'abortInlineShell' | 'setInlineShellInclude' | 'subscribeInlineShell'
>;

export interface InlineShellSession {
  /** True when the engine link offers inline shell runs. */
  readonly available: () => boolean;
  /** Latest run whose id starts with `prefix` (a code block's `cb:<turnId>:<index>:`). */
  latest(prefix: string): CodeRunView | undefined;
  run(input: {
    threadId: string;
    command: string;
    runId: string;
    approved?: boolean;
  }): Promise<void>;
  stop(threadId: string, runId: string): Promise<void>;
  setInclude(threadId: string, runId: string, include: boolean): Promise<void>;
  /** Seeds finished runs from a thread snapshot; live state for the same id wins. */
  hydrate(runs: readonly InlineShellRun[]): void;
  dispose(): void;
}

/** Run id for a code block run: unique per click, findable by the block's prefix after reload. */
export function codeBlockRunPrefix(turnId: string, blockIndex: number): string {
  return `cb:${turnId}:${blockIndex}:`;
}

export function newCodeBlockRunId(turnId: string, blockIndex: number): string {
  const nonce = Math.random().toString(36).slice(2, 10);
  return `${codeBlockRunPrefix(turnId, blockIndex)}${Date.now().toString(36)}${nonce}`;
}

function fromRun(run: InlineShellRun, live: boolean): CodeRunView {
  return {
    runId: run.runId,
    threadId: run.threadId,
    command: run.command,
    status: run.status,
    exitCode: run.exitCode,
    output: run.output,
    startedAt: run.startedAt,
    durationMs: run.durationMs,
    maskedSecretCount: run.maskedSecretCount,
    spilledArtifactId: run.spilledArtifactId,
    includeInNextPrompt: run.includeInNextPrompt,
    attachedToTurnId: run.attachedToTurnId,
    ...(run.errorMessage ? { errorMessage: run.errorMessage } : {}),
    live,
  };
}

/** A run loaded from history the engine no longer holds: non-terminal states become failed. */
function fromHistory(run: InlineShellRun): CodeRunView {
  const view = fromRun(run, false);
  if (run.status !== 'running' && run.status !== 'pending_approval') return view;
  return {
    ...view,
    status: 'failed',
    exitCode: null,
    errorMessage: view.errorMessage ?? 'The run was interrupted before it finished.',
  };
}

const outputEncoder = new TextEncoder();
const outputDecoder = new TextDecoder();

/**
 * Bounds live output to the engine's UI cap. Encoding is skipped while even the worst-case UTF-8
 * expansion of the code units fits (`<= 3` bytes per code unit); past it the head is kept, like the
 * engine's final run output.
 */
function capOutput(text: string): { readonly text: string; readonly capped: boolean } {
  if (text.length <= INLINE_SHELL_MAX_UI_OUTPUT_BYTES / 3) return { text, capped: false };
  const bytes = outputEncoder.encode(text);
  if (bytes.length <= INLINE_SHELL_MAX_UI_OUTPUT_BYTES) return { text, capped: false };
  let end = INLINE_SHELL_MAX_UI_OUTPUT_BYTES;
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return { text: outputDecoder.decode(bytes.subarray(0, end)), capped: true };
}

/**
 * @primitive InlineShellSession (`lib/inline-shell-session.ts`)
 * @invariants
 * - One mutable map of inline shell runs keyed by `runId`, paired with a synced revision signal,
 *   fed by `shell:event` pushes (live output), `shell:runInline.result` (final record) and thread
 *   snapshots (`hydrate`). Output updates mutate the entry and bump the revision, never copying
 *   the run map per chunk.
 * - Live output is capped at `INLINE_SHELL_MAX_UI_OUTPUT_BYTES`; chunks past the cap are ignored
 *   until the engine's final bounded run replaces the live string.
 * - Live state always wins over hydrated history for the same `runId`; a historical
 *   `running` / `pending_approval` run (engine restarted mid-run) hydrates as terminal `failed`.
 * - A link without `runInlineShell` reports `available() === false`; `run` records a failed row
 *   instead of returning silently.
 * - Controller-owned state: writes go through `createSyncedSignal`.
 * @consumers `AppShell` (creates it), `Timeline` → `MarkdownReplyBody` → `CodeBlockRun`
 */
export function createInlineShellSession(ipc: InlineShellSessionIpc): InlineShellSession {
  const runMap = new Map<string, CodeRunView>();
  const [revision, setRevision] = createSyncedSignal(0);
  const liveIds = new Set<string>();
  const cappedIds = new Set<string>();
  const bump = () => {
    setRevision((n) => n + 1);
  };

  const put = (runId: string, next: (prev: CodeRunView | undefined) => CodeRunView | undefined) => {
    const value = next(runMap.get(runId));
    if (!value) return;
    runMap.set(runId, value);
    bump();
  };

  const unsubscribe =
    ipc.subscribeInlineShell?.((event) => {
      liveIds.add(event.runId);
      if (event.kind === 'inline_shell_started') {
        cappedIds.delete(event.runId);
        put(event.runId, (prev) => ({
          runId: event.runId,
          threadId: event.threadId,
          command: event.command,
          status: 'running',
          exitCode: null,
          output: prev?.status === 'running' ? prev.output : '',
          startedAt: event.startedAt,
          durationMs: null,
          maskedSecretCount: 0,
          spilledArtifactId: null,
          includeInNextPrompt: event.includeInNextPrompt,
          attachedToTurnId: null,
          live: true,
        }));
      } else if (event.kind === 'inline_shell_chunk') {
        if (cappedIds.has(event.runId)) return;
        put(event.runId, (prev) => {
          if (!prev || prev.status !== 'running') return prev;
          const next = capOutput(prev.output + event.chunk);
          if (next.capped) cappedIds.add(event.runId);
          return next.text === prev.output ? prev : { ...prev, output: next.text };
        });
      } else {
        put(event.runId, (prev) =>
          prev
            ? {
                ...prev,
                status: event.status,
                exitCode: event.exitCode,
                ...(event.output !== undefined ? { output: event.output } : {}),
                durationMs: event.durationMs,
                maskedSecretCount: event.maskedSecretCount,
                spilledArtifactId: event.spilledArtifactId,
                includeInNextPrompt: event.includeInNextPrompt,
                ...(event.errorMessage ? { errorMessage: event.errorMessage } : {}),
              }
            : prev,
        );
      }
    }) ?? (() => {});

  return {
    available: () => typeof ipc.runInlineShell === 'function',
    latest(prefix) {
      revision();
      let best: CodeRunView | undefined;
      for (const view of runMap.values()) {
        if (!view.runId.startsWith(prefix)) continue;
        if (!best || view.startedAt >= best.startedAt) best = view;
      }
      return best;
    },
    async run({ threadId, command, runId, approved }) {
      if (!ipc.runInlineShell) {
        liveIds.add(runId);
        put(runId, () => ({
          runId,
          threadId,
          command,
          status: 'failed',
          exitCode: null,
          output: '',
          startedAt: Date.now(),
          durationMs: 0,
          maskedSecretCount: 0,
          spilledArtifactId: null,
          includeInNextPrompt: false,
          attachedToTurnId: null,
          errorMessage: 'Inline shell runs are unavailable.',
          live: false,
        }));
        return;
      }
      liveIds.add(runId);
      // Optimistic row so the block shows "Running" before the first push arrives.
      // When re-submitting a `pending_approval` run with `approved: true`, transition it back to
      // `running` so the incoming spawn reply and streamed chunks are not ignored.
      put(runId, (prev) => {
        if (prev && !(approved && prev.status === 'pending_approval')) return prev;
        return {
          runId,
          threadId,
          command,
          status: 'running',
          exitCode: null,
          output: '',
          startedAt: Date.now(),
          durationMs: null,
          maskedSecretCount: 0,
          spilledArtifactId: null,
          includeInNextPrompt: prev?.includeInNextPrompt ?? true,
          attachedToTurnId: null,
          live: true,
        };
      });
      try {
        const result = await ipc.runInlineShell({
          threadId,
          command,
          runId,
          ...(approved ? { approved: true } : {}),
        });
        const incoming = fromRun(result.run, true);
        put(runId, (prev) => {
          // `shell:runInline` replies as soon as the process spawns (`status: 'running'`).
          // Never clobber live chunks or an `inline_shell_completed` event that already landed.
          if (incoming.status === 'running' && prev) {
            if (prev.status !== 'running') return prev;
            return {
              ...incoming,
              output: prev.output.length > 0 ? prev.output : incoming.output,
            };
          }
          return incoming;
        });
      } catch (error) {
        put(runId, (prev) =>
          prev
            ? {
                ...prev,
                status: 'failed',
                errorMessage: error instanceof Error ? error.message : String(error),
              }
            : prev,
        );
      }
    },
    async stop(threadId, runId) {
      await ipc.abortInlineShell?.({ threadId, runId }).catch(() => undefined);
    },
    async setInclude(threadId, runId, include) {
      if (!ipc.setInlineShellInclude) return;
      put(runId, (prev) => (prev ? { ...prev, includeInNextPrompt: include } : prev));
      const result = await ipc
        .setInlineShellInclude({ threadId, runId, includeInNextPrompt: include })
        .catch(() => null);
      if (result) {
        put(runId, (prev) =>
          prev ? { ...prev, includeInNextPrompt: result.includeInNextPrompt } : prev,
        );
      }
    },
    hydrate(history) {
      let changed = false;
      for (const run of history) {
        if (liveIds.has(run.runId)) continue;
        runMap.set(run.runId, fromHistory(run));
        changed = true;
      }
      if (changed) bump();
    },
    dispose() {
      unsubscribe();
    },
  };
}
