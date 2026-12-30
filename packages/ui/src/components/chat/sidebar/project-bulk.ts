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

/**
 * Archives sessions one after the other. The toast counts the ones that did, and takes back only those; a second one
 * says how many are left.
 */
export async function archiveAll(
  t: Translate,
  session: Pick<ChatSession, 'archiveThread'>,
  threads: readonly ThreadListItem[],
): Promise<void> {
  const done: string[] = [];
  for (const { threadId } of threads) {
    if (await session.archiveThread(threadId, true)) done.push(threadId);
  }
  const failed = threads.length - done.length;
  if (done.length > 0) {
    spawnToast(
      'success',
      done.length === 1
        ? t('chat.threads.allArchived.one')
        : t('chat.threads.allArchived.many', { count: String(done.length) }),
      t('chat.threads.deleteUndo'),
      () =>
        void (async () => {
          for (const id of done) await session.archiveThread(id, false);
        })(),
    );
  }
  if (failed > 0) {
    spawnToast(
      'error',
      failed === 1
        ? t('chat.threads.archiveFailed.one')
        : t('chat.threads.archiveFailed.many', { count: String(failed) }),
    );
  }
}

/** Copies a project's folder path; without clipboard access nothing happens. */
export function copyPath(path: string): void {
  void navigator.clipboard?.writeText(path).catch(() => undefined);
}
