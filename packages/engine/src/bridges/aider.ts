import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { terminateProcessTree } from '../acp/transport/process-tree';
import { ENGINE_VERSION } from '../hello';
import { LookupLine, lookUp, lookupToolCall } from '../lookup/lookup-line';
import { AiderOutput } from './aider-output';

/** One message, one run: Aider answers, changes the files and ends. */
const AIDER_ARGS = [
  // It asks nothing on its own terminal. Running a shell command still counts as a no.
  '--yes-always',
  '--no-suggest-shell-commands',
  // Usagii shows the changes; committing them is the user's.
  '--no-auto-commits',
  '--no-dirty-commits',
  '--no-gitignore',
  '--no-auto-lint',
  '--no-auto-test',
  '--no-pretty',
  '--stream',
  '--no-fancy-input',
  '--no-check-update',
  '--no-show-release-notes',
  '--no-show-model-warnings',
  '--no-analytics',
  '--no-detect-urls',
  '--disable-playwright',
  '--no-notifications',
  '--restore-chat-history',
];
const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const MAX_ERROR_CHARS = 2_000;
/** How often one message may look something up before its answer stands as it is. */
const MAX_LOOKUPS = 5;
const STILL_WORKING = 'Aider is still working on the last message';

type Json = Readonly<Record<string, unknown>>;
const record = (value: unknown): Json =>
  typeof value === 'object' && value !== null ? (value as Json) : {};
const string = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The parts of one ACP prompt as the text Aider reads. */
export function promptText(blocks: unknown): string {
  const parts = (Array.isArray(blocks) ? blocks : []).map((entry) => {
    const block = record(entry);
    if (block.type === 'text') return string(block.text);
    if (block.type === 'resource_link') return string(block.uri);
    const resource = record(block.resource);
    return [string(resource.uri), string(resource.text)].filter(Boolean).join('\n');
  });
  return parts.filter(Boolean).join('\n\n');
}

function git(cwd: string, args: readonly string[]): string | null {
  try {
    const run = Bun.spawnSync(['git', ...args], { cwd, stdin: 'ignore', windowsHide: true });
    return run.exitCode === 0 ? run.stdout.toString().trim() : null;
  } catch {
    return null;
  }
}

/**
 * What Aider needs to leave a repository as it found it. Outside of one it would create a repository, without a git
 * name it would save a made-up one in the repository, and its cache would show up as a new file.
 */
function prepareRepository(cwd: string): { args: string[]; env: Record<string, string> } {
  if (git(cwd, ['rev-parse', '--is-inside-work-tree']) !== 'true')
    return { args: ['--no-git'], env: {} };
  if (git(cwd, ['check-ignore', '-q', '.aider.tags.cache.v4/x']) === null) {
    const exclude = git(cwd, ['rev-parse', '--git-path', 'info/exclude']);
    if (exclude) {
      const path = resolve(cwd, exclude);
      const before = existsSync(path) ? readFileSync(path, 'utf8') : '';
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, `${before && !before.endsWith('\n') ? '\n' : ''}.aider*\n`);
    }
  }
  const missing = ['user.name', 'user.email'].filter((key) => !git(cwd, ['config', '--get', key]));
  if (missing.length === 0 || process.env.GIT_CONFIG_COUNT) return { args: [], env: {} };
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(missing.length) };
  for (const [index, key] of missing.entries()) {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = 'aider';
  }
  return { args: [], env };
}

interface Session {
  readonly cwd: string;
  readonly folder: string;
  child: ChildProcess | null;
  cancelled: boolean;
  /** Until its answer is there, also between two runs. */
  busy: boolean;
}

export interface AiderBridgeOptions {
  /** Aider's program, then the arguments every run gets. */
  readonly command: readonly string[];
  readonly input?: NodeJS.ReadableStream;
  readonly write?: (line: string) => void;
  /** Where the chats' histories are kept. */
  readonly folder?: string;
  readonly lookUp?: typeof lookUp;
}

/**
 * @primitive runAiderBridge
 * @invariants
 * - An ACP agent over stdin and stdout for Aider, which has no ACP: every prompt is one `aider --message-file` run in
 *   the session's folder. Aider changes files without asking, so its manifest has no approvals.
 * - The conversation carries over in Aider's own history file, one folder per session id, also after `session/load`.
 * - Aider commits nothing, runs no command, creates no repository and saves no git name. Its cache is excluded in the
 *   repository's own `info/exclude`, never in a `.gitignore`.
 * - An answer that is only a `usagii-lookup` line runs Aider once more, with what was looked up as its message.
 * - Cancelling, and the end of stdin, end Aider with everything it started.
 * @consumers engine `--aider-acp` (`acpProgram`)
 */
export async function runAiderBridge(options: AiderBridgeOptions): Promise<void> {
  const write = options.write ?? ((line: string) => process.stdout.write(line));
  const root = options.folder ?? join(tmpdir(), 'usagii-aider');
  const [program = 'aider', ...programArgs] = options.command;
  const sessions = new Map<string, Session>();
  const send = (message: Json) => write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const stop = async (session: Session) => {
    session.cancelled = true;
    if (session.child?.pid) await terminateProcessTree(session.child.pid);
  };
  const open = (id: string, params: Json) => {
    const folder = join(root, id);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const cwd = string(params.cwd) || process.cwd();
    sessions.set(id, { cwd, folder, child: null, cancelled: false, busy: false });
  };

  const prompt = async (sessionId: string, session: Session, params: Json): Promise<Json> => {
    if (session.busy) throw new Error(STILL_WORKING);
    session.cancelled = false;
    session.busy = true;
    try {
      let next = promptText(params.prompt);
      for (let left = MAX_LOOKUPS; ; left -= 1) {
        const words = await run(sessionId, session, next, left > 0);
        if (session.cancelled) return { stopReason: 'cancelled' };
        if (words === null) return { stopReason: 'end_turn' };
        send({ method: 'session/update', params: { sessionId, update: lookupToolCall(words) } });
        next = (await (options.lookUp ?? lookUp)(words.split(' '), process.env)).text;
        if (session.cancelled) return { stopReason: 'cancelled' };
      }
    } finally {
      session.busy = false;
    }
  };

  /** Runs Aider once. Returns the words it wants looked up, or `null` when this was its answer. */
  const run = async (
    sessionId: string,
    session: Session,
    text: string,
    mayLookUp: boolean,
  ): Promise<string | null> => {
    const update = (value: Json) =>
      send({ method: 'session/update', params: { sessionId, update: value } });
    const history = join(session.folder, 'chat.md');
    const before = existsSync(history) ? statSync(history).size : 0;
    const say = (part: string) =>
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: part } });
    const answer = new LookupLine(say);
    const output = new AiderOutput({
      // Its history quotes what Aider says itself, and gets that before the terminal does.
      isOwnNote: (line) =>
        existsSync(history) &&
        readFileSync(history).subarray(before).toString().split(/\s*\n/).includes(`> ${line}`),
      onText: (part) => (mayLookUp ? answer.write(part) : say(part)),
      onEdit: (path) =>
        update({
          sessionUpdate: 'tool_call',
          toolCallId: randomUUID(),
          title: `Edit ${path}`,
          kind: 'edit',
          status: 'completed',
          locations: [{ path: resolve(session.cwd, path) }],
        }),
    });
    const message = join(session.folder, 'message.txt');
    // After the empty line a message that starts with `/` or `!` is no command of Aider's.
    writeFileSync(message, `\n${text}\n`);
    const repository = prepareRepository(session.cwd);
    const child = spawn(
      program,
      [
        ...programArgs,
        ...AIDER_ARGS,
        ...repository.args,
        '--chat-history-file',
        history,
        '--input-history-file',
        join(session.folder, 'input.txt'),
        '--message-file',
        message,
      ],
      {
        cwd: session.cwd,
        env: {
          ...process.env,
          ...repository.env,
          // Without a terminal it would break its lines, long file names too, after 80 characters.
          COLUMNS: '10000',
          PYTHONUNBUFFERED: '1',
          PYTHONUTF8: '1',
          PYTHONIOENCODING: 'utf-8',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    session.child = child;
    let errors = '';
    child.stdout.setEncoding('utf8').on('data', (text: string) => output.write(text));
    child.stderr.setEncoding('utf8').on('data', (text: string) => {
      errors = `${errors}${text}`.slice(-MAX_ERROR_CHARS);
    });
    try {
      const code = await new Promise<number | null>((done, fail) => {
        child.once('error', fail);
        child.once('close', done);
      });
      output.end();
      const words = mayLookUp ? answer.end() : null;
      if (session.cancelled) return null;
      if (output.error) throw new Error(output.error);
      if (code !== 0) throw new Error(errors.trim() || `Aider ended with code ${code}`);
      return words;
    } finally {
      session.child = null;
    }
  };

  const answer = async (method: string, params: Json): Promise<Json> => {
    if (method === 'initialize')
      return {
        protocolVersion: 1,
        agentInfo: { name: 'usagii-aider', title: 'Aider', version: ENGINE_VERSION },
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: false, audio: false, embeddedContext: true },
        },
        authMethods: [],
      };
    if (method === 'session/new') {
      const sessionId = randomUUID();
      open(sessionId, params);
      return { sessionId };
    }
    const sessionId = string(params.sessionId);
    if (method === 'session/load') {
      // An error makes Usagii send the conversation itself.
      if (!SESSION_ID.test(sessionId) || !existsSync(join(root, sessionId, 'chat.md')))
        throw new Error('Unknown session');
      // Opening it again would lose track of the running program.
      if (sessions.get(sessionId)?.busy) throw new Error(STILL_WORKING);
      open(sessionId, params);
      return {};
    }
    const session = sessions.get(sessionId);
    if (method === 'session/prompt' && session) return prompt(sessionId, session, params);
    throw Object.assign(new Error(session ? `Unknown method ${method}` : 'Unknown session'), {
      code: session ? -32601 : -32602,
    });
  };

  const running = new Set<Promise<void>>();
  for await (const line of createInterface({ input: options.input ?? process.stdin })) {
    if (!line.trim()) continue;
    let message: Json;
    try {
      message = record(JSON.parse(line));
    } catch {
      send({ id: null, error: { code: -32700, message: 'Parse error' } });
      continue;
    }
    const params = record(message.params);
    const { id, method } = message;
    if (typeof method !== 'string') continue;
    if (method === 'session/cancel') {
      const session = sessions.get(string(params.sessionId));
      if (session) void stop(session);
      continue;
    }
    if (id === undefined) continue;
    const work = answer(method, params).then(
      (result) => send({ id, result }),
      (error: Error & { code?: unknown }) =>
        send({
          id,
          error: {
            code: typeof error.code === 'number' ? error.code : -32000,
            message: error.message,
          },
        }),
    );
    running.add(work);
    void work.finally(() => running.delete(work));
  }
  await Promise.all([...sessions.values()].map(stop));
  await Promise.all(running);
}
