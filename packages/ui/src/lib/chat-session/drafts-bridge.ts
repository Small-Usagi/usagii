import type { BlobMediaType } from '@usagii/shared';
import { AppearanceIpcError, type ChatSessionIpc } from '../engine-ipc';
import { decodeImageDimensionsFromBase64 } from '../image-dimensions';
import {
  createDraftSaver,
  type DraftStorage,
  draftHasContent,
  fromSavedParts,
  type NewSessionDraft,
  toSavedParts,
} from '../new-session-drafts';
import {
  createOrderedDraft,
  type DraftPosition,
  draftTitle,
  failImageSlot,
  type OrderedDraftState,
  reserveImageSlotAt,
  resolveImageSlot,
} from '../ordered-draft';
import { createSyncedSignal } from '../sync-signal';
import type { ChatSession } from './api';
import type { ChatState } from './state';
import type { NewSessionThreadRecord } from './types';

const NEW_DRAFT_KEY = '__new__';

/**
 * @primitive createDraftsBridge
 * @invariants
 * - One composer draft per key: a thread's id, or a new-session draft's own key, so two drafts never mix.
 * - New-session drafts go to `DraftStorage` through `createDraftSaver`, and are loaded back once.
 * - An update for a draft that is gone (its session was deleted) is dropped, never recreated.
 * @consumers `createChatSession`, `composer-selection.ts`, `threads.ts`, `sending.ts`, `passages.ts`
 */
export function createDraftsBridge(deps: {
  readonly state: ChatState;
  readonly ipc: ChatSessionIpc;
  readonly draftStorage: DraftStorage | undefined;
}) {
  const { ipc, draftStorage } = deps;
  const { activeThreadId, life } = deps.state;

  const drafts = new Map<string, OrderedDraftState>();
  const [draftVersion, setDraftVersion] = createSyncedSignal(0);

  // The new-session drafts by draft key: any number per project (null: the Workspace). An emptied one
  // is used again by the next New session there.
  interface NewDraftRecord {
    readonly id: string;
    projectId: string | null;
    createdAt: number;
    updatedAt: number;
  }
  const newDrafts = new Map<string, NewDraftRecord>();
  let lastDraftAt = 0;
  const newDraftKey = (id: string): string => `${NEW_DRAFT_KEY}:${id}`;
  const createBlankDraft = (projectId: string | null): string => {
    const id = crypto.randomUUID();
    newDrafts.set(newDraftKey(id), { id, projectId, createdAt: 0, updatedAt: 0 });
    return newDraftKey(id);
  };
  const [newSessionProjectId, setNewSessionProjectId] = createSyncedSignal<string | null>(null);
  const [openDraftKey, setOpenDraftKey] = createSyncedSignal(createBlankDraft(null));
  const [lastNewSessionThread, setLastNewSessionThread] =
    createSyncedSignal<NewSessionThreadRecord | null>(null);
  const draftKey = (): string => activeThreadId() ?? openDraftKey();
  const openDraftId = (): string | null =>
    activeThreadId() === null ? (newDrafts.get(openDraftKey())?.id ?? null) : null;

  const draftSaver = draftStorage
    ? createDraftSaver(draftStorage, (id) => {
        const record = newDrafts.get(newDraftKey(id));
        const state = drafts.get(newDraftKey(id));
        if (!record || !state || !draftHasContent(state)) return null;
        const parts = toSavedParts(state.parts);
        return parts.length > 0 ? { ...record, parts } : null;
      })
    : undefined;

  const getDraftForKey = (key: string): OrderedDraftState => {
    const existing = drafts.get(key);
    if (existing) return existing;
    const created = createOrderedDraft();
    drafts.set(key, created);
    return created;
  };

  const currentDraft = (): OrderedDraftState => {
    draftVersion();
    return getDraftForKey(draftKey());
  };

  const updateDraftForKey = (
    key: string,
    updater: (prev: OrderedDraftState) => OrderedDraftState,
  ): void => {
    const prev = getDraftForKey(key);
    const next = updater(prev);
    drafts.set(key, next);
    const record = newDrafts.get(key);
    if (record && next.parts !== prev.parts) {
      record.updatedAt = Date.now();
      if (!draftHasContent(prev) && draftHasContent(next)) {
        // Strictly rising, so drafts started within one millisecond keep their order.
        lastDraftAt = Math.max(record.updatedAt, lastDraftAt + 1);
        record.createdAt = lastDraftAt;
      }
      draftSaver?.touch(record.id);
    }
    setDraftVersion((v) => v + 1);
  };

  const newSessionDrafts = (): readonly NewSessionDraft[] => {
    draftVersion();
    return [...newDrafts]
      .flatMap(([key, record]) => {
        const state = drafts.get(key);
        return state && draftHasContent(state) ? [{ record, state }] : [];
      })
      .sort((a, b) => b.record.createdAt - a.record.createdAt)
      .map(({ record, state }) => ({
        id: record.id,
        projectId: record.projectId,
        title: draftTitle(state),
      }));
  };

  let restoringDrafts: Promise<void> | undefined;
  /** Loads the saved drafts once; a failed load can be tried again. */
  const restoreDrafts = (): Promise<void> => {
    if (!draftStorage) return Promise.resolve();
    restoringDrafts ??= draftStorage.list().then(
      (saved) => {
        if (life.disposed) return;
        draftSaver?.markStored(saved.map((draft) => draft.id));
        for (const { parts, ...record } of saved) {
          const key = newDraftKey(record.id);
          if (newDrafts.has(key)) continue;
          lastDraftAt = Math.max(lastDraftAt, record.createdAt);
          newDrafts.set(key, record);
          drafts.set(key, fromSavedParts(parts));
        }
        setDraftVersion((v) => v + 1);
      },
      () => {
        restoringDrafts = undefined;
      },
    );
    return restoringDrafts;
  };
  const syncDrafts = async (): Promise<void> => {
    await Promise.all([draftSaver?.flush(), restoreDrafts()]);
  };

  /**
   * `updateDraftForKey` for a key captured before an await: drops the update (returns false)
   * when that draft no longer exists (its session was deleted) instead of recreating it.
   */
  const updateLiveDraftForKey = (
    key: string,
    updater: (prev: OrderedDraftState) => OrderedDraftState,
  ): boolean => {
    if (!drafts.has(key)) return false;
    updateDraftForKey(key, updater);
    return true;
  };

  const updateCurrentDraft = (updater: (prev: OrderedDraftState) => OrderedDraftState): void => {
    updateDraftForKey(draftKey(), updater);
  };

  const caretByKey = new Map<string, DraftPosition>();
  const [caretVersion, setCaretVersion] = createSyncedSignal(0);
  const draftCaret = (): DraftPosition | undefined => {
    caretVersion();
    return caretByKey.get(draftKey());
  };
  const setDraftCaret = (pos: DraftPosition | undefined): void => {
    const key = draftKey();
    if (pos) caretByKey.set(key, pos);
    else caretByKey.delete(key);
    setCaretVersion((v) => v + 1);
  };

  const updateDraftForThread: NonNullable<ChatSession['updateDraftForThread']> = (
    threadId,
    updater,
  ) => {
    updateDraftForKey(threadId ?? openDraftKey(), updater);
  };

  const attachImageAsync = async (input: {
    readonly mediaType: BlobMediaType;
    readonly width: number;
    readonly height: number;
    readonly contentBase64?: string;
    readonly readBase64?: () => Promise<string>;
    readonly label: string;
    readonly pos?: DraftPosition;
    readonly draftKey?: string;
  }): Promise<void> => {
    const key = input.draftKey ?? draftKey();
    let slotId = '';
    const reserve = (prev: OrderedDraftState): OrderedDraftState => {
      const reserved = reserveImageSlotAt(prev, { label: input.label }, input.pos);
      slotId = reserved.slotId;
      return reserved.state;
    };
    // A captured key whose draft is gone (session deleted mid-flight) takes nothing.
    if (input.draftKey !== undefined) {
      if (!updateLiveDraftForKey(key, reserve)) return;
    } else {
      updateDraftForKey(key, reserve);
    }

    try {
      const base64 = input.contentBase64 ?? (await input.readBase64?.());
      if (!base64) {
        throw new AppearanceIpcError('decode_failed');
      }
      const size = decodeImageDimensionsFromBase64(input.mediaType, base64) ?? input;
      const stored = await ipc.putBlob({
        mediaType: input.mediaType,
        width: size.width,
        height: size.height,
        contentBase64: base64,
      });
      if (life.disposed) return;
      updateLiveDraftForKey(key, (prev) =>
        resolveImageSlot(prev, slotId, {
          digest: stored.digest,
          mediaType: stored.mediaType,
          width: stored.width,
          height: stored.height,
        }),
      );
    } catch (err) {
      if (life.disposed) return;
      const code = err instanceof AppearanceIpcError ? err.code : 'upload_failed';
      updateLiveDraftForKey(key, (prev) => failImageSlot(prev, slotId, code));
    }
  };

  /** A blank draft in the project: one that is there already, or a new one. */
  const takeBlankDraft = (projectId: string | null, onReuse: (key: string) => void): string => {
    const isBlank = (key: string): boolean =>
      newDrafts.get(key)?.projectId === projectId && !draftHasContent(getDraftForKey(key));
    const key = [openDraftKey(), ...newDrafts.keys()].find(isBlank);
    if (key === undefined) return createBlankDraft(projectId);
    if (key !== draftKey()) {
      // A new session starts clean: no leftover spaces, and no undo back to an erased message.
      // Nor does it keep the agent or permission picked for that message.
      drafts.set(key, createOrderedDraft());
      caretByKey.delete(key);
      onReuse(key);
      setDraftVersion((v) => v + 1);
    }
    return key;
  };
  /** Makes `key` the draft shown while no thread is open. */
  const openDraft = (key: string): void => {
    setNewSessionProjectId(newDrafts.get(key)?.projectId ?? null);
    setOpenDraftKey(key);
  };
  /** The key of a new-session draft, or undefined when it is gone. */
  const findDraft = (id: string): string | undefined => {
    const key = newDraftKey(id);
    return newDrafts.has(key) ? key : undefined;
  };
  /** Moves the open new-session draft to another project; false when there is nothing to move. */
  const moveOpenDraft = (projectId: string | null): boolean => {
    const record = newDrafts.get(openDraftKey());
    if (!record || record.projectId === projectId) return false;
    record.projectId = projectId;
    record.updatedAt = Date.now();
    draftSaver?.touch(record.id);
    setDraftVersion((v) => v + 1);
    setNewSessionProjectId(projectId);
    return true;
  };
  const forgetDraft = (key: string): void => {
    drafts.delete(key);
  };
  /** Clears the draft a send consumed, and gives the thread it went to a blank one. */
  const clearSentDraft = (key: string, sent: OrderedDraftState, threadId: string): void => {
    // Clear only the draft this send consumed. If the person edited that draft while the send
    // was in flight, their newer text stays.
    if (drafts.get(key) === sent) {
      updateDraftForKey(key, () => createOrderedDraft());
      // Now, not in a moment: a sent message must not be back as a draft after a crash.
      void draftSaver?.flush();
    }
    if (threadId !== key) drafts.set(threadId, createOrderedDraft());
    setDraftVersion((v) => v + 1);
  };
  const flushDrafts = (): Promise<void> | undefined => draftSaver?.flush();

  return {
    draftKey,
    openDraftKey,
    openDraftId,
    newSessionProjectId,
    lastNewSessionThread,
    setLastNewSessionThread,
    getDraftForKey,
    currentDraft,
    updateDraftForKey,
    updateLiveDraftForKey,
    updateCurrentDraft,
    updateDraftForThread,
    newSessionDrafts,
    restoreDrafts,
    syncDrafts,
    flushDrafts,
    draftCaret,
    setDraftCaret,
    attachImageAsync,
    takeBlankDraft,
    openDraft,
    findDraft,
    moveOpenDraft,
    forgetDraft,
    clearSentDraft,
  };
}

export type DraftsBridge = ReturnType<typeof createDraftsBridge>;
