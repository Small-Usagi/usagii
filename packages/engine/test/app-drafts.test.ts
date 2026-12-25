import { Database } from 'bun:sqlite';
import { expect, spyOn, test } from 'bun:test';
import type { SavedDraft } from '@usagii/shared';
import { attachDrafts } from '../src/app/drafts';
import { AppRouter } from '../src/app/router';
import { type AppStore, createAppStore } from '../src/db/app-store';
import { m0040AppSettings } from '../src/db/migrations/0040-app-settings';
import { m0042NewSessionDrafts } from '../src/db/migrations/0042-new-session-drafts';

function setup() {
  const db = new Database(':memory:');
  m0040AppSettings.up(db);
  m0042NewSessionDrafts.up(db);
  const store = createAppStore(db);
  const router = new AppRouter();
  attachDrafts(router, {
    async appOp<T>(method: string, input?: unknown): Promise<T> {
      return store[method as keyof AppStore](input as never) as T;
    },
  });
  return { db, router };
}

const draft = (id: string, text: string, updatedAt: number): SavedDraft => ({
  id,
  projectId: null,
  parts: [{ id: 'text-1', kind: 'text', text }],
  createdAt: 1,
  updatedAt,
});
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

test('drafts are saved, replaced by id, listed newest first and deleted', async () => {
  const { router } = setup();
  await router.call('drafts.save', { draft: draft(A, 'first', 1) });
  await router.call('drafts.save', { draft: draft(B, 'second', 2) });
  await router.call('drafts.save', { draft: draft(A, 'first, edited', 3) });
  expect((await router.call('drafts.list', {})).drafts).toEqual([
    draft(A, 'first, edited', 3),
    draft(B, 'second', 2),
  ]);
  await router.call('drafts.delete', { id: A });
  await router.call('drafts.delete', { id: A });
  expect((await router.call('drafts.list', {})).drafts.map((d) => d.id)).toEqual([B]);
});

test('an empty draft is refused and an unreadable row does not hide the others', async () => {
  const { db, router } = setup();
  await expect(
    router.call('drafts.save', { draft: { ...draft(A, 'x', 1), parts: [] } }),
  ).rejects.toThrow('invalid_params');
  await router.call('drafts.save', { draft: draft(B, 'fine', 1) });
  db.run("INSERT INTO new_session_draft (id, json, updated_at) VALUES ('bad', '{', 9)");
  const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    expect((await router.call('drafts.list', {})).drafts.map((d) => d.id)).toEqual([B]);
  } finally {
    warn.mockRestore();
  }
});
