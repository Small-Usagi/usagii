import type { RewindScope } from '@usagii/shared';
import { createSignal, untrack } from 'solid-js';
import type { ChatSession } from '../../../lib/chat-session';
import type { PayloadOf } from '../../../lib/engine-ipc';
import {
  createOrderedDraft,
  type OrderedDraftState,
  toPlainPrompt,
} from '../../../lib/ordered-draft';
import { draftFromRestoredPrompt } from '../../../lib/restored-prompt';
import { type PrimitiveTranslateFn, spawnToast } from '../../../primitives/shared';

type RewindResult = PayloadOf<'turn.rewind.result'>;
type RewindUndoResult = PayloadOf<'turn.rewind.undo.result'>;
export type RewindUndo = NonNullable<PayloadOf<'checkpoint.list.result'>['undo']>;

/** What the rewind dialog asks about. */
export interface RewindQuestion {
  readonly turnId: string;
  /** The message to go back to, as it was sent. */
  readonly prompt: string;
  /** Messages the conversation would lose, that one included. */
  readonly messages: number;
  /** Something is typed or attached already, so the old message only replaces it on a yes. */
  readonly hasDraft: boolean;
}

/** The person's answer; `null` in its place means they left it. */
export interface RewindChoice {
  readonly scope: RewindScope;
  /** Puts the message back in the composer, in place of the draft. */
  readonly restorePrompt: boolean;
  /** Messages the answer takes back, for the line that says what happened. */
  readonly messages: number;
}

interface LastRewind {
  readonly undoId: string;
  readonly files: number;
  readonly messages: number;
  readonly kept: number;
  readonly draft?: { readonly before: OrderedDraftState; readonly after: OrderedDraftState };
}

const count = (
  t: PrimitiveTranslateFn,
  what: 'files' | 'messages' | 'left' | 'undoSkipped',
  n: number,
): string => (n === 1 ? t(`chat.rewind.${what}.one`) : t(`chat.rewind.${what}.many`, { count: n }));

/** `3 files`, `1 message`: the counts the dialog and the banner write in their sentences. */
export const rewindCount = (t: PrimitiveTranslateFn, what: 'files' | 'messages', n: number) =>
  count(t, what, n);

/** Says how a rewind went, unless the undo banner already does. */
function reportRewind(t: PrimitiveTranslateFn, result: RewindResult): void {
  if (result.outcome === 'reset') {
    spawnToast('warning', t('chat.rewind.attemptReset'));
    return;
  }
  if (result.outcome === 'reset_failed') {
    spawnToast('error', t('chat.rewind.attemptResetFailed'));
    return;
  }
  // Counts are the true totals; the file lists may be capped (`truncated`).
  const { restoredCount: restored, removedCount: removed, skippedCount: skipped } = result;
  const nothing = restored === 0 && removed === 0 && skipped === 0;
  if (result.refusalReason === 'no_checkpoint' && nothing) {
    spawnToast('info', t('chat.rewind.nothingCaptured'));
    return;
  }
  // A refusal, and any other result with no file that did not rewind, is a failure and must not
  // read as success or as "nothing captured".
  if (result.outcome === 'refused' || (nothing && !result.rewound)) {
    spawnToast('error', t('chat.rewind.refused', { reason: result.refusalReason ?? 'unknown' }));
    return;
  }
  if (nothing && result.scope === 'code') {
    spawnToast('info', t('chat.rewind.nothingChanged'));
    return;
  }
  if (result.undoId && result.rewound && skipped === 0) return;
  spawnToast(
    result.rewound ? 'success' : 'warning',
    t('chat.rewind.summary', {
      turns: String(result.turnsIncluded),
      restored: String(restored),
      removed: String(removed),
      skipped: String(skipped),
    }),
  );
}

/**
 * @feature createRewindActions
 * @invariants
 * - Rewinds only after `confirmRewind` gave a choice, in the thread it was asked for.
 * - The taken-back message goes into that thread's draft; undoing puts the earlier draft back, but
 *   only while the restored one is untouched.
 * - `banner` follows the engine's `undo` entry and hides while a turn runs. Counts are known for a
 *   rewind of this app run; after a restart the text says only what was rewound.
 * @consumers `ChatWorkspace`
 */
export function createRewindActions(deps: {
  readonly t: PrimitiveTranslateFn;
  readonly session: ChatSession;
  readonly confirmRewind: () => ((turnId: string) => Promise<RewindChoice | null>) | undefined;
  readonly onRewindTurn: () =>
    | ((
        turnId: string,
        choice: RewindChoice,
        threadId?: string,
      ) => Promise<RewindResult | null | undefined> | RewindResult | null | undefined)
    | undefined;
  readonly undo: () => RewindUndo | null | undefined;
  readonly onUndoRewind: () => ((threadId: string) => Promise<RewindUndoResult | null>) | undefined;
}) {
  const { session, t } = deps;
  const [last, setLast] = createSignal<LastRewind | null>(null);
  const [undoing, setUndoing] = createSignal(false);

  const updateDraft = (
    threadId: string,
    change: (prev: OrderedDraftState) => OrderedDraftState,
  ): void => {
    if (session.updateDraftForThread) session.updateDraftForThread(threadId, change);
    else session.updateCurrentDraft(change);
  };

  const rewind = async (turnId: string): Promise<void> => {
    const confirm = untrack(deps.confirmRewind);
    const run = untrack(deps.onRewindTurn);
    if (!run || !confirm) return;
    // Pin the thread now: the question is async and the user may switch threads meanwhile.
    const threadId = untrack(() => session.activeThread()?.threadId);
    const choice = await confirm(turnId);
    if (!choice) return;
    const result = await run(turnId, choice, threadId);
    if (!result) return;
    let draft: LastRewind['draft'];
    const prompt = result.rewound ? result.restoredPrompt : undefined;
    if (prompt && threadId) {
      const after = draftFromRestoredPrompt(prompt);
      updateDraft(threadId, (before) => {
        draft = { before, after };
        return after;
      });
    }
    if (result.undoId) {
      setLast({
        undoId: result.undoId,
        files: result.restoredCount + result.removedCount,
        messages: result.scope === 'both' ? choice.messages : 0,
        kept: result.keptCount ?? 0,
        ...(draft ? { draft } : {}),
      });
    }
    reportRewind(t, result);
  };

  const undoRewind = async (): Promise<void> => {
    const run = untrack(deps.onUndoRewind);
    const threadId = untrack(() => session.activeThread()?.threadId);
    const entry = untrack(deps.undo);
    if (!run || !threadId || !entry || untrack(undoing)) return;
    setUndoing(true);
    try {
      const result = await run(threadId);
      if (!result) return;
      if (!result.undone) {
        const reason = result.refusalReason ?? result.outcome;
        spawnToast('error', t('chat.rewind.undoRefused', { reason }));
        return;
      }
      if (result.skippedCount > 0) {
        spawnToast('warning', count(t, 'undoSkipped', result.skippedCount));
      }
      const known = untrack(last);
      const draft = known?.undoId === entry.undoId ? known.draft : undefined;
      if (draft) {
        const untouched = toPlainPrompt(draft.after);
        updateDraft(threadId, (now) =>
          toPlainPrompt(now) === untouched ? createOrderedDraftFrom(draft.before) : now,
        );
      }
    } finally {
      setUndoing(false);
    }
  };

  const banner = (): { readonly text: string; readonly note?: string } | null => {
    const entry = deps.undo();
    const running = session.activeThread()?.turns.some((turn) => turn.status === 'open');
    if (!entry || running || !deps.onUndoRewind()) return null;
    const known = last();
    if (known?.undoId !== entry.undoId)
      return {
        text: t(entry.scope === 'code' ? 'chat.rewind.done.code' : 'chat.rewind.done.both'),
      };
    const { files, messages, kept } = known;
    if (files === 0 && messages === 0) return null;
    const done = [
      ...(files > 0 ? [count(t, 'files', files)] : []),
      ...(messages > 0 ? [count(t, 'messages', messages)] : []),
    ];
    return {
      text:
        done.length > 1
          ? t('chat.rewind.done.two', { first: done[0] ?? '', second: done[1] ?? '' })
          : t('chat.rewind.done.one', { what: done[0] ?? '' }),
      ...(kept > 0 ? { note: count(t, 'left', kept) } : {}),
    };
  };

  return {
    canRewind: (): boolean => Boolean(deps.onRewindTurn() && deps.confirmRewind()),
    rewind,
    undoRewind,
    undoing,
    banner,
  };
}

/** The earlier draft with a fresh undo history, so Ctrl+Z can't bring the rewound message back. */
const createOrderedDraftFrom = (draft: OrderedDraftState): OrderedDraftState => ({
  ...createOrderedDraft(),
  parts: draft.parts,
  nextSeq: draft.nextSeq,
});
