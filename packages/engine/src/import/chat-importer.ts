import type { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import {
  IMPORT_PROJECT_MAX,
  IMPORT_RECENT_DAYS,
  type ImportProject,
  type ImportSource,
  projectRecordSchema,
  USER_TURN_PROMPT_MAX_BYTES,
} from '@usagii/shared';
import { folderKey, mainCheckoutOf } from '../app/project-overrides';
import { createAcpStore } from '../db/acp-store';
import { createProjectStore } from '../db/project-store';
import { createTurnStore } from '../db/turn-store';
import { classifyPath } from '../wsl/paths';
import { CHAT_SOURCES, type ChatSource, type FoundChat, type ImportedTurn } from './chat-sources';

/** A long answer is stored in pieces, like one that was streamed. */
const ANSWER_PIECE_BYTES = 16 * 1024;
/** Usagii and the harness it runs note the same message this far apart at most. */
const SAME_MOMENT_MS = 2 * 60_000;

const sha256 = (input: string): string =>
  new Bun.CryptoHasher('sha256').update(input).digest('hex');
const commandOf = (chat: Pick<FoundChat, 'source' | 'id'>): string =>
  `imp-${sha256(`${chat.source}:${chat.id}`).slice(0, 40)}`;

/** Splits text into pieces of at most `max` UTF-8 bytes without cutting a character. */
export function utf8Pieces(input: string, max: number): string[] {
  const pieces: string[] = [];
  let from = 0;
  let bytes = 0;
  for (let at = 0; at < input.length; ) {
    const char = String.fromCodePoint(input.codePointAt(at) ?? 0);
    const size = Buffer.byteLength(char, 'utf8');
    if (bytes + size > max) {
      pieces.push(input.slice(from, at));
      from = at;
      bytes = 0;
    }
    bytes += size;
    at += char.length;
  }
  if (from < input.length) pieces.push(input.slice(from));
  return pieces;
}

const clamp = (input: string, max: number): string => utf8Pieces(input, max)[0] ?? '';

/** Where a chat ran: its project's main folder, and the worktree or folder itself. */
export interface ChatHome {
  readonly project: string;
  readonly checkout: string;
}

/**
 * The repository a folder is in, so that chats from a subfolder or worktree land in one project. A folder outside any
 * repository is its own project; the home folder and a drive are none.
 */
export function chatHomeOf(folder: string | null, home: string): ChatHome | null {
  if (!folder) return null;
  const none = new Set([folderKey(home), folderKey(dirname(home))]);
  const usable = (path: string): boolean => dirname(path) !== path && !none.has(folderKey(path));
  if (!usable(folder)) return null;
  // Looking into a network share could start a stopped WSL.
  if (folder.startsWith('\\\\')) return { project: folder, checkout: folder };
  for (let at = folder; usable(at); at = dirname(at)) {
    if (existsSync(join(at, '.git'))) return { project: mainCheckoutOf(at) ?? at, checkout: at };
  }
  return { project: folder, checkout: folder };
}

export interface FoundProject extends ImportProject {
  readonly items: readonly { readonly chat: FoundChat; readonly home: ChatHome | null }[];
}
export interface ChatScan {
  readonly projects: readonly FoundProject[];
  readonly failedSources: readonly ImportSource[];
}
export interface ChatImportResult {
  readonly projects: number;
  readonly chats: number;
  readonly turns: number;
  readonly skipped: number;
  readonly failed: number;
  readonly stopped: boolean;
}

const breathe = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const receiptOf = (db: Database, principalId: string, command: string): boolean =>
  db
    .query('SELECT 1 FROM command_receipt WHERE principal_id = ?1 AND cmd_id = ?2')
    .get(principalId, command) !== null;

/** Finds chats of other harnesses and groups them by project, the ones used last first. */
export async function scanChats(options: {
  readonly db: Database;
  readonly principalId: string;
  readonly home?: string;
  readonly now?: number;
  readonly sources?: readonly ChatSource[];
}): Promise<ChatScan> {
  const home = options.home ?? homedir();
  const recentFrom = (options.now ?? Date.now()) - IMPORT_RECENT_DAYS * 86_400_000;
  const failedSources: ImportSource[] = [];
  const homes = new Map<string, ChatHome | null>();
  const groups = new Map<
    string,
    { folder: string | null; items: { chat: FoundChat; home: ChatHome | null }[] }
  >();
  for (const source of options.sources ?? CHAT_SOURCES) {
    // Lets a running chat go on while hundreds of files are opened.
    await breathe();
    let chats: FoundChat[] = [];
    try {
      chats = source.find(home);
    } catch (error) {
      failedSources.push(source.id);
      console.warn(`[import] ${source.id} could not be read`, error);
    }
    for (const chat of chats) {
      const place = chat.folder ?? '';
      if (!homes.has(place)) homes.set(place, chatHomeOf(chat.folder, home));
      const at = homes.get(place) ?? null;
      const key = at ? folderKey(at.project) : '';
      const group = groups.get(key) ?? { folder: at?.project ?? null, items: [] };
      group.items.push({ chat, home: at });
      groups.set(key, group);
    }
  }
  const newest = (items: readonly { readonly chat: FoundChat }[]): number =>
    items.reduce((latest, { chat }) => Math.max(latest, chat.updatedAt), 0);
  const projects = [...groups.values()]
    .sort((a, b) => newest(b.items) - newest(a.items))
    .slice(0, IMPORT_PROJECT_MAX)
    .map(({ folder, items }): FoundProject => {
      const readable = items.filter(({ chat }) => chat.read);
      const fresh = readable.filter(
        ({ chat }) => !receiptOf(options.db, options.principalId, commandOf(chat)),
      );
      return {
        folder,
        exists: folder === null || folder.startsWith('\\\\') || existsSync(folder),
        // Who still has something to bring in; everyone when nobody has.
        sources: [...new Set((fresh.length > 0 ? fresh : items).map(({ chat }) => chat.source))],
        chats: fresh.length,
        recentChats: fresh.filter(({ chat }) => chat.updatedAt >= recentFrom).length,
        imported: readable.length - fresh.length,
        unreadable: items.length - readable.length,
        items: fresh,
      };
    });
  return { projects, failedSources };
}

/** The imported chats of each project. A chat in a worktree counts to its repository's project. */
export function importedChatHomes(db: Database, principalId: string): Record<string, string[]> {
  const projects = new Map(
    createProjectStore(db, () => Date.now())
      .listProjects()
      .map((project) => [folderKey(project.rootPath), project.projectId]),
  );
  const rows = db
    .query<{ thread_id: string; root_path: string }, [string]>(
      `SELECT e.thread_id, w.root_path
         FROM command_receipt r
         JOIN event_log e ON e.seq = r.first_seq AND e.kind = 'thread.created'
         JOIN thread_worktree w ON w.thread_id = e.thread_id
        WHERE r.principal_id = ?1 AND r.cmd_id LIKE 'imp-%'`,
    )
    .all(principalId);
  const byRoot = new Map<string, string | undefined>();
  const homes: Record<string, string[]> = {};
  for (const { thread_id: threadId, root_path: root } of rows) {
    if (!byRoot.has(root)) {
      const main = projects.has(folderKey(root)) ? root : (mainCheckoutOf(root) ?? root);
      byRoot.set(root, projects.get(folderKey(main)));
    }
    const projectId = byRoot.get(root);
    if (!projectId) continue;
    homes[projectId] ??= [];
    homes[projectId].push(threadId);
  }
  return homes;
}

/** The chats of a scan that were picked, oldest first. */
export function pickChats(
  scan: ChatScan,
  pick: { readonly folders: readonly (string | null)[]; readonly recentOnly: boolean },
  now = Date.now(),
): FoundProject['items'] {
  const wanted = new Set(pick.folders);
  const from = pick.recentOnly ? now - IMPORT_RECENT_DAYS * 86_400_000 : 0;
  return scan.projects
    .filter((project) => project.exists && wanted.has(project.folder))
    .flatMap((project) => project.items)
    .filter(({ chat }) => chat.updatedAt >= from)
    .sort((a, b) => a.chat.updatedAt - b.chat.updatedAt);
}

const holds = (outer: string, inner: string): boolean =>
  `\n${outer.trim()}\n`.includes(`\n${inner.trim()}\n`);

/**
 * What was asked in Usagii itself. A harness it ran keeps the same chat in its own files. Imported chats don't count:
 * the same words sent to several agents at once are separate chats.
 */
class OwnPrompts {
  private readonly bySlot = new Map<number, { readonly prompt: string; readonly seq: number }[]>();

  constructor(db: Database, principalId: string) {
    const rows = db
      .query<{ at: number; prompt: string | null; seq: number }, [string]>(
        `SELECT created_at AS at, json_extract(payload_json, '$.prompt') AS prompt, seq
           FROM event_log WHERE kind = 'turn.started' AND seq NOT IN (
             SELECT first_seq FROM command_receipt WHERE principal_id = ?1 AND cmd_id LIKE 'imp-%-s')`,
      )
      .all(principalId);
    for (const { at, prompt, seq } of rows) {
      if (!prompt?.trim()) continue;
      const slot = Math.floor(at / SAME_MOMENT_MS);
      this.bySlot.set(slot, [...(this.bySlot.get(slot) ?? []), { prompt, seq }]);
    }
  }

  /** The event that holds the same message. Context may be added around it, so holding its lines is enough. */
  find(turn: Pick<ImportedTurn, 'at' | 'prompt'>): number | undefined {
    if (turn.at === null) return undefined;
    const slot = Math.floor(turn.at / SAME_MOMENT_MS);
    return [slot - 1, slot, slot + 1]
      .flatMap((near) => this.bySlot.get(near) ?? [])
      .find(({ prompt }) => holds(turn.prompt, prompt))?.seq;
  }
}

/**
 * @primitive importChats
 * @invariants
 * - One chat is one transaction: it is here completely or not at all, also after a stop or a crash.
 * - A chat is imported once. A chat Usagii ran itself is already here and skipped.
 * - Turns keep the time they were written, so old chats don't move to the top of the sidebar.
 * - A chat belongs to its repository's project, and to the worktree it ran in while that folder is still there.
 * - The other harness's files are only read.
 * @consumers `registerImportFeature`, `importExternalProjects`, `packages/engine/test/chat-importer.test.ts`
 */
export async function importChats(options: {
  readonly db: Database;
  readonly principalId: string;
  readonly items: FoundProject['items'];
  readonly signal?: AbortSignal | undefined;
  /** After each chat; `added` is false when it was already here, empty or failed. */
  readonly onProgress?: (done: number, item: FoundProject['items'][number], added: boolean) => void;
}): Promise<ChatImportResult> {
  const { db, principalId, items } = options;
  // The stores stamp what they write with this clock.
  let clock = Date.now();
  const now = (): number => clock;
  const projectStore = createProjectStore(db, () => Date.now());
  const turnStore = createTurnStore(db, now);
  const acpStore = createAcpStore(db, now);
  const roots = new Map(
    projectStore.listProjects().map((project) => [folderKey(project.rootPath), project.rootPath]),
  );
  const own = new OwnPrompts(db, principalId);
  let projects = 0;
  let chats = 0;
  let turnCount = 0;
  let skipped = 0;
  let failed = 0;
  let done = 0;

  /** The stored spelling of the project's folder, adding the project when it is new. */
  const projectRoot = (root: string): { root: string; added: boolean } => {
    const existing = roots.get(folderKey(root));
    if (existing) return { root: existing, added: false };
    const place = placeOf(root);
    const record = {
      projectId: `proj-${sha256(folderKey(root)).slice(0, 16)}`,
      name: clamp(basename(root.replace(/[\\/]+$/, '')) || 'Project', 128),
      rootPath: root,
      ...place,
      defaultBranch: 'main',
    };
    projectRecordSchema.parse({ ...record, createdAt: 0, updatedAt: 0 });
    projectStore.upsertProject(record);
    return { root, added: true };
  };

  const write = async (
    chat: FoundChat,
    home: ChatHome | null,
    turns: readonly ImportedTurn[],
  ): Promise<string | null> => {
    const command = commandOf(chat);
    const title = clamp((chat.title ?? turns[0]?.prompt ?? '').replace(/\s+/g, ' ').trim(), 128);
    clock = turns[0]?.at ?? chat.updatedAt;
    let added: string | null = null;
    const { threadId } = await turnStore.createThread({
      principalId,
      title: title || 'Imported chat',
      commandId: command,
    });
    if (home) {
      const project = projectRoot(home.project);
      if (project.added) added = project.root;
      const inMain = folderKey(home.checkout) === folderKey(home.project);
      const rootPath = !inMain && existsSync(home.checkout) ? home.checkout : project.root;
      acpStore.setThreadWorktree({ threadId, rootPath, ...placeOf(rootPath) });
    }
    for (const [index, turn] of turns.entries()) {
      clock = Math.max(clock, turn.at ?? 0);
      // Lets a running chat go on during a long one.
      if (index % 20 === 19) await breathe();
      const id = `${command}-${index}`;
      const { turnId } = await turnStore.startTurn({
        principalId,
        threadId,
        commandId: `${id}-s`,
        prompt: clamp(turn.prompt, USER_TURN_PROMPT_MAX_BYTES),
        presetId: 'builder',
        route: 'acp',
        harnessId: chat.source,
      });
      let startByte = 0;
      for (const [piece, text] of utf8Pieces(turn.answer, ANSWER_PIECE_BYTES).entries()) {
        const commandId = `${id}-${piece}`;
        await turnStore.appendText({ principalId, threadId, turnId, commandId, startByte, text });
        startByte += Buffer.byteLength(text, 'utf8');
      }
      await turnStore.finishTurn({
        principalId,
        threadId,
        turnId,
        commandId: `${id}-e`,
        status: 'completed',
        needsReview: false,
        reason: 'completed',
        usage: null,
      });
    }
    return added;
  };

  for (const item of items) {
    if (options.signal?.aborted) break;
    const { chat, home } = item;
    const before = chats;
    try {
      const turns = receiptOf(db, principalId, commandOf(chat)) ? [] : (chat.read?.() ?? []);
      const same = turns[0] ? own.find(turns[0]) : undefined;
      if (!turns[0]) skipped += 1;
      else if (same !== undefined) {
        // Remembered as the chat it equals, so the next scan does not offer it again.
        const command = commandOf(chat);
        db.query(
          `INSERT INTO command_receipt (principal_id, cmd_id, request_digest, first_seq, last_seq)
           VALUES (?1, ?2, ?3, ?4, ?4)`,
        ).run(principalId, command, sha256(command), same);
        skipped += 1;
      } else {
        db.run('BEGIN IMMEDIATE');
        let added: string | null;
        try {
          added = await write(chat, home, turns);
          db.run('COMMIT');
        } catch (error) {
          db.run('ROLLBACK');
          throw error;
        }
        if (added) {
          roots.set(folderKey(added), added);
          projects += 1;
        }
        chats += 1;
        turnCount += turns.length;
      }
    } catch (error) {
      failed += 1;
      console.warn(`[import] a ${chat.source} chat could not be imported`, error);
    }
    done += 1;
    options.onProgress?.(done, item, chats > before);
    await breathe();
  }
  const stopped = done < items.length;
  return { projects, chats, turns: turnCount, skipped, failed, stopped };
}

function placeOf(rootPath: string): { envKind: 'windows' | 'wsl'; distro: string | null } {
  try {
    const place = classifyPath(rootPath);
    if (place.kind === 'wsl') return { envKind: 'wsl', distro: place.distro.slice(0, 64) };
  } catch {
    // A path it does not know is an ordinary folder.
  }
  return { envKind: 'windows', distro: null };
}
