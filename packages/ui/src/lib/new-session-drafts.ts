import type { SavedDraft, SavedDraftPart } from '@usagii/shared';
import type { AppRpc } from './app-rpc';
import {
  createOrderedDraft,
  currentMention,
  type DraftPart,
  type OrderedDraftState,
} from './ordered-draft';

/** A new session's unsent message, as the sessions list shows it. */
export interface NewSessionDraft {
  readonly id: string;
  /** The project it will start in (null: the Workspace). */
  readonly projectId: string | null;
  /** Its first words, or its attachments' names. */
  readonly title: string;
}

/** Where unsent new sessions are kept across restarts. */
export interface DraftStorage {
  list(): Promise<readonly SavedDraft[]>;
  save(draft: SavedDraft): Promise<unknown>;
  remove(id: string): Promise<unknown>;
}

/** Drafts kept by the engine, over the app channel. */
export function createRpcDraftStorage(rpc: AppRpc): DraftStorage {
  return {
    list: async () => (await rpc.call('drafts.list')).drafts,
    save: (draft) => rpc.call('drafts.save', { draft }),
    remove: (id) => rpc.call('drafts.delete', { id }),
  };
}

/** Whether a draft holds anything worth keeping: any words, or an attachment. */
export function draftHasContent(state: OrderedDraftState): boolean {
  return state.parts.some((part) => part.kind !== 'text' || part.text.trim().length > 0);
}

/** The parts that can be saved: a picture only once its bytes are stored. */
export function toSavedParts(parts: readonly DraftPart[]): SavedDraftPart[] {
  const saved: SavedDraftPart[] = [];
  for (const part of parts) {
    if (part.kind !== 'image') {
      saved.push(part);
      continue;
    }
    const { id, slotId, label, status, digest, mediaType, width, height } = part;
    if (status !== 'ready' || !digest || !mediaType || !width || !height) continue;
    saved.push({ id, kind: 'image', slotId, status, label, digest, mediaType, width, height });
  }
  return saved;
}

/** A saved draft back in the composer's shape. New part ids start after every id it already uses. */
export function fromSavedParts(parts: readonly SavedDraftPart[]): OrderedDraftState {
  let highest = 0;
  for (const part of parts) {
    for (const id of part.kind === 'image' ? [part.id, part.slotId] : [part.id]) {
      highest = Math.max(highest, Number(/-(\d{1,9})(?:\.|$)/.exec(id)?.[1] ?? 0));
    }
  }
  return {
    ...createOrderedDraft(),
    parts: parts.map((part) => (part.kind === 'mention' ? currentMention(part) : part)),
    nextSeq: highest + 1,
  };
}

export interface DraftSaver {
  /** The draft changed: write it soon. */
  touch(id: string): void;
  /** These drafts are already stored. */
  markStored(ids: readonly string[]): void;
  /** Writes every waiting change now; resolves once all writes have settled. */
  flush(): Promise<void>;
}

/**
 * @primitive createDraftSaver
 * @invariants
 * - Waits `delayMs` after the first change, then writes each changed draft as it is at that moment:
 *   saved when `read` returns it, deleted when it returns null (erased or sent).
 * - Writes run one after another, so an older save can never land after a newer one or a delete.
 * - A failed write stays waiting and goes out with the next change or `flush`.
 * @consumers `createChatSession`
 */
export function createDraftSaver(
  storage: DraftStorage,
  read: (id: string) => SavedDraft | null,
  delayMs = 400,
): DraftSaver {
  const waiting = new Set<string>();
  const stored = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queue: Promise<void> = Promise.resolve();

  const write = async (id: string): Promise<void> => {
    try {
      const draft = read(id);
      if (draft) {
        // Before the reply: a save whose answer got lost may still have landed.
        stored.add(id);
        await storage.save(draft);
      } else if (stored.has(id)) {
        await storage.remove(id);
        stored.delete(id);
      }
    } catch {
      waiting.add(id);
    }
  };

  const flush = (): Promise<void> => {
    clearTimeout(timer);
    timer = undefined;
    const ids = [...waiting];
    waiting.clear();
    queue = queue.then(async () => {
      for (const id of ids) await write(id);
    });
    return queue;
  };

  return {
    touch(id) {
      waiting.add(id);
      timer ??= setTimeout(() => void flush(), delayMs);
    },
    markStored(ids) {
      for (const id of ids) stored.add(id);
    },
    flush,
  };
}
