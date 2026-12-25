import type { Database, SQLQueryBindings } from 'bun:sqlite';
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { mainCheckoutOf, projectFolder } from '../app/project-overrides';
import { DiskBlobStore } from '../blobs/disk-store';
import { hideSecrets, hideSecretsIn } from '../preview/hide-secrets';
import { pretokenize } from '../search/tokenize';
import { keyOf, type ProjectRow } from './shared-projects';

type Schema = 'main' | 'shared';
type Row = Record<string, SQLQueryBindings>;

export interface SharedSessionsPlace {
  /** The open profile. */
  readonly me: string;
  /** All profiles there are; a session whose profile was deleted belongs to whoever asks first. */
  readonly profiles: readonly string[];
  readonly blobsDir: string;
  readonly sharedBlobsDir: string;
  /** Read-only fallback for shared blobs written before `shared-blobs` existed; never deleted from. */
  readonly legacySharedBlobsDir?: string;
}

/** What a database remembers of one shared session. */
interface Mark {
  /** The profile it was started in. */
  readonly home: string;
  /** Its project, as `keyOf` spells it. */
  readonly project: string;
  /** Goes up with every change that was shared. */
  readonly stamp: number;
  /** Only in the profile: what the session looked like when both copies were the same. */
  readonly seen?: string;
}

/** In both databases, scoped to a session. */
const MARK_KEY = 'profile.session';
/** In the profile, scoped to a session another profile started and this one kept: its project. */
const KEPT_KEY = 'profile.keptSession';
/** In the shared database, scoped to a project: its sessions are shared too. */
const SESSIONS_KEY = 'profile.projectSessions';
const DIGEST_RE = /^[0-9a-f]{64}$/;

const TURNS = (schema: Schema): string =>
  `message_id IN (SELECT turn_id FROM ${schema}.turn WHERE thread_id = ?1)`;
const THREAD = (): string => 'thread_id = ?1';

/** Everything a session is made of, besides its events. `text` and `json` columns can hold secrets. */
const TABLES: readonly {
  readonly table: string;
  readonly where: (schema: Schema) => string;
  readonly text?: readonly string[];
  readonly json?: readonly string[];
}[] = [
  { table: 'thread', where: THREAD, text: ['title'] },
  { table: 'turn', where: THREAD },
  { table: 'thread_filter', where: THREAD },
  { table: 'thread_worktree', where: THREAD },
  { table: 'checklist_item', where: THREAD },
  { table: 'message_part', where: TURNS, text: ['text'], json: ['blob_ref'] },
  { table: 'context_pins', where: THREAD },
  { table: 'context_snapshots', where: THREAD, json: ['snapshot_json'] },
  { table: 'compaction_checkpoints', where: THREAD, text: ['summary_md'] },
  {
    table: 'subagent_runs',
    where: () => 'parent_thread_id = ?1',
    text: ['return_envelope'],
    json: ['steps_json'],
  },
  { table: 'search_doc', where: THREAD, text: ['title', 'body'] },
];

/**
 * @primitive SharedSessions
 * @invariants
 * - A shared session is a whole copy in every profile and one in the shared database, so nothing that reads or writes
 *   sessions knows about sharing. `push` adds what is new here to the shared copy, `pull` the other way round. Events
 *   are only ever added, never replaced.
 * - Secrets are hidden on the way out. What a profile wrote itself is never replaced by the copy without secrets.
 * - A session with a running turn is not pushed. Each session travels in one transaction.
 * - Two copies that went on separately (only after a crash) are left alone; neither overwrites the other.
 * - `home` is the profile a session was started in. When its project stops sharing sessions, it goes back there with
 *   everything written since, and leaves the other profiles and the shared database for good.
 * - Never shared: approvals, queued messages, undo points, token counts, handoff packets and side chats.
 * - Needs the shared database attached as `shared`.
 * @consumers `createSharedSettingsStore`, `packages/engine/test/shared-sessions.test.ts`
 */
export function createSharedSessions(db: Database, now: () => number, place: SharedSessionsPlace) {
  const blobs = new DiskBlobStore(place.blobsDir);
  const sharedBlobs = new DiskBlobStore(place.sharedBlobsDir);
  const all = <T = Row>(sql: string, ...input: SQLQueryBindings[]): T[] =>
    db.query<T, SQLQueryBindings[]>(sql).all(...input);
  const one = <T = Row>(sql: string, ...input: SQLQueryBindings[]): T | null =>
    db.query<T, SQLQueryBindings[]>(sql).get(...input);
  const run = (sql: string, ...input: SQLQueryBindings[]): void => {
    db.query<unknown, SQLQueryBindings[]>(sql).run(...input);
  };

  const parse = (json: string | undefined): Mark | undefined => {
    try {
      return json === undefined ? undefined : (JSON.parse(json) as Mark);
    } catch {
      return undefined;
    }
  };
  const marks = (schema: Schema): Map<string, Mark> => {
    const found = new Map<string, Mark>();
    for (const { scope, json } of all<{ scope: string; json: string }>(
      `SELECT scope, json FROM ${schema}.app_setting WHERE key = ?1`,
      MARK_KEY,
    )) {
      const mark = parse(json);
      if (mark) found.set(scope, mark);
    }
    return found;
  };
  const markOf = (schema: Schema, id: string): Mark | undefined =>
    parse(
      one<{ json: string }>(
        `SELECT json FROM ${schema}.app_setting WHERE key = ?1 AND scope = ?2`,
        MARK_KEY,
        id,
      )?.json,
    );
  const setMark = (schema: Schema, id: string, mark: Mark | undefined): void => {
    if (mark === undefined) {
      run(`DELETE FROM ${schema}.app_setting WHERE key = ?1 AND scope = ?2`, MARK_KEY, id);
      return;
    }
    run(
      `INSERT OR REPLACE INTO ${schema}.app_setting (key, scope, json, updated_at) VALUES (?1, ?2, ?3, ?4)`,
      MARK_KEY,
      id,
      JSON.stringify(mark),
      now(),
    );
  };

  const sharing = (): Set<string> =>
    new Set(
      all<{ scope: string }>(
        'SELECT scope FROM shared.app_setting WHERE key = ?1',
        SESSIONS_KEY,
      ).map((row) => row.scope),
    );
  const myProjects = (): Map<string, string> =>
    new Map(
      all<ProjectRow & Row>('SELECT project_id, root_path, distro FROM main.project').map((row) => [
        keyOf(row),
        row.project_id,
      ]),
    );

  const checkouts = new Map<string, string | null>();
  const mainCheckout = (folder: string): string | null => {
    const known = checkouts.get(folder);
    if (known !== undefined) return known;
    const main = mainCheckoutOf(folder);
    checkouts.set(folder, main);
    return main;
  };
  /** The project a session runs in: its folder is the project's, or a Git worktree of it. */
  const projectOf = (id: string, projects: ReadonlyMap<string, string>): string | undefined => {
    const at = one<{ root_path: string; distro: string | null }>(
      'SELECT root_path, distro FROM main.thread_worktree WHERE thread_id = ?1',
      id,
    );
    if (!at) return undefined;
    const own = keyOf(at);
    if (projects.has(own)) return own;
    const main = mainCheckout(projectFolder(at.root_path, at.distro));
    const key = main === null ? undefined : keyOf({ root_path: main, distro: at.distro });
    return key !== undefined && projects.has(key) ? key : undefined;
  };

  const lastRev = (schema: Schema, id: string): number =>
    one<{ rev: number | null }>(
      `SELECT MAX(thread_rev) AS rev FROM ${schema}.event_log WHERE thread_id = ?1`,
      id,
    )?.rev ?? 0;
  /** Changes with everything about a session that is worth sharing. */
  const looks = (id: string): string =>
    JSON.stringify([
      lastRev('main', id),
      ...Object.values(
        one(
          `SELECT t.title, t.title_source, t.revision, t.deleted_at,
                  (SELECT updated_at FROM main.thread_filter WHERE thread_id = t.thread_id) AS f,
                  (SELECT updated_at FROM main.thread_worktree WHERE thread_id = t.thread_id) AS w
             FROM main.thread t WHERE t.thread_id = ?1`,
          id,
        ) ?? {},
      ),
    ]);
  /** Whether one copy is the beginning of the other. */
  const samePast = (id: string): boolean => {
    const rev = Math.min(lastRev('main', id), lastRev('shared', id));
    if (rev === 0) return true;
    const at = (schema: Schema) =>
      one<{ event_id: string }>(
        `SELECT event_id FROM ${schema}.event_log WHERE thread_id = ?1 AND thread_rev = ?2`,
        id,
        rev,
      )?.event_id;
    return at('main') === at('shared');
  };

  const copyFile = (from: string, to: string, digest: string): boolean => {
    let found = false;
    for (const name of [digest, `${digest}.meta.json`]) {
      if (!existsSync(join(from, name))) continue;
      found = true;
      if (!existsSync(join(to, name))) copyFileSync(join(from, name), join(to, name));
    }
    return found;
  };
  /** Takes a stored image or long output along. A changed output gets another digest, which is returned. */
  const shareBlob = (digest: string): string => {
    if (copyFile(place.blobsDir, place.sharedBlobsDir, digest)) return digest;
    if (!existsSync(join(place.blobsDir, 'text', digest))) return digest;
    try {
      return sharedBlobs.putText(hideSecrets(blobs.getText(digest).contentText, KEEP)).digest;
    } catch {
      // Unreadable here too.
      return digest;
    }
  };
  const takeFrom = (sharedDir: string, digest: string): boolean => {
    if (copyFile(sharedDir, place.blobsDir, digest)) return true;
    const from = join(sharedDir, 'text');
    if (!existsSync(join(from, digest))) return false;
    mkdirSync(join(place.blobsDir, 'text'), { recursive: true });
    return copyFile(from, join(place.blobsDir, 'text'), digest);
  };
  const takeBlobs = (json: unknown): void => {
    for (const digest of digestsIn(json)) {
      if (takeFrom(place.sharedBlobsDir, digest)) continue;
      if (place.legacySharedBlobsDir && place.legacySharedBlobsDir !== place.blobsDir) {
        takeFrom(place.legacySharedBlobsDir, digest);
      }
    }
  };
  const outgoing = (text: string): string => (DIGEST_RE.test(text) ? shareBlob(text) : text);
  const hideJson = (json: string, publishBlobs = true): string => {
    try {
      return JSON.stringify(
        hideSecretsIn(JSON.parse(json), publishBlobs ? outgoing : (text) => text),
      );
    } catch {
      return hideSecrets(json);
    }
  };

  /** Streamed text is stored in pieces with byte positions, and a secret can be cut in two by them. */
  const hidePieces = (events: Row[]): void => {
    const groups = new Map<string, { row: Row; payload: { startByte: number; text: string } }[]>();
    for (const row of events) {
      if (!String(row.kind).endsWith('.range')) continue;
      const payload = JSON.parse(String(row.payload_json));
      if (typeof payload.text !== 'string' || typeof payload.startByte !== 'number') continue;
      const key = `${String(row.kind)}|${String(row.turn_id)}`;
      const group = groups.get(key) ?? [];
      group.push({ row, payload });
      groups.set(key, group);
    }
    for (const group of groups.values()) {
      const whole = group.map(({ payload }) => payload.text).join('');
      const hidden = hideSecrets(whole, KEEP);
      if (hidden === whole) continue;
      const bytes = Buffer.from(hidden);
      let at = 0;
      for (const { row, payload } of group) {
        const end = at + Buffer.byteLength(payload.text);
        row.payload_json = JSON.stringify({
          ...payload,
          text: bytes.subarray(at, end).toString('utf8'),
        });
        at = end;
      }
    }
  };

  const insert = (schema: Schema, table: string, row: Row, onConflict: string): void => {
    const columns = Object.keys(row);
    run(
      `INSERT INTO ${schema}.${table} (${columns.join(', ')})
       VALUES (${columns.map((_, index) => `?${index + 1}`).join(', ')}) ${onConflict}`,
      ...Object.values(row),
    );
  };

  const copyEvents = (from: Schema, id: string): void => {
    const to = from === 'main' ? 'shared' : 'main';
    const events = all(
      `SELECT * FROM ${from}.event_log WHERE thread_id = ?1 AND thread_rev > ?2 ORDER BY thread_rev`,
      id,
      lastRev(to, id),
    );
    if (from === 'main') hidePieces(events);
    for (const { seq: _seq, ...row } of events) {
      if (from === 'main' && !String(row.kind).endsWith('.range')) {
        let json = hideJson(String(row.payload_json));
        if (row.kind === 'turn.started') {
          // Tells the other profiles who wrote this turn. Turns without it are the reader's own.
          json = JSON.stringify({ profile: place.me, ...JSON.parse(json) });
        }
        row.payload_json = json;
      }
      if (from === 'shared') takeBlobs(row.payload_json);
      insert(to, 'event_log', row, '');
    }
  };

  const copyTables = (from: Schema, id: string): void => {
    const to = from === 'main' ? 'shared' : 'main';
    const remappedDigests = new Map<string, string>();
    for (const { table, where, text = [], json = [] } of TABLES) {
      const keys = all<{ name: string; pk: number }>(`PRAGMA ${from}.table_info(${table})`)
        .filter((column) => column.pk > 0)
        .map((column) => column.name);
      const hidden = (row: Row, publishBlobs = true): Row => {
        const next = { ...row };
        for (const column of text) {
          if (typeof next[column] === 'string') next[column] = hideSecrets(next[column] as string);
        }
        for (const column of json) {
          if (typeof next[column] === 'string') {
            next[column] = hideJson(next[column] as string, publishBlobs);
          }
        }
        return next;
      };
      if (table === 'context_pins') run(`DELETE FROM ${to}.${table} WHERE thread_id = ?1`, id);
      for (const source of all(`SELECT * FROM ${from}.${table} WHERE ${where(from)}`, id)) {
        const row = from === 'main' ? hidden(source, true) : source;
        if (table === 'compaction_checkpoints' && row.up_to_event_id !== null) {
          // Event numbers differ between databases; the position within the session does not.
          row.up_to_event_id =
            one<{ seq: number }>(
              `SELECT b.seq FROM ${from}.event_log a JOIN ${to}.event_log b
                 ON b.thread_id = a.thread_id AND b.thread_rev = a.thread_rev WHERE a.seq = ?1`,
              Number(row.up_to_event_id),
            )?.seq ?? null;
        }
        if (table === 'message_part' && typeof row.digest === 'string') {
          if (from === 'main') {
            const original = row.digest;
            const sharedDigest = shareBlob(original);
            row.digest = sharedDigest;
            if (sharedDigest !== original) remappedDigests.set(original, sharedDigest);
          } else {
            takeBlobs(row.digest);
          }
        }
        if (from === 'shared' && text.length + json.length > 0) {
          const mine = one(
            `SELECT * FROM main.${table} WHERE ${keys.map((key, index) => `${key} = ?${index + 1}`).join(' AND ')}`,
            ...keys.map((key) => row[key] ?? null),
          );
          // The same row, only without the secrets this profile wrote itself.
          if (mine) {
            const known = hidden(mine, false);
            for (const column of [...text, ...json]) {
              if (known[column] === row[column]) row[column] = mine[column] ?? null;
            }
          }
        }
        const changes = Object.keys(row).filter((column) => !keys.includes(column));
        insert(
          to,
          table,
          row,
          `ON CONFLICT(${keys.join(', ')}) DO UPDATE SET ${changes.map((column) => `${column} = excluded.${column}`).join(', ')}`,
        );
        if (table === 'search_doc' && to === 'main' && hasSearch()) {
          run('DELETE FROM main.search_fts WHERE source_id = ?1', row.source_id ?? null);
          run(
            'INSERT INTO main.search_fts (source_id, thread_id, title_tok, body_tok) VALUES (?1, ?2, ?3, ?4)',
            row.source_id ?? null,
            id,
            pretokenize(String(row.title)),
            pretokenize(String(row.body)),
          );
        }
      }
    }
    if (from === 'main') {
      // Which profile put an image in makes no difference to the others.
      run(
        `INSERT OR IGNORE INTO shared.blob_desc SELECT * FROM main.blob_desc WHERE digest IN
           (SELECT digest FROM shared.message_part WHERE ${TURNS('shared')})`,
        id,
      );
      for (const [original, sharedDigest] of remappedDigests) {
        const desc = one('SELECT * FROM main.blob_desc WHERE digest = ?1', original);
        if (desc)
          insert(
            'shared',
            'blob_desc',
            { ...desc, digest: sharedDigest },
            'ON CONFLICT DO NOTHING',
          );
      }
    } else {
      run(
        `INSERT OR IGNORE INTO main.blob_desc SELECT * FROM shared.blob_desc WHERE digest IN
           (SELECT digest FROM shared.message_part WHERE ${TURNS('shared')})`,
        id,
      );
    }
  };
  /** The search index is made when it is first needed, from everything there is. */
  const hasSearch = (): boolean =>
    one("SELECT 1 FROM main.sqlite_master WHERE name = 'search_fts'") !== null;

  /** Files to delete once the transaction that no longer needs them is through. */
  let unused: string[] = [];
  const once = <T>(work: () => T): T => {
    unused = [];
    const result = db.transaction(() => {
      // Rows arrive and go table by table.
      db.run('PRAGMA defer_foreign_keys = ON');
      return work();
    })();
    for (const file of unused) {
      rmSync(file, { force: true });
      rmSync(`${file}.meta.json`, { force: true });
    }
    return result;
  };

  /** Deletes a session for real, in a log that otherwise only grows. */
  const erase = (schema: Schema, id: string): void => {
    const digests = new Set(
      [
        ...all<{ json: string }>(
          `SELECT payload_json AS json FROM ${schema}.event_log WHERE thread_id = ?1`,
          id,
        ),
        ...all<{ json: string }>(
          `SELECT digest AS json FROM ${schema}.message_part WHERE digest IS NOT NULL AND ${TURNS(schema)}`,
          id,
        ),
      ].flatMap(({ json }) => digestsIn(json)),
    );
    const guard = one<{ sql: string }>(
      `SELECT sql FROM ${schema}.sqlite_master WHERE type = 'trigger' AND name = 'event_log_no_delete'`,
    )?.sql;
    if (guard) db.run(`DROP TRIGGER ${schema}.event_log_no_delete`);
    run(
      `DELETE FROM ${schema}.command_receipt WHERE first_seq IN
         (SELECT seq FROM ${schema}.event_log WHERE thread_id = ?1)
         OR last_seq IN (SELECT seq FROM ${schema}.event_log WHERE thread_id = ?1)`,
      id,
    );
    run(`DELETE FROM ${schema}.message_part WHERE ${TURNS(schema)}`, id);
    for (const { name } of all<{ name: string }>(
      `SELECT name FROM ${schema}.sqlite_master WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%'
         AND name NOT LIKE '%\\_fts\\_%' ESCAPE '\\'`,
    )) {
      const columns = all<{ name: string }>(`PRAGMA ${schema}.table_info("${name}")`).map(
        (column) => column.name,
      );
      if (columns.includes('thread_id')) {
        run(`DELETE FROM ${schema}."${name}" WHERE thread_id = ?1`, id);
      } else if (columns.includes('parent_thread_id')) {
        run(`DELETE FROM ${schema}."${name}" WHERE parent_thread_id = ?1`, id);
      }
    }
    if (schema === 'main' && hasSearch()) {
      run('DELETE FROM main.search_fts WHERE thread_id = ?1', id);
    }
    if (guard) db.run(guard.replace(/^CREATE TRIGGER\s+/i, `CREATE TRIGGER ${schema}.`));
    setMark(schema, id, undefined);
    const dir = schema === 'main' ? place.blobsDir : place.sharedBlobsDir;
    for (const digest of digests) {
      const isUsed =
        one(
          `SELECT 1 FROM ${schema}.event_log WHERE instr(payload_json, ?1) > 0
           UNION ALL SELECT 1 FROM ${schema}.message_part WHERE digest = ?1 LIMIT 1`,
          digest,
        ) !== null;
      if (isUsed) continue;
      unused.push(join(dir, digest), join(dir, 'text', digest));
    }
  };

  /** True when the shared copy has everything this profile has. */
  const push = (id: string): boolean => {
    const shared = markOf('shared', id);
    const mine = markOf('main', id);
    const state = looks(id);
    if (shared && mine?.stamp === shared.stamp && mine.seen === state) return true;
    if ((shared?.stamp ?? 0) > (mine?.stamp ?? 0) || !samePast(id)) return false;
    if (one("SELECT 1 FROM main.turn WHERE thread_id = ?1 AND status = 'open'", id)) return false;
    const project = shared?.project ?? projectOf(id, myProjects());
    if (project === undefined) return false;
    copyEvents('main', id);
    copyTables('main', id);
    const mark: Mark = {
      home: shared?.home ?? place.me,
      project,
      stamp: (shared?.stamp ?? 0) + 1,
    };
    setMark('shared', id, mark);
    setMark('main', id, { ...mark, seen: state });
    return true;
  };
  const pull = (id: string): boolean => {
    const shared = markOf('shared', id);
    if (!shared) return false;
    if ((markOf('main', id)?.stamp ?? 0) >= shared.stamp) return true;
    if (lastRev('main', id) > lastRev('shared', id) || !samePast(id)) return false;
    copyEvents('shared', id);
    copyTables('shared', id);
    setMark('main', id, { ...shared, seen: looks(id) });
    return true;
  };

  /** The session is only this profile's from now on. */
  const release = (id: string, mark: Mark): void => {
    setMark('main', id, undefined);
    if (mark.home === place.me) return;
    // The sidebar of this profile never filed it itself.
    run(
      `INSERT OR REPLACE INTO main.app_setting (key, scope, json, updated_at) VALUES (?1, ?2, ?3, ?4)`,
      KEPT_KEY,
      id,
      JSON.stringify(mark.project),
      now(),
    );
  };

  /** Sessions of projects that no longer share them, back from the shared database to this profile. */
  const comeHome = (): void => {
    const on = sharing();
    for (const [id, mark] of marks('shared')) {
      const isMine = mark.home === place.me || !place.profiles.includes(mark.home);
      if (!isMine || on.has(mark.project)) continue;
      once(() => {
        // A copy that went on separately stays as this profile has it.
        if (!pull(id) && samePast(id) && lastRev('main', id) < lastRev('shared', id)) return;
        erase('shared', id);
        release(id, mark);
      });
    }
  };
  /** Takes sessions of other profiles away from this one once their project stopped sharing them. */
  const sendHome = (): void => {
    const on = sharing();
    for (const [id, mark] of marks('main')) {
      if (on.has(mark.project)) continue;
      once(() => {
        const isBorrowed = mark.home !== place.me && place.profiles.includes(mark.home);
        const isSafe = markOf('shared', id) ? push(id) : mark.seen === looks(id);
        if (isBorrowed && isSafe) erase('main', id);
        // Nobody else has what is in here, so it stays as this profile's own.
        else if (!markOf('shared', id)) release(id, mark);
      });
    }
  };

  return {
    comeHome,
    sendHome,
    /** The first other profile was just made: every profile keeps the sessions it has. */
    clear(): void {
      for (const id of marks('shared').keys()) once(() => erase('shared', id));
      run('DELETE FROM shared.app_setting WHERE key = ?1', SESSIONS_KEY);
      run('DELETE FROM main.app_setting WHERE key = ?1', MARK_KEY);
    },
    /** Keys of the projects whose sessions are shared. */
    sharing,
    setSharing(project: string, on: boolean): void {
      if (on) {
        run(
          `INSERT OR REPLACE INTO shared.app_setting (key, scope, json, updated_at) VALUES (?1, ?2, 'true', ?3)`,
          SESSIONS_KEY,
          project,
          now(),
        );
        return;
      }
      run('DELETE FROM shared.app_setting WHERE key = ?1 AND scope = ?2', SESSIONS_KEY, project);
      comeHome();
    },
    /** Sessions another profile changed. The ones this profile has must be pulled before anyone uses them. */
    toPull(): { readonly known: string[]; readonly fresh: string[] } {
      const on = sharing();
      const projects = myProjects();
      const mine = marks('main');
      const known: string[] = [];
      const fresh: string[] = [];
      for (const [id, mark] of marks('shared')) {
        if (!on.has(mark.project) || !projects.has(mark.project)) continue;
        if ((mine.get(id)?.stamp ?? 0) >= mark.stamp) continue;
        if (one('SELECT 1 FROM main.thread WHERE thread_id = ?1', id)) known.push(id);
        else if (one('SELECT 1 FROM shared.thread WHERE thread_id = ?1 AND deleted_at IS NULL', id))
          fresh.push(id);
      }
      return { known, fresh };
    },
    toPush(): string[] {
      const on = sharing();
      const projects = myProjects();
      const mine = marks('main');
      return all<{ id: string; deleted: number | null }>(
        `SELECT thread_id AS id, deleted_at AS deleted FROM main.thread t WHERE kind = 'session'
           AND NOT EXISTS (SELECT 1 FROM main.turn WHERE thread_id = t.thread_id AND status = 'open')
         ORDER BY updated_at DESC`,
      )
        .filter(({ id, deleted }) => {
          const mark = mine.get(id);
          if (mark) return mark.seen !== looks(id);
          if (deleted !== null || on.size === 0) return false;
          const project = projectOf(id, projects);
          return project !== undefined && on.has(project);
        })
        .map(({ id }) => id);
    },
    push: (id: string): boolean => once(() => push(id)),
    pull: (id: string): boolean => once(() => pull(id)),
    /** The project of every session this profile shares or kept from another one, by project id. */
    homes(): Record<string, string[]> {
      const projects = myProjects();
      const homes: Record<string, string[]> = {};
      const kept: [string, string][] = [];
      for (const { scope, json } of all<{ scope: string; json: string }>(
        'SELECT scope, json FROM main.app_setting WHERE key = ?1',
        KEPT_KEY,
      )) {
        try {
          kept.push([scope, String(JSON.parse(json))]);
        } catch {
          // Ignore malformed kept-session records.
        }
      }
      const shared = [...marks('main')].map(([id, mark]) => [id, mark.project] as const);
      for (const [id, key] of new Map([...kept, ...shared])) {
        const project = projects.get(key);
        if (project === undefined) continue;
        homes[project] ??= [];
        homes[project].push(id);
      }
      return homes;
    },
  };
}

const KEEP = { keepLength: true } as const;

/** Digests of stored files mentioned anywhere in a JSON text. */
function digestsIn(json: unknown): string[] {
  return typeof json === 'string'
    ? (json.match(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/g) ?? [])
    : [];
}
