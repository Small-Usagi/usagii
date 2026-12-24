import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serializeUserTurnEnvelope } from '@usagii/shared';
import { normalizeSessionUpdate } from '../src/acp/normalize';
import { MIGRATIONS } from '../src/db/migrations/index';
import { createThreadOpsStore } from '../src/db/thread-ops-store';
import { ProfileManager } from '../src/profiles/profile-manager';
import { clampThreadTitle, draftThreadTitle, refineThreadTitle } from '../src/threads/auto-titler';

const graphemeCount = (s: string): number =>
  [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)].length;

const pill = (kind: 'errors' | 'file' | 'diff', ref: string, label: string) => ({
  prefix: '!' as const,
  kind,
  ref,
  label,
  content: 'body',
});

describe('draftThreadTitle', () => {
  test('uses an explicit goal section and skips boilerplate openers', () => {
    const draft = draftThreadTitle(
      'Read `AGENTS.md` and `docs/DESIGN_SYSTEM.md` first.\n\nContext: we ship weekly.\n\n### Goal\nImplement **Zero-Token Auto-Session Titling** plus the final two polish features.\n\n### Plan\n- Fix other stuff',
    );
    expect(draft).toEqual({
      title: 'Implement Zero-Token Auto-Session Titling',
      confidence: 'high',
    });
  });

  test.each([
    ['Problem: The sidebar flickers on resize', 'The sidebar flickers on resize'],
    ['## Task\n\n- Migrate the settings store to SQLite', 'Migrate the settings store to SQLite'],
    ['Feature: Dark mode toggle', 'Dark mode toggle'],
  ])('goal label %#', (prompt, title) => {
    expect(draftThreadTitle(prompt)).toEqual({ title, confidence: 'high' });
  });

  test('finds the request at the end of a rambling prompt', () => {
    const draft = draftThreadTitle(
      'Hey so currently we have a pretty big timeline and it was written ages ago. We have a lot of rows in there.\n\nFor context, the team tried virtualizing it last year. It did not go well and nobody knows why.\n\nAnyway, why does `Timeline.tsx` re-render on every keystroke?',
    );
    expect(draft?.confidence).toBe('high');
    expect(draft?.title).toContain('Timeline.tsx');
    expect(draft?.title).not.toContain('currently');
  });

  test('drops the preamble and politeness around a request', () => {
    expect(draftThreadTitle('hey can you please fix the login redirect')?.title).toBe(
      'Fix the login redirect',
    );
    expect(
      draftThreadTitle(
        'Currently we have two caches, can you please refactor them into one LocalCache',
      )?.title,
    ).toBe('Refactor them into one LocalCache');
  });

  test('strips code fences, JSON, logs and URLs', () => {
    const draft = draftThreadTitle(
      '```ts\nfix everything\n```\n{"level":"error"}\n2026-01-02T10:00:00Z ERROR fix nothing\nFix the crash in `parseConfig` https://example.com/x',
    );
    expect(draft?.title).toBe('Fix the crash in parseConfig');
  });

  test('anchors a vague prompt on its attachment', () => {
    const error = pill('errors', '!errors:TypeError%20in%20auth.ts:42', 'TypeError in auth.ts:42');
    const vague = serializeUserTurnEnvelope({ prompt: `${error.ref} fix this`, pills: [error] });
    expect(draftThreadTitle(vague)).toEqual({
      title: 'Fix TypeError in auth.ts',
      confidence: 'high',
    });
    const file = pill('file', '!file:src/auth.ts', 'src/auth.ts');
    expect(
      draftThreadTitle(serializeUserTurnEnvelope({ prompt: `explain ${file.ref}`, pills: [file] }))
        ?.title,
    ).toBe('Explain auth.ts');
  });

  test('an attachment never overrides a specific prompt', () => {
    const file = pill('file', '!file:src/auth.ts', 'src/auth.ts');
    const prompt = serializeUserTurnEnvelope({
      prompt: `Add rate limiting to the login endpoint ${file.ref}`,
      pills: [file],
    });
    expect(draftThreadTitle(prompt)?.title).toBe('Add rate limiting to the login endpoint');
  });

  test('falls back to verb plus identifiers for a dense wall of text', () => {
    const wall =
      'the SessionStore talks to QueueRunner and the QueueRunner then goes back through SessionStore which then will update some rows while other rows are left alone and nothing says which side owns them because it grew over time and SessionStore keeps growing';
    const draft = draftThreadTitle(wall);
    expect(draft).toEqual({ title: 'Update SessionStore and QueueRunner', confidence: 'low' });
  });

  test('keeps Japanese, Chinese and emoji intact when clamping', () => {
    const ja =
      'ログイン画面のリダイレクトが壊れているので修正してください、それからセッションの有効期限の処理も合わせて見直してほしいです';
    const title = draftThreadTitle(ja)?.title ?? '';
    expect(ja.startsWith(title)).toBe(true);
    expect(graphemeCount(title)).toBeLessThanOrEqual(48);
    expect(draftThreadTitle('修复登录页面的重定向错误')).toEqual({
      title: '修复登录页面的重定向错误',
      confidence: 'high',
    });
    const family = '👨‍👩‍👧‍👦';
    const clamped = clampThreadTitle(family.repeat(60));
    expect(clamped.length % family.length).toBe(0);
    expect(Buffer.byteLength(clamped)).toBeLessThanOrEqual(256);
  });

  test('cuts long titles between words, never inside an identifier', () => {
    const title = clampThreadTitle(
      'Refactor the session handling code inside auto-titler-service.ts now',
    );
    expect(title).toBe('Refactor the session handling code inside');
    expect(graphemeCount(title)).toBeLessThanOrEqual(48);
  });

  test('has nothing to say about an empty prompt', () => {
    expect(draftThreadTitle('```\nonly code\n```')).toBeNull();
  });

  test('stays fast on the largest prompt', () => {
    const prompt = 'We have a big SessionStore and it is slow. '.repeat(380);
    draftThreadTitle(prompt);
    const runs = Array.from({ length: 9 }, () => {
      const t = performance.now();
      draftThreadTitle(prompt);
      return performance.now() - t;
    }).sort((a, b) => a - b);
    // Typical cost is ~2 ms; the bound only guards against runaway work on a loaded machine.
    expect(runs[4]).toBeLessThan(25);
  });
});

describe('refineThreadTitle', () => {
  test('prefers checklist, then edited file, then heading', () => {
    const editedFile = { path: 'src/auth.ts', symbol: 'validateToken' };
    const assistantText = '## Summary\n\n## Token validation rework\n';
    expect(
      refineThreadTitle({ firstChecklistItem: 'Add **token** tests', editedFile, assistantText }),
    ).toBe('Add token tests');
    expect(refineThreadTitle({ editedFile, assistantText })).toBe(
      'Update validateToken in auth.ts',
    );
    expect(refineThreadTitle({ assistantText })).toBe('Token validation rework');
    expect(refineThreadTitle({ assistantText: '## Summary\nhi' })).toBeNull();
  });
});

describe('title_source guard', () => {
  const dbs: Database[] = [];
  const dirs: string[] = [];
  afterEach(() => {
    for (const db of dbs.splice(0)) db.close();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const T = '11111111-1111-4111-8111-111111111111';
  const setup = (kind = 'session', turns = 1) => {
    const db = new Database(':memory:');
    dbs.push(db);
    for (const m of MIGRATIONS) m.up(db);
    db.run(
      "INSERT INTO thread (thread_id, owner_id, title, revision, updated_at, project, kind) VALUES (?1, 'p', 'first words', 1, 5, 'default', ?2)",
      [T, kind],
    );
    for (let i = 1; i <= turns; i += 1) {
      db.run("INSERT INTO turn VALUES (?1, ?2, ?3, 'completed', 0, 0)", [`t${i}`, T, i]);
    }
    const store = createThreadOpsStore(db, () => 10);
    const set = (title: string, source: Parameters<typeof store.setThreadTitle>[0]['source']) =>
      store.setThreadTitle({ principalId: 'p', threadId: T, title, source });
    return { db, store, set };
  };

  test('moves forward only and locks a person’s rename', () => {
    const { store, set } = setup();
    expect(set('Draft', 'auto_draft').changed).toBe(true);
    expect(set('Draft 2', 'auto_draft').changed).toBe(false);
    expect(set('Refined', 'auto_refined').changed).toBe(true);
    expect(set('Agent name', 'acp_native').changed).toBe(true);
    expect(set('Refined 2', 'auto_refined').changed).toBe(false);
    expect(set('Mine', 'user').changed).toBe(true);
    for (const source of ['auto_draft', 'auto_refined', 'acp_native'] as const) {
      expect(set('Nope', source)).toEqual({ changed: false, title: 'Mine', titleSource: 'user' });
    }
    expect(set('Mine again', 'user').title).toBe('Mine again');
    expect(store.search({ principalId: 'p', text: 'again', limit: 5 })[0]?.threadId).toBe(T);
  });

  test('automatic phases skip later turns and side chats', () => {
    expect(setup('session', 2).set('Draft', 'auto_draft').changed).toBe(false);
    expect(setup('session', 2).set('Agent name', 'acp_native').changed).toBe(false);
    expect(setup('side').set('Draft', 'auto_draft').changed).toBe(false);
  });

  test('the setting defaults to on and persists', () => {
    const { store } = setup();
    expect(store.getAutoTitles()).toBe(true);
    store.setAutoTitles({ enabled: false });
    expect(store.getAutoTitles()).toBe(false);
  });

  test('another principal cannot rename', () => {
    const { store } = setup();
    expect(() =>
      store.setThreadTitle({ principalId: 'x', threadId: T, title: 'a', source: 'user' }),
    ).toThrow();
  });

  test('scoped stores guard renames, survive a scope move and upgrade old files', () => {
    const root = mkdtempSync(join(tmpdir(), 'usagii-titles-'));
    dirs.push(root);
    const old = new Database(join(root, 'global.db'), { create: true });
    old.run(
      "CREATE TABLE threads (id TEXT PRIMARY KEY, project_id TEXT, title TEXT NOT NULL, scope TEXT NOT NULL DEFAULT 'global', last_active_profile_id TEXT NOT NULL, harness_id TEXT, provider_id TEXT, model_id TEXT, reasoning_effort TEXT, approval_mode TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
    );
    old.run(
      "INSERT INTO threads (id, title, last_active_profile_id, created_at, updated_at) VALUES ('old', 'Old', 'default', 1, 1)",
    );
    old.close();

    const manager = new ProfileManager({ dataRoot: root });
    try {
      const { router } = manager;
      expect(router.getThread('old')?.titleSource).toBe('default');
      expect(manager.resolveSetting('autoGenerateThreadTitles').value).toBe(true);
      const thread = router.createThread({ title: 'hello', scope: 'profile' });
      expect(router.setThreadTitle(thread.id, 'Draft', 'auto_draft')).toBe(true);
      expect(router.setThreadTitle(thread.id, 'Mine', 'user')).toBe(true);
      expect(router.setThreadTitle(thread.id, 'Agent', 'acp_native')).toBe(false);
      router.setThreadScope(thread.id, 'global');
      expect(router.getThread(thread.id)).toMatchObject({ title: 'Mine', titleSource: 'user' });
    } finally {
      manager.close();
    }
  });
});

describe('ACP session_info_update', () => {
  const update = (title: unknown) =>
    normalizeSessionUpdate(
      { sessionId: 's', update: { sessionUpdate: 'session_info_update', title } },
      { ordinal: 0, tokenIndex: 0 } as never,
    );
  test('a non-empty title becomes session_info; anything else stays unknown', () => {
    expect(update('  Fix\n auth ')).toEqual({
      kind: 'session_info',
      sessionId: 's',
      title: 'Fix auth',
    });
    expect(update('  ')?.kind).toBe('unknown_update');
    expect(update(null)?.kind).toBe('unknown_update');
  });
});
