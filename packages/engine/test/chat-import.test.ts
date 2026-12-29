import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ImportSource } from '@usagii/shared';
import { attachImport } from '../src/app/import';
import { AppError, AppRouter } from '../src/app/router';
import { createAcpStore } from '../src/db/acp-store';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { createProjectStore } from '../src/db/project-store';
import { createTurnStore } from '../src/db/turn-store';
import {
  chatHomeOf,
  importChats,
  importedChatHomes,
  scanChats,
  utf8Pieces,
} from '../src/import/chat-importer';
import { CHAT_SOURCES, type FoundChat, typedText } from '../src/import/chat-sources';
import { createTempDirTracker } from './helpers/temp-dir';

const temps = createTempDirTracker();
afterEach(() => temps.cleanup());

const principalId = 'principal-test';
const AT = Date.parse('2026-11-05T10:00:00.000Z');
const iso = (minutes: number): string => new Date(AT + minutes * 60_000).toISOString();

function put(path: string, content: string | Uint8Array): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}
const putLines = (path: string, lines: readonly unknown[]): string =>
  put(path, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`);
function putDb(path: string, statements: readonly string[], rows: readonly [string, unknown[]][]) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  for (const statement of statements) db.run(statement);
  for (const [statement, values] of rows) db.run(statement, values as string[]);
  db.close();
}
function openProfile(): Database {
  const db = new Database(':memory:', { strict: true });
  runMigrations(db, MIGRATIONS);
  return db;
}
const find = (id: ImportSource, home: string): FoundChat[] =>
  CHAT_SOURCES.find((source) => source.id === id)?.find(home) ?? [];

const claudeLine = (role: string, content: unknown, minutes: number, more: object = {}) => ({
  type: role,
  timestamp: iso(minutes),
  entrypoint: 'cli',
  message: { role, content },
  ...more,
});

describe('what the user typed', () => {
  test('blocks a harness adds are taken off, and messages it wrote itself are none', () => {
    expect(typedText('<system-reminder>Be nice</system-reminder>\nFix <b>this</b>')).toBe(
      'Fix <b>this</b>',
    );
    expect(typedText('<environment_context>\n<cwd>x</cwd>\n</environment_context>')).toBe('');
    expect(typedText('<command-name>/ship</command-name>\n<command-args>now</command-args>')).toBe(
      '/ship now',
    );
    expect(typedText('[Request interrupted by user]')).toBe('');
  });
});

describe('chats of each harness', () => {
  const expected = [
    { prompt: 'Fix it', answer: 'Looking.\n\nFixed.', at: AT },
    { prompt: 'Thanks', answer: '', at: AT + 60_000 },
  ];

  test('Claude Code keeps every text of an answer, and leaves out what another app ran', () => {
    const home = temps.make('usagii-src-claude-');
    const folder = join(home, 'app');
    const dir = join(home, '.claude', 'projects', 'app');
    putLines(join(dir, 'mine.jsonl'), [
      { type: 'last-prompt' },
      claudeLine('user', 'Fix it', 0, { cwd: folder }),
      claudeLine('assistant', [{ type: 'thinking', thinking: 'Hm' }], 0),
      claudeLine('assistant', [{ type: 'text', text: 'Looking.' }], 0),
      claudeLine('assistant', [{ type: 'tool_use', name: 'Edit', input: {} }], 0),
      claudeLine('user', [{ type: 'tool_result', content: 'ok' }], 0),
      claudeLine('assistant', [{ type: 'text', text: 'Subagent' }], 0, { isSidechain: true }),
      claudeLine('assistant', [{ type: 'text', text: 'Fixed.' }], 0),
      claudeLine('user', 'Injected', 0, { isMeta: true }),
      claudeLine('user', 'Thanks', 1),
    ]);
    for (const entrypoint of ['opencode', 'sdk-ts', 'sdk-cli']) {
      putLines(join(dir, `${entrypoint}.jsonl`), [
        claudeLine('user', 'Theirs', 0, { cwd: folder, entrypoint }),
      ]);
    }
    putLines(join(dir, 'mine', 'subagents', 'agent-1.jsonl'), [
      claudeLine('user', 'Sub', 0, { cwd: folder }),
    ]);
    const chats = find('claude-code', home);
    expect(chats.map(({ id, folder }) => [id, folder])).toEqual([['mine', folder]]);
    expect(chats[0]?.read?.()).toEqual(expected);
  });

  test('a chat over 4 MB is read too, also when its folder is named late', () => {
    const home = temps.make('usagii-src-big-');
    putLines(join(home, '.claude', 'projects', 'app', 'big.jsonl'), [
      { type: 'attachment', data: 'x'.repeat(5 * 1024 * 1024) },
      claudeLine('user', 'Fix it', 0, { cwd: join(home, 'app') }),
    ]);
    expect(find('claude-code', home)[0]?.read?.()).toHaveLength(1);
  });

  test('Codex', () => {
    const home = temps.make('usagii-src-codex-');
    const item = (role: string, value: string, minutes: number) => ({
      timestamp: iso(minutes),
      type: 'response_item',
      payload: { type: 'message', role, content: [{ type: 'input_text', text: value }] },
    });
    const dir = join(home, '.codex', 'sessions', '2026', '11', '05');
    putLines(join(dir, 'rollout-1.jsonl'), [
      { type: 'session_meta', payload: { id: 'a', cwd: join(home, 'app'), source: 'cli' } },
      item('user', '<environment_context>x</environment_context>', 0),
      item('user', 'Fix it', 0),
      { type: 'event_msg', payload: { type: 'user_message', message: 'Fix it' } },
      item('assistant', 'Looking.', 0),
      item('assistant', 'Fixed.', 0),
      item('user', 'Thanks', 1),
    ]);
    putLines(join(dir, 'rollout-2.jsonl'), [
      { type: 'session_meta', payload: { cwd: home, source: { subagent: 'review' } } },
      item('user', 'Review', 0),
    ]);
    const chats = find('codex', home);
    expect(chats).toHaveLength(1);
    expect(chats[0]?.read?.()).toEqual(expected);
  });

  test('OpenCode, in its first and in its second format', () => {
    const home = temps.make('usagii-src-opencode-');
    const session = (table: string) =>
      `CREATE TABLE ${table} (id TEXT, parent_id TEXT, directory TEXT, title TEXT, time_updated INTEGER)`;
    const message = 'INSERT INTO message VALUES (?, ?, ?, ?)';
    const part = 'INSERT INTO part VALUES (?, ?, ?)';
    const second = 'INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)';
    const add = (table: string, id: string, parent: string | null = null): [string, unknown[]] => [
      `INSERT INTO ${table} VALUES (?, ?, ?, ?, ?)`,
      [id, parent, join(home, 'app'), 'Title', AT],
    ];
    const json = JSON.stringify;
    putDb(
      join(home, '.local', 'share', 'opencode', 'opencode.db'),
      [
        session('session'),
        session('session_v2'),
        'CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT)',
        'CREATE TABLE part (id TEXT, message_id TEXT, data TEXT)',
        'CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, data TEXT)',
        'CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, data TEXT)',
      ],
      [
        add('session', 'one'),
        add('session', 'never-used'),
        add('session', 'both'),
        add('session_v2', 'both'),
        add('session_v2', 'child', 'both'),
        [second, ['n0', 'child', 'user', 1, AT, json({ text: 'Sub' })]],
        [message, ['m1', 'one', AT, json({ role: 'user' })]],
        [part, ['p1', 'm1', json({ type: 'text', text: 'Fix it' })]],
        [part, ['p2', 'm1', json({ type: 'text', text: 'File text', synthetic: true })]],
        [message, ['m2', 'one', AT + 1, json({ role: 'assistant' })]],
        [part, ['p3', 'm2', json({ type: 'text', text: 'Looking.' })]],
        [part, ['p4', 'm2', json({ type: 'tool' })]],
        [part, ['p5', 'm2', json({ type: 'text', text: 'Fixed.' })]],
        [message, ['m3', 'one', AT + 60_000, json({ role: 'user' })]],
        [part, ['p6', 'm3', json({ type: 'text', text: 'Thanks' })]],
        [second, ['n1', 'both', 'user', 1, AT, json({ text: 'Fix it' })]],
        [
          second,
          [
            'n2',
            'both',
            'assistant',
            2,
            AT,
            json({ content: [{ type: 'text', text: 'Looking.' }] }),
          ],
        ],
        [second, ['n3', 'both', 'assistant', 3, AT, json({ finish: 'stop' })]],
        [
          'INSERT INTO session_part VALUES (?, ?, ?, ?, ?)',
          ['n3', 'both', 0, 'text', json({ type: 'text', text: 'Fixed.' })],
        ],
        [second, ['n4', 'both', 'user', 4, AT + 60_000, json({ text: 'Thanks' })]],
      ],
    );
    const chats = find('opencode', home);
    expect(chats.map((chat) => chat.id)).toEqual(['both', 'one']);
    for (const chat of chats) expect(chat.read?.()).toEqual(expected);
  });

  test('Antigravity, and a chat it kept no text of', () => {
    const home = temps.make('usagii-src-antigravity-');
    const root = join(home, '.gemini', 'antigravity');
    const folder = join(home, 'my app');
    const insert = 'INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?)';
    const folders = JSON.stringify([pathToFileURL(folder).href]);
    const changed = '2026-11-05 10:00:00.123456+00:00';
    putDb(
      join(root, 'conversation_summaries.db'),
      [
        'CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, workspace_uris TEXT, last_modified_time TEXT, parent_conversation_id TEXT)',
      ],
      [
        [insert, ['full', 'Title', folders, changed, '']],
        [insert, ['gone', 'Title', folders, changed, null]],
        [insert, ['child', 'Title', folders, changed, 'full']],
      ],
    );
    putLines(join(root, 'brain', 'full', '.system_generated', 'logs', 'transcript_full.jsonl'), [
      {
        type: 'USER_INPUT',
        created_at: iso(0),
        content:
          '<USER_REQUEST>\nFix it\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>',
      },
      { type: 'PLANNER_RESPONSE', content: 'Looking.' },
      { type: 'GENERIC', content: 'tool output' },
      { type: 'PLANNER_RESPONSE', content: 'Fixed.' },
      { type: 'USER_INPUT', created_at: iso(1), content: 'Thanks' },
    ]);
    const chats = find('antigravity', home);
    expect(chats.map((chat) => [chat.id, chat.folder, chat.updatedAt, chat.read !== null])).toEqual(
      [
        ['full', folder, AT + 123, true],
        ['gone', folder, AT + 123, false],
      ],
    );
    expect(chats[0]?.read?.()).toEqual(expected);
  });

  test('Copilot, DeepSeek Harness, CodeBuddy and Pi', () => {
    const home = temps.make('usagii-src-rest-');
    const cwd = join(home, 'app');
    const turn = 'INSERT INTO turns VALUES (?, ?, ?, ?, ?)';
    putDb(
      join(home, '.copilot', 'session-store.db'),
      [
        'CREATE TABLE sessions (id TEXT, cwd TEXT, summary TEXT, updated_at TEXT)',
        'CREATE TABLE turns (session_id TEXT, turn_index INTEGER, user_message TEXT, assistant_response TEXT, timestamp TEXT)',
      ],
      [
        ['INSERT INTO sessions VALUES (?, ?, ?, ?)', ['c', cwd, 'Title', iso(1)]],
        [turn, ['c', 0, 'Fix it', 'Looking.\n\nFixed.', iso(0)]],
        [turn, ['c', 1, 'Thanks', null, iso(1)]],
      ],
    );
    const said = (value: string) => [{ type: 'text', text: value }];
    const dsh = [
      { type: 'session', id: 'd', cwd, delegationDepth: 0 },
      { type: 'user/message', time: AT, data: { source: { kind: 'plugin' }, content: said('No') } },
      {
        type: 'user/message',
        time: AT,
        data: { source: { kind: 'user' }, content: said('Fix it') },
      },
      { type: 'assistant/message', data: { message: { content: said('Looking.') } } },
      { type: 'assistant/message', data: { message: { content: said('Fixed.') } } },
      {
        type: 'user/message',
        time: AT + 60_000,
        data: { source: { kind: 'user' }, content: said('Thanks') },
      },
    ];
    put(
      join(home, '.dsh', 'sessions', '--app--', 'session-d', 'session.jsonl.zstd'),
      Bun.zstdCompressSync(dsh.map((line) => JSON.stringify(line)).join('\n')),
    );
    const buddy = (role: string, type: string, value: string, minutes: number) => ({
      type: 'message',
      role,
      timestamp: AT + minutes * 60_000,
      cwd,
      content: [{ type, text: value }],
    });
    putLines(join(home, '.codebuddy', 'projects', 'app', 'b.jsonl'), [
      { type: 'session-meta', sessionId: 'b' },
      buddy('user', 'input_text', 'Fix it', 0),
      buddy('assistant', 'output_text', 'Looking.', 0),
      buddy('assistant', 'output_text', 'Fixed.', 0),
      buddy('user', 'input_text', 'Thanks', 1),
    ]);
    const piLine = (role: string, content: unknown, minutes: number) => ({
      type: 'message',
      timestamp: iso(minutes),
      message: { role, content },
    });
    putLines(join(home, '.pi', 'agent', 'sessions', '--app--', 'p.jsonl'), [
      { type: 'session', id: 'p', cwd },
      piLine('system', 'You are', 0),
      piLine('user', said('Fix it'), 0),
      piLine('assistant', [{ type: 'thinking', thinking: 'Hm' }, ...said('Looking.')], 0),
      piLine('toolResult', said('ok'), 0),
      piLine('assistant', said('Fixed.'), 0),
      piLine('user', said('Thanks'), 1),
    ]);
    for (const id of ['copilot-cli', 'deepseek-harness', 'codebuddy-code', 'pi'] as const) {
      const chats = find(id, home);
      expect([id, chats.length, chats[0]?.folder]).toEqual([id, 1, cwd]);
      expect(chats[0]?.read?.()).toEqual(expected);
    }
  });

  test('a computer without any of them has no chats', async () => {
    const home = temps.make('usagii-src-none-');
    const db = openProfile();
    expect(await scanChats({ db, principalId, home })).toEqual({ projects: [], failedSources: [] });
  });
});

describe('bringing chats in', () => {
  const chat = (over: Partial<FoundChat> = {}): FoundChat => ({
    source: 'claude-code',
    id: 'one',
    folder: null,
    updatedAt: AT + 60_000,
    read: () => [
      { prompt: 'Fix it', answer: 'Fixed.', at: AT },
      { prompt: 'Thanks', answer: '', at: AT + 60_000 },
    ],
    ...over,
  });
  const bring = async (db: Database, chats: readonly FoundChat[], home: string, more = {}) => {
    const scan = await scanChats({
      db,
      principalId,
      home,
      sources: [{ id: 'claude-code', find: () => [...chats] }],
    });
    const items = scan.projects.flatMap((project) => project.items);
    return { scan, result: await importChats({ db, principalId, items, ...more }) };
  };

  test('a project names only the agents that still have chats to bring in', async () => {
    const db = openProfile();
    const home = temps.make('usagii-imp-who-');
    await bring(db, [chat()], home);
    const both = [chat(), chat({ source: 'pi', id: 'two', read: () => [] })];
    const { scan } = await bring(db, both, home);
    expect(scan.projects.map((project) => project.sources)).toEqual([['pi']]);
    const again = await bring(db, [chat()], home);
    expect(again.scan.projects.map((project) => project.sources)).toEqual([['claude-code']]);
  });

  test('a chat keeps its dates, its texts and its project, and comes in once', async () => {
    const home = temps.make('usagii-imp-');
    const repo = join(home, 'code', 'app');
    mkdirSync(join(repo, '.git'), { recursive: true });
    mkdirSync(join(repo, 'packages', 'ui'), { recursive: true });
    const db = openProfile();
    // Already a project, spelled differently.
    const stored = process.platform === 'win32' ? repo.toUpperCase() : repo;
    createProjectStore(db, () => 1).upsertProject({
      projectId: 'mine',
      name: 'My app',
      rootPath: stored,
      envKind: 'windows',
      distro: null,
      defaultBranch: 'dev',
    });
    const answer = `${'ä'.repeat(20_000)}end`;
    const one = chat({
      folder: join(repo, 'packages', 'ui'),
      title: 'A title',
      read: () => [
        { prompt: 'Fix it', answer, at: AT },
        { prompt: 'Thanks', answer: '', at: AT + 60_000 },
      ],
    });
    const { result } = await bring(db, [one], home);
    expect(result).toEqual({
      projects: 0,
      chats: 1,
      turns: 2,
      skipped: 0,
      failed: 0,
      stopped: false,
    });
    const thread = db
      .query<{ thread_id: string; title: string; updated_at: number }, []>(
        'SELECT thread_id, title, updated_at FROM thread',
      )
      .get();
    expect(thread).toMatchObject({ title: 'A title', updated_at: AT + 60_000 });
    const threadId = thread?.thread_id ?? '';
    expect(createAcpStore(db, () => 1).getThreadWorktree({ threadId })?.rootPath).toBe(stored);
    const texts = db
      .query<{ text: string }, []>(
        "SELECT json_extract(payload_json, '$.text') AS text FROM event_log WHERE kind = 'text.range' ORDER BY seq",
      )
      .all();
    expect(texts.length).toBeGreaterThan(1);
    expect(texts.map(({ text }) => text).join('')).toBe(answer);
    expect(db.query("SELECT count(*) AS c FROM turn WHERE status = 'completed'").get()).toEqual({
      c: 2,
    });
    expect(createProjectStore(db, () => 1).listProjects()).toHaveLength(1);

    const again = await bring(db, [one], home);
    expect(again.scan.projects[0]).toMatchObject({ chats: 0, imported: 1 });
    expect(again.result.chats).toBe(0);
  });

  test('a worktree belongs to its repository; the home folder is no project', () => {
    const home = temps.make('usagii-imp-home-');
    const repo = join(home, 'app');
    const tree = join(home, 'trees', 'fix');
    mkdirSync(join(repo, '.git', 'worktrees', 'fix'), { recursive: true });
    put(join(tree, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'fix')}\n`);
    expect(chatHomeOf(tree, home)).toEqual({ project: repo, checkout: tree });
    expect(chatHomeOf(join(tree, 'src'), home)).toEqual({ project: repo, checkout: tree });
    expect(chatHomeOf(join(home, 'loose'), home)?.project).toBe(join(home, 'loose'));
    expect(chatHomeOf(home, home)).toBeNull();
    expect(chatHomeOf(null, home)).toBeNull();
  });

  test('each imported chat is listed under its project, also from a worktree', async () => {
    const home = temps.make('usagii-imp-homes-');
    const repo = join(home, 'app');
    const tree = join(home, 'trees', 'fix');
    mkdirSync(join(repo, '.git', 'worktrees', 'fix'), { recursive: true });
    put(join(tree, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'fix')}\n`);
    const db = openProfile();
    const said = (prompt: string) => () => [{ prompt, answer: '', at: AT }];
    await createTurnStore(db, () => AT).createThread({ principalId, title: 'Own', commandId: 'c' });
    await bring(
      db,
      [
        chat({ id: 'main', folder: repo, read: said('One') }),
        chat({ id: 'tree', folder: tree, read: said('Two') }),
        chat({ id: 'loose', read: said('Three') }),
      ],
      home,
    );
    const [project] = createProjectStore(db, () => 1).listProjects();
    const homes = importedChatHomes(db, principalId);
    expect(Object.keys(homes)).toEqual([project?.projectId ?? '']);
    expect(homes[project?.projectId ?? '']).toHaveLength(2);
  });

  test('a chat Usagii ran is skipped; the same words sent to two agents are two chats', async () => {
    const home = temps.make('usagii-imp-same-');
    const db = openProfile();
    const store = createTurnStore(db, () => AT + 5_000);
    const { threadId } = await store.createThread({ principalId, title: 'Mine', commandId: 'c1' });
    await store.startTurn({
      principalId,
      threadId,
      commandId: 'c2',
      prompt: 'Fix it',
      presetId: 'builder',
      route: 'acp',
    });
    const later = [{ prompt: 'Fix it', answer: '', at: AT + 3_600_000 }];
    const { result } = await bring(
      db,
      [
        chat({
          id: 'ran-by-usagii',
          read: () => [{ prompt: 'Context\nFix it', answer: '', at: AT }],
        }),
        chat({ id: 'later', read: () => later }),
        chat({ id: 'later-elsewhere', read: () => later }),
        chat({ id: 'empty', read: () => [] }),
        chat({ id: 'other', read: () => [{ prompt: 'Fix items', answer: '', at: AT }] }),
      ],
      home,
    );
    expect(result).toMatchObject({ chats: 3, skipped: 2, failed: 0 });
    const again = await scanChats({
      db,
      principalId,
      home,
      sources: [{ id: 'claude-code', find: () => [chat({ id: 'ran-by-usagii' })] }],
    });
    expect(again.projects[0]).toMatchObject({ chats: 0, imported: 1 });
  });

  test('a chat that fails leaves nothing behind, and the others still come in', async () => {
    const home = temps.make('usagii-imp-fail-');
    const db = openProfile();
    const cut = chat({
      id: 'cut',
      folder: join(home, 'cut'),
      read: () => [
        { prompt: 'Start', answer: '', at: AT + 7_200_000 },
        { prompt: 'Bad date', answer: '', at: Number.MAX_SAFE_INTEGER + 1 },
      ],
    });
    const { result } = await bring(db, [cut, chat()], home);
    expect(result).toMatchObject({ chats: 1, projects: 0, failed: 1 });
    expect(db.query('SELECT count(*) AS c FROM thread').get()).toEqual({ c: 1 });
    expect(db.query('SELECT count(*) AS c FROM project').get()).toEqual({ c: 0 });
  });

  test('long text is cut between characters', () => {
    expect(utf8Pieces('aä🐇b', 4)).toEqual(['aä', '🐇', 'b']);
    expect(utf8Pieces('', 4)).toEqual([]);
  });
});

describe('import on the app channel', () => {
  function setup(home: string, chats: readonly FoundChat[]) {
    const path = join(home, 'profile.db');
    // Migrated in memory and written once: on a busy disk, committing every migration takes seconds.
    const first = openProfile();
    writeFileSync(path, first.serialize());
    first.close();
    const router = new AppRouter();
    const events: { topic: string; data: Record<string, unknown> }[] = [];
    router.subscribe((message) => {
      if (message.type === 'app.event') events.push(message.payload);
    });
    const handle = attachImport({
      router,
      principalId,
      openDb: () => new Database(path, { strict: true }),
      home,
      sources: [
        { id: 'claude-code', find: () => [...chats] },
        {
          id: 'opencode',
          find: () => {
            throw new Error('locked');
          },
        },
      ],
    });
    const until = async (topic: string): Promise<Record<string, unknown>> => {
      for (let i = 0; i < 400; i++) {
        const event = events.find((item) => item.topic === topic);
        if (event) {
          await Bun.sleep(5);
          return event.data;
        }
        await Bun.sleep(5);
      }
      throw new Error(`no ${topic}`);
    };
    return { router, events, handle, until };
  }
  const chatsIn = (folder: string, count: number, updatedAt: number): FoundChat[] =>
    Array.from({ length: count }, (_, index) => ({
      source: 'claude-code',
      id: `${folder}-${index}`,
      folder,
      updatedAt,
      read: () => [{ prompt: `Task ${index}`, answer: 'Done.', at: updatedAt }],
    }));

  test('scans, imports what was picked, and reports both', async () => {
    const home = temps.make('usagii-app-import-');
    const [a, b, gone] = [join(home, 'a'), join(home, 'b'), join(home, 'gone')];
    mkdirSync(a);
    mkdirSync(b);
    const old = Date.now() - 90 * 86_400_000;
    const it = setup(home, [
      ...chatsIn(a, 2, Date.now()),
      ...chatsIn(`${a}/`, 1, old).map((chat) => ({ ...chat, folder: a })),
      ...chatsIn(b, 1, old),
      ...chatsIn(gone, 1, old - 1),
    ]);
    await expect(
      it.router.call('import.start', { folders: [a], recentOnly: true }),
    ).rejects.toEqual(new AppError('not_found'));
    await it.router.call('import.scan', {});
    await expect(it.router.call('import.scan', {})).rejects.toEqual(new AppError('busy'));
    const found = await it.until('import.found');
    expect(found.failedSources).toEqual(['opencode']);
    expect(found.projects).toMatchObject([
      { folder: a, exists: true, chats: 3, recentChats: 2, imported: 0, unreadable: 0 },
      { folder: b, exists: true, chats: 1, recentChats: 0 },
      { folder: gone, exists: false, chats: 1 },
    ]);
    const pick = { folders: [a, b, gone], recentOnly: true };
    expect(await it.router.call('import.start', pick)).toEqual({ total: 2 });
    expect(await it.until('import.finished')).toEqual({
      projects: 1,
      chats: 2,
      skipped: 0,
      failed: 0,
      stopped: false,
    });
    expect(it.events.filter(({ topic }) => topic === 'import.progress').at(-1)?.data).toEqual({
      done: 2,
      total: 2,
      project: { folder: a, sources: ['claude-code'], done: 2, total: 2, added: 2 },
    });
    await it.handle.dispose?.();
  });

  test('stopping keeps the chats that are in', async () => {
    const home = temps.make('usagii-app-import-stop-');
    const a = join(home, 'a');
    mkdirSync(a);
    const it = setup(home, chatsIn(a, 60, Date.now()));
    await it.router.call('import.scan', {});
    await it.until('import.found');
    await it.router.call('import.start', { folders: [a], recentOnly: false });
    await it.until('import.progress');
    await it.router.call('import.stop', {});
    const done = await it.until('import.finished');
    expect(done.stopped).toBe(true);
    const db = new Database(join(home, 'profile.db'), { readonly: true });
    expect(db.query('SELECT count(*) AS c FROM thread').get()).toEqual({ c: done.chats as number });
    db.close();
    await it.handle.dispose?.();
    rmSync(a, { recursive: true });
  });
});
