import { Database } from 'bun:sqlite';
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
} from 'node:fs';
import { basename, isAbsolute, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ImportSource } from '@usagii/shared';

/** One message of the user and everything the agent said until the next one. */
export interface ImportedTurn {
  readonly prompt: string;
  readonly answer: string;
  /** Milliseconds since 1970; `null` when the harness did not write it down. */
  readonly at: number | null;
}

/** A chat of another harness. Its text is only read when it is imported. */
export interface FoundChat {
  readonly source: ImportSource;
  /** The harness's own id of the chat, stable between scans. */
  readonly id: string;
  readonly folder: string | null;
  readonly title?: string | undefined;
  readonly updatedAt: number;
  /** `null` when the harness kept no readable text. */
  readonly read: (() => ImportedTurn[]) | null;
}

export interface ChatSource {
  readonly id: ImportSource;
  /** Chats below the user's home folder; none when the harness was never used. Throws when they can't be read. */
  find(home: string): FoundChat[];
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The words in a message; pictures, tool calls and thoughts are left out. */
function wordsOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) =>
      typeof part === 'string'
        ? part
        : isObject(part) && ['text', 'input_text', 'output_text'].includes(text(part.type))
          ? text(part.text)
          : '',
    )
    .filter(Boolean)
    .join('\n');
}

function timeOf(value: unknown): number | null {
  const ms = typeof value === 'number' ? value : Date.parse(text(value));
  return Number.isSafeInteger(ms) && ms > 0 ? ms : null;
}

/** Blocks a harness puts around or in place of what the user typed. */
const INJECTED =
  /^\s*<(system-reminder|environment_context|user_instructions|local-command-caveat|local-command-stdout|command-message|task-notification|ide_opened_file|ide_selection|ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)\b[^>]*>[\s\S]*?<\/\1>/;
const NOT_TYPED =
  /^\s*(?:\[Request interrupted|Caveat: The messages below|# AGENTS\.md instructions|This session is being continued from)/;

/** What the user typed, or an empty string when the harness wrote the message itself. */
export function typedText(raw: string): string {
  let rest = raw;
  for (let match = INJECTED.exec(rest); match; match = INJECTED.exec(rest)) {
    rest = rest.slice(match[0].length);
  }
  const command = /^\s*<command-name>\s*(\S+?)\s*<\/command-name>/.exec(rest)?.[1];
  if (command) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(rest)?.[1]?.trim();
    return args ? `${command} ${args}` : command;
  }
  return NOT_TYPED.test(rest) ? '' : rest.trim();
}

/** Collects messages in order. An agent writes several texts between tool calls; all of them are kept. */
class TurnList {
  private readonly turns: { prompt: string; answer: string[]; at: number | null }[] = [];

  user(raw: string, at: unknown): void {
    const prompt = typedText(raw);
    if (prompt) this.turns.push({ prompt, answer: [], at: timeOf(at) });
  }

  agent(raw: string): void {
    if (raw.trim()) this.turns.at(-1)?.answer.push(raw.trim());
  }

  done(): ImportedTurn[] {
    return this.turns.map(({ prompt, answer, at }) => ({
      prompt,
      answer: answer.join('\n\n'),
      at,
    }));
  }
}

const changedAt = (path: string): number => Math.floor(statSync(path).mtimeMs);

function filesBelow(dir: string, end: string, depth = 5): string[] {
  if (depth < 0 || !existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return filesBelow(path, end, depth - 1);
    return entry.isFile() && entry.name.endsWith(end) ? [path] : [];
  });
}

/** Parses JSON lines one at a time. A line cut off while it was being written is skipped. */
function* jsonLines(raw: string): Generator<Json> {
  let from = 0;
  while (from < raw.length) {
    const next = raw.indexOf('\n', from);
    const end = next === -1 ? raw.length : next;
    const line = raw.slice(from, end).trim();
    from = end + 1;
    if (!line) continue;
    try {
      const value: unknown = JSON.parse(line);
      if (isObject(value)) yield value;
    } catch {
      // Not a whole line.
    }
  }
}

const HEAD_STEP = 64 * 1024;
const HEAD_MAX = 8 * 1024 * 1024;

/** Reads a file from the start only until `enough`, because histories can be hundreds of megabytes. */
function headOf(path: string, enough: (head: string) => boolean): string {
  const file = openSync(path, 'r');
  try {
    const decoder = new TextDecoder();
    const step = Buffer.alloc(HEAD_STEP);
    let head = '';
    for (let at = 0; at < HEAD_MAX; at += HEAD_STEP) {
      const size = readSync(file, step, 0, HEAD_STEP, at);
      head += decoder.decode(step.subarray(0, size), { stream: true });
      if (size < HEAD_STEP || enough(head)) break;
    }
    return head;
  } finally {
    closeSync(file);
  }
}

/** The first string stored under `key`, without parsing the lines around it. */
function firstString(raw: string, key: string): string | undefined {
  const match = new RegExp(`"${key}"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*")`).exec(raw)?.[1];
  if (!match) return undefined;
  try {
    return text(JSON.parse(match)) || undefined;
  } catch {
    return undefined;
  }
}

/** A folder path that is safe to store. */
function folderOf(value: unknown): string | null {
  const path = text(value).trim();
  if (!path || path.length > 1024 || /[\0\r\n]/.test(path)) return null;
  return isAbsolute(path) || /^[a-z]:[\\/]/i.test(path) ? path : null;
}

function withDatabase<T>(path: string, use: (db: Database) => T): T {
  const db = new Database(path, { readonly: true, strict: true });
  try {
    return use(db);
  } finally {
    db.close();
  }
}
const hasTable = (db: Database, name: string): boolean =>
  db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1").get(name) !== null;

/** Below the projects folder, also what Claude Code keeps about subagents of a chat. */
const isSubagentFile = (path: string): boolean =>
  path.includes(`${sep}subagents${sep}`) || basename(path).startsWith('agent-');

const claudeCode: ChatSource = {
  id: 'claude-code',
  find: (home) =>
    filesBelow(join(home, '.claude', 'projects'), '.jsonl')
      .filter((path) => !isSubagentFile(path))
      .flatMap((path): FoundChat[] => {
        const head = headOf(path, (raw) => raw.includes('"cwd"'));
        const folder = folderOf(firstString(head, 'cwd'));
        // Another app ran Claude Code here and keeps the chat itself, Usagii included.
        if (/^(?:opencode|sdk\b)/.test(firstString(head, 'entrypoint') ?? '')) return [];
        if (!folder) return [];
        return [
          {
            source: 'claude-code',
            id: basename(path, '.jsonl'),
            folder,
            updatedAt: changedAt(path),
            read: () => {
              const turns = new TurnList();
              for (const line of jsonLines(readFileSync(path, 'utf8'))) {
                if (line.isSidechain === true || line.isMeta === true) continue;
                if (line.isCompactSummary === true) continue;
                const message = isObject(line.message) ? line.message : line;
                const role = text(message.role) || text(line.type);
                if (role === 'user') turns.user(wordsOf(message.content), line.timestamp);
                else if (role === 'assistant') turns.agent(wordsOf(message.content));
              }
              return turns.done();
            },
          },
        ];
      }),
};

const codex: ChatSource = {
  id: 'codex',
  find: (home) =>
    filesBelow(join(home, '.codex', 'sessions'), '.jsonl').flatMap((path): FoundChat[] => {
      const head = headOf(path, (raw) => raw.includes('"cwd"') && raw.includes('\n'));
      const folder = folderOf(firstString(head, 'cwd'));
      if (!folder || /"source"\s*:\s*\{\s*"subagent"/.test(head)) return [];
      return [
        {
          source: 'codex',
          id: basename(path, '.jsonl'),
          folder,
          updatedAt: changedAt(path),
          read: () => {
            const turns = new TurnList();
            for (const line of jsonLines(readFileSync(path, 'utf8'))) {
              const item = isObject(line.payload) ? line.payload : line;
              if (item.role === 'user') turns.user(wordsOf(item.content), line.timestamp);
              else if (item.role === 'assistant') turns.agent(wordsOf(item.content));
            }
            return turns.done();
          },
        },
      ];
    }),
};

interface OpenCodeSession {
  readonly id: string;
  readonly directory: string;
  readonly title: string | null;
  readonly time_updated: number;
}
interface OpenCodeText {
  readonly role: string | null;
  readonly text: string | null;
  readonly at: number;
}

/** OpenCode 1 keeps every text as a part of a message. */
function openCodeTurns(path: string, id: string): ImportedTurn[] {
  const turns = new TurnList();
  let prompt = { message: '', texts: [] as string[], at: 0 };
  const flush = (): void => {
    turns.user(prompt.texts.join('\n'), prompt.at);
    prompt = { message: '', texts: [], at: 0 };
  };
  const rows = withDatabase(path, (db) =>
    db
      .query<OpenCodeText & { readonly message: string }, [string]>(
        `SELECT m.id AS message, json_extract(m.data, '$.role') AS role,
                json_extract(p.data, '$.text') AS text, m.time_created AS at
           FROM message m JOIN part p ON p.message_id = m.id
          WHERE m.session_id = ?1 AND json_extract(p.data, '$.type') = 'text'
            AND json_extract(p.data, '$.synthetic') IS NOT 1
            AND json_extract(p.data, '$.ignored') IS NOT 1
          ORDER BY m.time_created, m.id, p.id`,
      )
      .all(id),
  );
  for (const row of rows) {
    if (prompt.message && prompt.message !== row.message) flush();
    if (row.role === 'user') {
      prompt = { message: row.message, texts: [...prompt.texts, row.text ?? ''], at: row.at };
    } else turns.agent(row.text ?? '');
  }
  if (prompt.message) flush();
  return turns.done();
}

/** OpenCode 2 keeps the agent's texts in the message itself or, later on, in a table of parts. */
function openCode2Turns(path: string, id: string): ImportedTurn[] {
  const turns = new TurnList();
  withDatabase(path, (db) => {
    const parts = hasTable(db, 'session_part')
      ? db.query<{ readonly text: string | null }, [string, string]>(
          `SELECT json_extract(data, '$.text') AS text FROM session_part
            WHERE session_id = ?1 AND message_id = ?2 AND type = 'text' ORDER BY ordinal`,
        )
      : undefined;
    const rows = db
      .query<
        { id: string; type: string; text: string | null; content: string | null; at: number },
        [string]
      >(
        `SELECT id, type, json_extract(data, '$.text') AS text,
                json_extract(data, '$.content') AS content, time_created AS at
           FROM session_message
          WHERE session_id = ?1 AND type IN ('user', 'assistant') ORDER BY seq`,
      )
      .all(id);
    for (const row of rows) {
      if (row.type === 'user') turns.user(row.text ?? '', row.at);
      else {
        const inline = wordsOf(row.content ? JSON.parse(row.content) : []);
        turns.agent(inline || (parts?.all(id, row.id) ?? []).map((part) => part.text).join('\n\n'));
      }
    }
  });
  return turns.done();
}

const openCode: ChatSource = {
  id: 'opencode',
  find(home) {
    const path = join(home, '.local', 'share', 'opencode', 'opencode.db');
    if (!existsSync(path)) return [];
    return withDatabase(path, (db) => {
      // Sessions that were opened and never used have no message.
      const list = (
        table: string,
        messages: string,
        read: (path: string, id: string) => ImportedTurn[],
      ) =>
        hasTable(db, table)
          ? db
              .query<OpenCodeSession, []>(
                `SELECT id, directory, title, time_updated FROM ${table} s WHERE parent_id IS NULL
                    AND EXISTS (SELECT 1 FROM ${messages} m WHERE m.session_id = s.id)`,
              )
              .all()
              .map(
                (row): FoundChat => ({
                  source: 'opencode',
                  id: row.id,
                  folder: folderOf(row.directory),
                  title: row.title ?? undefined,
                  updatedAt: row.time_updated,
                  read: () => read(path, row.id),
                }),
              )
          : [];
      const current = list('session_v2', 'session_message', openCode2Turns);
      const known = new Set(current.map((chat) => chat.id));
      return [
        ...current,
        ...list('session', 'message', openCodeTurns).filter(({ id }) => !known.has(id)),
      ];
    });
  },
};

const antigravity: ChatSource = {
  id: 'antigravity',
  find: (home) =>
    ['antigravity', 'antigravity-cli'].flatMap((app) => {
      const root = join(home, '.gemini', app);
      const index = join(root, 'conversation_summaries.db');
      if (!existsSync(index)) return [];
      const rows = withDatabase(index, (db) =>
        db
          .query<Record<'id' | 'title' | 'folders' | 'changed', string | null>, []>(
            `SELECT conversation_id AS id, title, workspace_uris AS folders, last_modified_time AS changed
               FROM conversation_summaries WHERE coalesce(parent_conversation_id, '') = ''`,
          )
          .all(),
      );
      return rows.flatMap((row): FoundChat[] => {
        if (!row.id || basename(row.id) !== row.id) return [];
        const logs = join(root, 'brain', row.id, '.system_generated', 'logs');
        const path = ['transcript_full.jsonl', 'transcript.jsonl']
          .map((name) => join(logs, name))
          .find((file) => existsSync(file));
        const uri = /file:\/\/\/[^"\\\s]+/.exec(row.folders ?? '')?.[0];
        return [
          {
            source: 'antigravity',
            id: row.id,
            folder: uri ? folderOf(pathOfUri(uri)) : null,
            title: row.title ?? undefined,
            // `2026-10-10 08:15:30.123456+00:00`; engines only agree on three decimals.
            updatedAt:
              timeOf((row.changed ?? '').replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1')) ?? 0,
            read: path ? () => antigravityTurns(path) : null,
          },
        ];
      });
    }),
};

function pathOfUri(uri: string): string {
  try {
    return fileURLToPath(uri);
  } catch {
    return '';
  }
}

function antigravityTurns(path: string): ImportedTurn[] {
  const turns = new TurnList();
  for (const line of jsonLines(readFileSync(path, 'utf8'))) {
    const content = text(line.content);
    if (line.type === 'USER_INPUT') {
      const typed = /<USER_REQUEST>([\s\S]*)<\/USER_REQUEST>/.exec(content)?.[1] ?? content;
      turns.user(typed, line.created_at);
    } else if (line.type === 'PLANNER_RESPONSE') turns.agent(content);
  }
  return turns.done();
}

const copilot: ChatSource = {
  id: 'copilot-cli',
  find(home) {
    const path = join(home, '.copilot', 'session-store.db');
    if (!existsSync(path)) return [];
    return withDatabase(path, (db) =>
      db
        .query<Record<'id' | 'cwd' | 'summary' | 'updated_at', string | null>, []>(
          `SELECT id, cwd, summary, updated_at FROM sessions s
            WHERE EXISTS (SELECT 1 FROM turns t WHERE t.session_id = s.id)`,
        )
        .all(),
    ).map((row) => ({
      source: 'copilot-cli',
      id: row.id ?? '',
      folder: folderOf(row.cwd),
      title: row.summary ?? undefined,
      updatedAt: timeOf(row.updated_at) ?? 0,
      read: () => {
        const turns = new TurnList();
        const rows = withDatabase(path, (db) =>
          db
            .query<
              Record<'user_message' | 'assistant_response' | 'timestamp', string | null>,
              [string]
            >(
              `SELECT user_message, assistant_response, timestamp FROM turns
                WHERE session_id = ?1 ORDER BY turn_index`,
            )
            .all(row.id ?? ''),
        );
        for (const turn of rows) {
          turns.user(turn.user_message ?? '', turn.timestamp);
          turns.agent(turn.assistant_response ?? '');
        }
        return turns.done();
      },
    }));
  },
};

const readZstd = (path: string): string =>
  new TextDecoder().decode(Bun.zstdDecompressSync(readFileSync(path)));

const deepSeek: ChatSource = {
  id: 'deepseek-harness',
  find: (home) =>
    filesBelow(join(home, '.dsh', 'sessions'), 'session.jsonl.zstd').flatMap((path) => {
      const [head] = jsonLines(readZstd(path));
      // A deeper session belongs to a subagent.
      if (head?.type !== 'session' || Number(head.delegationDepth ?? 0) > 0) return [];
      return [
        {
          source: 'deepseek-harness',
          id: text(head.id),
          folder: folderOf(head.cwd),
          updatedAt: changedAt(path),
          read: () => {
            const turns = new TurnList();
            for (const line of jsonLines(readZstd(path))) {
              const data = isObject(line.data) ? line.data : {};
              if (line.type === 'user/message') {
                const from = isObject(data.source) ? data.source.kind : undefined;
                if (from === 'user') turns.user(wordsOf(data.content), line.time);
              } else if (line.type === 'assistant/message' && isObject(data.message)) {
                turns.agent(wordsOf(data.message.content));
              }
            }
            return turns.done();
          },
        },
      ];
    }),
};

const codeBuddy: ChatSource = {
  id: 'codebuddy-code',
  find: (home) =>
    filesBelow(join(home, '.codebuddy', 'projects'), '.jsonl')
      .filter((path) => !isSubagentFile(path))
      .flatMap((path) => {
        const folder = folderOf(
          firstString(
            headOf(path, (raw) => raw.includes('"cwd"')),
            'cwd',
          ),
        );
        if (!folder) return [];
        return [
          {
            source: 'codebuddy-code',
            id: basename(path, '.jsonl'),
            folder,
            updatedAt: changedAt(path),
            read: () => {
              const turns = new TurnList();
              for (const line of jsonLines(readFileSync(path, 'utf8'))) {
                if (line.type !== 'message') continue;
                if (line.role === 'user') turns.user(wordsOf(line.content), line.timestamp);
                else if (line.role === 'assistant') turns.agent(wordsOf(line.content));
              }
              return turns.done();
            },
          },
        ];
      }),
};

const pi: ChatSource = {
  id: 'pi',
  find: (home) =>
    filesBelow(join(home, '.pi', 'agent', 'sessions'), '.jsonl').flatMap((path) => {
      const [head] = jsonLines(headOf(path, (raw) => raw.includes('\n')));
      if (head?.type !== 'session') return [];
      return [
        {
          source: 'pi',
          id: text(head.id) || basename(path, '.jsonl'),
          folder: folderOf(head.cwd),
          updatedAt: changedAt(path),
          read: () => {
            const turns = new TurnList();
            for (const line of jsonLines(readFileSync(path, 'utf8'))) {
              if (line.type !== 'message' || !isObject(line.message)) continue;
              const { role, content } = line.message;
              if (role === 'user') turns.user(wordsOf(content), line.timestamp);
              else if (role === 'assistant') turns.agent(wordsOf(content));
            }
            return turns.done();
          },
        },
      ];
    }),
};

/**
 * @primitive CHAT_SOURCES
 * @invariants
 * - One reader per harness; a new harness is one more entry here and one more name in `IMPORT_SOURCES`.
 * - Readers only open chat files and databases, read-only. Files with sign-ins are never touched.
 * - `find` reads as little as it can (the start of a file, one table); the text is read by `FoundChat.read`.
 * - Chats of subagents and Claude Code chats that another app ran are left out.
 * @consumers `ChatImporter`, `packages/engine/test/chat-sources.test.ts`
 */
export const CHAT_SOURCES: readonly ChatSource[] = [
  claudeCode,
  codex,
  openCode,
  antigravity,
  copilot,
  deepSeek,
  codeBuddy,
  pi,
];
