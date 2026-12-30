import type { ThreadListItem } from '@usagii/shared';
import type { ChatSession } from '../../../lib/chat-session';
import { setThreadsDone } from '../../../lib/thread-done';
import { spawnToast, type usePrimitiveTranslate } from '../../../primitives/shared';

type Translate = ReturnType<typeof usePrimitiveTranslate>;

/** Marks sessions as done at once, with a toast that takes it back. */
export function markAllDone(t: Translate, threads: readonly ThreadListItem[]): void {
  const ids = threads.map((item) => item.threadId);
  if (ids.length === 0) return;
  setThreadsDone(ids, true);
  spawnToast(
    'success',
    ids.length === 1
      ? t('chat.threads.allDone.one')
      : t('chat.threads.allDone.many', { count: String(ids.length) }),
    t('chat.threads.deleteUndo'),
    () => setThreadsDone(ids, false),
  );
}

/** Archives sessions one after the other, with a toast that restores the same ones. */
export async function archiveAll(
  t: Translate,
  session: Pick<ChatSession, 'archiveThread'>,
  threads: readonly ThreadListItem[],
): Promise<void> {
  const ids = threads.map((item) => item.threadId);
  if (ids.length === 0) return;
  const each = async (archived: boolean): Promise<void> => {
    for (const id of ids) await session.archiveThread(id, archived);
  };
  await each(true);
  spawnToast(
    'success',
    ids.length === 1
      ? t('chat.threads.allArchived.one')
      : t('chat.threads.allArchived.many', { count: String(ids.length) }),
    t('chat.threads.deleteUndo'),
    () => void each(false),
  );
}

/** Copies a project's folder path; without clipboard access nothing happens. */
export function copyPath(path: string): void {
  void navigator.clipboard?.writeText(path).catch(() => undefined);
}
