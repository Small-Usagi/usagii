import type { InlineShellRun, InlineShellStatus } from '@usagii/shared';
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
  run(input: { threadId: string; command: string; runId: string }): Promise<void>;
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

/**
 * @primitive InlineShellSession (`lib/inline-shell-session.ts`)
 * @invariants
 * - One store of inline shell runs keyed by `runId`, fed by `shell:event` pushes (live output),
 *   `shell:runInline.result` (final record) and thread snapshots (`hydrate`).
 * - Live state always wins over hydrated history for the same `runId`.
 * - Controller-owned state: writes go through `createSyncedSignal`.
 * @consumers `AppShell` (creates it), `Timeline` → `MarkdownReplyBody` → `CodeBlockRun`
 */
export function createInlineShellSession(ipc: InlineShellSessionIpc): InlineShellSession {
  const [runs, setRuns] = createSyncedSignal<ReadonlyMap<string, CodeRunView>>(new Map());
  const liveIds = new Set<string>();

  const put = (runId: string, next: (prev: CodeRunView | undefined) => CodeRunView | undefined) => {
    setRuns((prev) => {
      const value = next(prev.get(runId));
      if (!value) return prev;
      const copy = new Map(prev);
      copy.set(runId, value);
      return copy;
    });
  };

  const unsubscribe =
    ipc.subscribeInlineShell?.((event) => {
      liveIds.add(event.runId);
      if (event.kind === 'inline_shell_started') {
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
        put(event.runId, (prev) =>
          prev && prev.status === 'running' ? { ...prev, output: prev.output + event.chunk } : prev,
        );
      } else {
        put(event.runId, (prev) =>
          prev
            ? {
                ...prev,
                status: event.status,
                exitCode: event.exitCode,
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
      let best: CodeRunView | undefined;
      for (const view of runs().values()) {
        if (!view.runId.startsWith(prefix)) continue;
        if (!best || view.startedAt >= best.startedAt) best = view;
      }
      return best;
    },
    async run({ threadId, command, runId }) {
      if (!ipc.runInlineShell) return;
      liveIds.add(runId);
      // Optimistic row so the block shows "Running" before the first push arrives.
      put(
        runId,
        (prev) =>
          prev ?? {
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
            includeInNextPrompt: true,
            attachedToTurnId: null,
            live: true,
          },
      );
      try {
        const result = await ipc.runInlineShell({ threadId, command, runId });
        put(runId, () => fromRun(result.run, true));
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
      if (history.length === 0) return;
      setRuns((prev) => {
        let copy: Map<string, CodeRunView> | undefined;
        for (const run of history) {
          if (liveIds.has(run.runId)) continue;
          copy ??= new Map(prev);
          copy.set(run.runId, fromRun(run, false));
        }
        return copy ?? prev;
      });
    },
    dispose() {
      unsubscribe();
    },
  };
}
