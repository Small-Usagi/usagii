import { SAVED_DRAFTS_MAX, type SavedDraft, savedDraftSchema } from '@usagii/shared';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import type { AppRouter } from './router';
import type { AppStoreWorker } from './settings';

/**
 * @primitive attachDrafts
 * @invariants
 * - Each draft is one row of `new_session_draft`: a message typed for a session that does not exist yet. The UI
 *   deletes it once the message is erased or sent.
 * - A row that can't be read is left out of the list, so one bad draft never hides the others.
 * - Not a settings document: Reset all settings keeps drafts.
 * @consumers `registerDraftsFeature`, `createChatSession` (`draftStorage`), `packages/engine/test/app-drafts.test.ts`
 */
export function attachDrafts(router: AppRouter, worker: AppStoreWorker): void {
  router.handle('drafts.list', async () => {
    const rows = await worker.appOp<{ json: string }[]>('listDrafts', { limit: SAVED_DRAFTS_MAX });
    const drafts: SavedDraft[] = [];
    for (const row of rows) {
      try {
        drafts.push(savedDraftSchema.parse(JSON.parse(row.json)));
      } catch {
        console.warn('new_session_draft has an unreadable row; ignoring it');
      }
    }
    return { drafts };
  });
  router.handle('drafts.save', async ({ draft }) => {
    await worker.appOp('putDraft', {
      id: draft.id,
      json: JSON.stringify(draft),
      updatedAt: draft.updatedAt,
    });
    return {};
  });
  router.handle('drafts.delete', async ({ id }) => {
    await worker.appOp('deleteDraft', { id });
    return {};
  });
}

/** Unsent new sessions, kept across restarts. */
export function registerDraftsFeature(ctx: AppFeatureContext): AppFeatureHandle | undefined {
  attachDrafts(ctx.router, ctx.worker);
  return undefined;
}
