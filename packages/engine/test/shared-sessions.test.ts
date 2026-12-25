import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProjectRecord } from '@usagii/shared';
import { DiskBlobStore } from '../src/blobs/disk-store';
import { SqliteWorkerClient } from '../src/db/worker-client';
import { SharedSettings } from '../src/profiles/shared-settings';

const ME = 'principal-1';
const KEY = 'sk-live1234567890abcdef';
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const dirs: string[] = [];
const workers: SqliteWorkerClient[] = [];
afterEach(async () => {
  for (const worker of workers.splice(0)) await worker.close();
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

interface Opened {
  readonly rows: Awaited<ReturnType<typeof readRows>>;
}
type Rows = ReadonlyArray<{ kind: string; payload: Record<string, unknown> }>;
async function readRows(worker: SqliteWorkerClient, threadId: string): Promise<Rows> {
  const { rows } = await worker.threadOp<{ rows: { kind: string; payloadJson: string }[] }>(
    'openThreadFull',
    { principalId: ME, threadId, afterSeq: null, limit: 200 },
  );
  return rows.map(({ kind, payloadJson }) => ({ kind, payload: JSON.parse(payloadJson) }));
}
const said = (rows: Opened['rows']): string[] =>
  rows.flatMap(({ kind, payload }) =>
    kind === 'turn.started'
      ? [String(payload.prompt)]
      : kind === 'text.range'
        ? [String(payload.text)]
        : [],
  );

function computer(profiles = ['default', 'work', 'home']) {
  const dir = mkdtempSync(join(tmpdir(), 'usagii-shared-sessions-'));
  dirs.push(dir);
  let commands = 0;
  const command = () => `command-${++commands}`;
  /** Opens a profile as the engine does. The one before it has to be closed. */
  const open = async (name: string, how: 'take' | 'restart' = 'take') => {
    const worker = new SqliteWorkerClient();
    workers.push(worker);
    await worker.open(join(dir, `${name}.db`));
    const shared = new SharedSettings({
      worker,
      path: join(dir, 'shared-settings.db'),
      isDefault: name === 'default',
      sessions: () => ({
        me: name,
        profiles,
        blobsDir: join(dir, name, 'blobs'),
        sharedBlobsDir: join(dir, 'shared-blobs'),
      }),
    });
    await shared.open(how);
    const list = async () =>
      (
        await worker.threadOp<{ items: { threadId: string; title: string }[] }>('listThreads', {
          principalId: ME,
          cursor: null,
          limit: 50,
        })
      ).items;
    const start = async (threadId: string, prompt: string): Promise<string> =>
      (
        await worker.turn<{ turnId: string }>('startTurn', {
          principalId: ME,
          threadId,
          commandId: command(),
          prompt,
          presetId: 'builder',
          route: 'acp',
          harnessId: 'claude-code',
        })
      ).turnId;
    return {
      worker,
      shared,
      blobs: new DiskBlobStore(join(dir, name, 'blobs')),
      list,
      titles: async () => (await list()).map((item) => item.title).sort(),
      project: (id: string, rootPath: string) =>
        worker.projectOp('upsertProject', {
          projectId: id,
          name: id,
          rootPath,
          envKind: 'windows',
          distro: null,
          defaultBranch: 'main',
        }),
      projects: async () =>
        (await worker.projectOp<ProjectRecord[]>('listProjects', undefined)).map(
          (item) => item.projectId,
        ),
      session: async (title: string, rootPath: string): Promise<string> => {
        const { threadId } = await worker.turn<{ threadId: string }>('createThread', {
          principalId: ME,
          title,
          commandId: command(),
        });
        await worker.acpOp('setThreadWorktree', {
          threadId,
          rootPath,
          envKind: 'windows',
          distro: null,
        });
        return threadId;
      },
      start,
      say: async (threadId: string, prompt: string, answer: readonly string[]): Promise<string> => {
        const turnId = await start(threadId, prompt);
        let startByte = 0;
        for (const text of answer) {
          await worker.turn('appendText', {
            principalId: ME,
            threadId,
            turnId,
            commandId: command(),
            startByte,
            text,
          });
          startByte += Buffer.byteLength(text);
        }
        await worker.turn('finishTurn', {
          principalId: ME,
          threadId,
          turnId,
          commandId: command(),
          status: 'completed',
          needsReview: false,
          reason: 'completed',
          usage: null,
        });
        return turnId;
      },
      remove: (threadId: string) =>
        worker.threadOp('deleteThread', { principalId: ME, threadId, commandId: command() }),
      rows: (threadId: string) => readRows(worker, threadId),
      said: async (threadId: string) => said(await readRows(worker, threadId)),
      close: () => worker.close(),
    };
  };
  const look = (file: string, sql: string): unknown[] => {
    const db = new Database(join(dir, file), { readonly: true });
    try {
      return db.query(sql).all();
    } finally {
      db.close();
    }
  };
  return { dir, open, look };
}

describe('shared sessions', () => {
  test('a session goes on in another profile and comes back complete', async () => {
    const { open } = computer();
    const first = await open('default', 'restart');
    await first.project('shop', 'C:\\code\\shop');
    const id = await first.session('Checkout', 'C:\\code\\shop');
    const other = await first.session('Elsewhere', 'C:\\code\\other');
    await first.say(id, 'one', ['eins']);
    await first.shared.setProject('shop', 'sessions', []);
    expect(first.shared.projects).toEqual({ projects: ['shop'], withSessions: ['shop'] });
    // Written after sharing began, and a session that is new.
    await first.say(id, 'two', ['zwei']);
    await first.session('Cart', 'C:\\code\\shop');
    await first.close();

    const work = await open('work');
    expect(await work.titles()).toEqual(['Cart', 'Checkout']);
    expect(await work.said(id)).toEqual(['one', 'eins', 'two', 'zwei']);
    expect((await work.shared.sessionHomes()).shop).toHaveLength(2);
    await work.say(id, 'three', ['drei']);
    await work.close();

    const again = await open('default');
    expect(await again.said(id)).toEqual(['one', 'eins', 'two', 'zwei', 'three', 'drei']);
    expect(
      (await again.rows(id)).filter((r) => r.kind === 'turn.started').map((r) => r.payload.profile),
    ).toEqual([undefined, undefined, 'work']);
    expect(await again.titles()).toEqual(['Cart', 'Checkout', 'Elsewhere']);
    expect(await again.said(other)).toEqual([]);
    // Nothing changed: opening once more adds nothing.
    await again.close();
    expect(await (await open('work')).said(id)).toHaveLength(6);
  });

  test('only the project itself is shared unless the user chose its sessions', async () => {
    const { open } = computer();
    const first = await open('default', 'restart');
    await first.project('shop', 'C:\\code\\shop');
    await first.session('Checkout', 'C:\\code\\shop');
    await first.shared.setProject('shop', 'project', []);
    await first.close();
    const work = await open('work');
    expect(await work.projects()).toEqual(['shop']);
    expect(await work.titles()).toEqual([]);
  });

  test('secrets and session ids stay at home, also when a secret was streamed in pieces', async () => {
    const { open, look } = computer();
    const first = await open('default', 'restart');
    await first.project('shop', 'C:\\code\\shop');
    const id = await first.session('Checkout', 'C:\\code\\shop');
    const turnId = await first.say(id, `use ${KEY} please`, [
      'Größe: sk-live1234',
      '567890abcdef and on ✓',
    ]);
    const output = first.blobs.putText(`API_KEY=${KEY}\nlong output`).digest;
    await first.worker.acpOp('appendAcpEvent', {
      principalId: ME,
      threadId: id,
      turnId,
      presetId: 'builder',
      kind: 'tool.update',
      eventId: 'tool-1',
      idempotencyKey: 'tool-1',
      payload: {
        sessionId: 'claude-session-77',
        toolCallId: 't1',
        ordinal: 1,
        status: 'completed',
        outputRef: { digest: output, byteLength: 40 },
      },
    });
    await first.shared.setProject('shop', 'sessions', []);
    await first.close();

    const everything = JSON.stringify([
      look('shared-settings.db', 'SELECT payload_json FROM event_log'),
      look('shared-settings.db', 'SELECT * FROM message_part'),
      look('shared-settings.db', 'SELECT * FROM search_doc'),
    ]);
    expect(everything).not.toContain('live1234');
    expect(everything).not.toContain('567890abcdef');
    expect(everything).not.toContain('claude-session-77');

    const work = await open('work');
    const [prompt, ...answer] = await work.said(id);
    expect(prompt).toBe('use [hidden secret] please');
    expect(answer.join('')).toMatch(/^Größe: \[hidden secret\] +and on ✓$/);
    expect(Buffer.byteLength(answer.join(''))).toBe(Buffer.byteLength(`Größe: ${KEY} and on ✓`));
    const update = (await work.rows(id)).find((row) => row.kind === 'tool.update');
    const ref = update?.payload.outputRef as { digest: string };
    expect(work.blobs.getText(ref.digest).contentText).toMatch(
      /^API_KEY=\[hidden secret\] *\nlong output$/,
    );
    await work.say(id, 'next', ['ok']);
    await work.close();

    const again = await open('default');
    expect((await again.said(id)).join('|')).toBe(
      `use ${KEY} please|Größe: sk-live1234|567890abcdef and on ✓|next|ok`,
    );
  });

  test('images come along', async () => {
    const { open } = computer();
    const first = await open('default', 'restart');
    await first.project('shop', 'C:\\code\\shop');
    const id = await first.session('Checkout', 'C:\\code\\shop');
    const image = first.blobs.put({
      mediaType: 'image/png',
      width: 1,
      height: 1,
      contentBase64: PNG,
    });
    const turnId = await first.say(id, 'see', ['nice']);
    await first.worker.threadOp('saveMessageParts', {
      principalId: ME,
      threadId: id,
      turnId,
      profile: 'p-default',
      parts: [
        { kind: 'text', text: 'see' },
        {
          kind: 'image',
          digest: image.digest,
          mediaType: 'image/png',
          width: 1,
          height: 1,
          label: 'shot',
        },
      ],
    });
    await first.shared.setProject('shop', 'sessions', []);
    await first.close();
    const work = await open('work');
    expect(work.blobs.get(image.digest).contentBase64).toBe(PNG);
    const parts = await work.worker.threadOp('getMessageParts', {
      principalId: ME,
      threadId: id,
      turnId,
      afterOrdinal: 0,
      profile: 'p-work',
    });
    expect(JSON.stringify(parts)).toContain(image.digest);
  });

  test('deleting counts everywhere', async () => {
    const { open } = computer();
    const first = await open('default', 'restart');
    await first.project('shop', 'C:\\code\\shop');
    const id = await first.session('Checkout', 'C:\\code\\shop');
    await first.say(id, 'one', ['eins']);
    await first.shared.setProject('shop', 'sessions', []);
    await first.close();
    const work = await open('work');
    await work.remove(id);
    await work.close();
    const again = await open('default');
    expect(await again.titles()).toEqual([]);
    await again.close();
    expect(await (await open('home')).titles()).toEqual([]);
  });

  test('when sharing stops every session goes back to where it was started', async () => {
    const { dir, open, look } = computer();
    const first = await open('default', 'restart');
    await first.project('shop', 'C:\\code\\shop');
    const mine = await first.session('From default', 'C:\\code\\shop');
    await first.say(mine, 'one', ['eins']);
    await first.shared.setProject('shop', 'sessions', []);
    await first.close();

    const work = await open('work');
    await work.say(mine, 'two', ['zwei']);
    const theirs = await work.session('From work', 'C:\\code\\shop');
    const image = work.blobs.put({
      mediaType: 'image/png',
      width: 1,
      height: 1,
      contentBase64: PNG,
    });
    const turnId = await work.say(theirs, 'a', ['b']);
    await work.worker.threadOp('saveMessageParts', {
      principalId: ME,
      threadId: theirs,
      turnId,
      profile: 'p-work',
      parts: [
        {
          kind: 'image',
          digest: image.digest,
          mediaType: 'image/png',
          width: 1,
          height: 1,
          label: 'x',
        },
      ],
    });
    await work.close();

    const again = await open('default');
    expect(await again.titles()).toEqual(['From default', 'From work']);
    await again.shared.setProject('shop', 'nothing', []);
    // Not taken away while it may be open, and what is still written is kept.
    await again.say(theirs, 'c', ['d']);
    await again.close();

    const later = await open('default');
    expect(await later.titles()).toEqual(['From default']);
    expect(await later.said(mine)).toEqual(['one', 'eins', 'two', 'zwei']);
    expect(existsSync(join(dir, 'default', 'blobs', image.digest))).toBe(false);
    // Still an ordinary log: it only grows.
    const db = new Database(join(dir, 'default.db'));
    expect(() => db.run('DELETE FROM event_log')).toThrow();
    db.close();
    await later.close();

    const back = await open('work');
    expect(await back.titles()).toEqual(['From work']);
    expect(await back.said(theirs)).toEqual(['a', 'b', 'c', 'd']);
    expect(back.blobs.get(image.digest).contentBase64).toBe(PNG);
    await back.close();
    expect(look('shared-settings.db', 'SELECT * FROM event_log')).toEqual([]);
    expect(look('shared-settings.db', 'SELECT * FROM thread')).toEqual([]);
  });

  test('a session whose turn still runs waits until it is over', async () => {
    const { open } = computer();
    const first = await open('default', 'restart');
    await first.project('shop', 'C:\\code\\shop');
    const id = await first.session('Checkout', 'C:\\code\\shop');
    await first.say(id, 'one', ['eins']);
    await first.shared.setProject('shop', 'sessions', []);
    await first.close();
    const busy = await open('default');
    await busy.start(id, 'two');
    await busy.close();

    const work = await open('work');
    expect(await work.said(id)).toEqual(['one', 'eins']);
    await work.close();
    const again = await open('default');
    await again.worker.turn('recoverOpenTurns', ME);
    await again.close();
    expect(await (await open('work')).said(id)).toEqual(['one', 'eins', 'two']);
  });

  test('two copies that went on separately both stay as they are', async () => {
    const { open } = computer();
    const first = await open('default', 'restart');
    await first.project('shop', 'C:\\code\\shop');
    const id = await first.session('Checkout', 'C:\\code\\shop');
    await first.say(id, 'one', ['eins']);
    await first.shared.setProject('shop', 'sessions', []);
    await first.close();
    // The engine died while a turn ran, and the session went on in another profile.
    const busy = await open('default');
    await busy.start(id, 'lost?');
    await busy.close();
    const work = await open('work');
    await work.say(id, 'two', ['zwei']);
    await work.close();

    const again = await open('default');
    await again.worker.turn('recoverOpenTurns', ME);
    expect(await again.said(id)).toEqual(['one', 'eins', 'lost?']);
    await again.shared.setProject('shop', 'nothing', []);
    await again.close();
    const back = await open('default');
    expect(await back.said(id)).toEqual(['one', 'eins', 'lost?']);
    await back.close();
  });

  test('the sessions of a deleted profile stay with the one that has them', async () => {
    const profiles = ['default', 'work'];
    const { open } = computer(profiles);
    const first = await open('default', 'restart');
    await first.project('shop', 'C:\\code\\shop');
    await first.shared.setProject('shop', 'sessions', []);
    await first.close();
    const work = await open('work');
    const id = await work.session('From work', 'C:\\code\\shop');
    await work.say(id, 'a', ['b']);
    await work.close();
    profiles.splice(1, 1, 'home');
    const again = await open('default');
    await again.shared.setProject('shop', 'nothing', []);
    await again.close();
    const back = await open('default');
    expect(await back.said(id)).toEqual(['a', 'b']);
    expect(await back.shared.sessionHomes()).toEqual({ shop: [id] });
  });
});
