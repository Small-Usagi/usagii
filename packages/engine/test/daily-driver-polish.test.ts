import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import {
  ClipboardErrorCandidateSchema,
  type Message,
  messageSchema,
  SessionRecapSchema,
} from '@usagii/shared';
import { HarnessRegistry } from '../src/acp/registry';
import type { AdapterContract, AdapterEvent } from '../src/adapters/contract';
import { DiskBlobStore } from '../src/blobs/disk-store';
import {
  ClipboardErrorDetector,
  classifyClipboardError,
  findFilesWithRipgrep,
} from '../src/context/clipboard-error-detector';
import {
  buildSessionRecap,
  parseBranchStatus,
  RECAP_IDLE_MS,
  WorktreeStatusReader,
} from '../src/context/session-recap';
import { TokenCounter } from '../src/context/tokenizer';
import type { ThreadProgressFacts } from '../src/db/thread-ops-store';
import { SqliteWorkerClient } from '../src/db/worker-client';
import type { GitExecFn } from '../src/git/service';
import { DurableChatService, type DurableInboundMessage } from '../src/turns/durable-chat';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'usagii-polish-'));
  dirs.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const JS_STACK = `TypeError: Cannot read properties of undefined (reading 'id')
    at validateToken (src/auth.ts:4:10)
    at Object.<anonymous> (/x/node_modules/express/index.js:1:1)
    at node:internal/main/run_main_module:23:47`;
const PYTHON = `Traceback (most recent call last):
  File "app/main.py", line 3, in <module>
    run()
  File "app/jobs.py", line 9, in run
    raise KeyError("x")
KeyError: 'x'`;

describe('classifyClipboardError', () => {
  test.each([
    ['node stack', JS_STACK, 'js_stack', 'TypeError', 'src/auth.ts', 4],
    [
      'bun stack',
      'error: boom happened here\n      at run (/repo/src/run.ts:7:3)',
      'js_stack',
      'Error',
      '/repo/src/run.ts',
      7,
    ],
    [
      'rust panic',
      "thread 'main' panicked at src/lib.rs:12:5:\nindex out of bounds",
      'rust',
      'panic',
      'src/lib.rs',
      12,
    ],
    [
      'rustc error',
      'error[E0308]: mismatched types\n  --> src/main.rs:4:18\n   |',
      'rust',
      'E0308',
      'src/main.rs',
      4,
    ],
    ['python traceback', PYTHON, 'python_traceback', 'KeyError', 'app/jobs.py', 9],
    [
      'tsc',
      "src/a.ts(10,5): error TS2322: Type 'x' is not assignable",
      'ts_diagnostic',
      'TS2322',
      'src/a.ts',
      10,
    ],
    [
      'biome',
      'src/b.ts:3:7 lint/style/useConst  FIXABLE  ━━━━━',
      'ts_diagnostic',
      'lint/style/useConst',
      'src/b.ts',
      3,
    ],
    [
      'git diff',
      'diff --git a/src/c.ts b/src/c.ts\n--- a/src/c.ts\n+++ b/src/c.ts\n@@ -1,2 +8,3 @@\n+x',
      'git_diff',
      'git diff',
      'src/c.ts',
      8,
    ],
  ])('%s', (_name, text, kind, errorName, path, line) => {
    const found = classifyClipboardError(text.replaceAll('\n', '\r\n'));
    expect(found).toMatchObject({ kind, errorName } as never);
    expect(found?.frames[0]).toEqual({ path: path as string, line: line as number });
  });

  test('ignores dependency frames, prose and ordinary code', () => {
    expect(classifyClipboardError(JS_STACK)?.frames).toHaveLength(1);
    for (const text of [
      'We looked at the error in the meeting (at 10:30:00) and moved on.',
      'const error = new TypeError("x");\nthrow error;',
      'TypeError: this alone has no stack to anchor on',
    ]) {
      expect(classifyClipboardError(text)).toBeNull();
    }
  });

  test('hostile input stays linear', () => {
    const started = performance.now();
    classifyClipboardError(`${'at '.repeat(20_000)}\n${`    at ${'a('.repeat(400)}\n`.repeat(70)}`);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe('ClipboardErrorDetector', () => {
  const source = `import x from 'x';\n\nexport function validateToken(t: Token) {\n  const key = "sk-ant-api03-${'a1B2'.repeat(24)}";\n  return t.id;\n}\n\nexport function other() {}\n`;
  const make = (found: readonly string[] = []) =>
    new ClipboardErrorDetector({ tokenCounter: new TokenCounter(), findFiles: async () => found });

  test('attaches the enclosing symbol, masks secrets and counts tokens', async () => {
    const rootPath = tree({ 'src/auth.ts': source });
    const candidate = await make().inspect({ text: JS_STACK, rootPath });
    expect(ClipboardErrorCandidateSchema.parse(candidate)).toMatchObject({
      errorName: 'TypeError',
      location: 'auth.ts:4',
      files: [{ path: 'src/auth.ts', line: 4 }],
    });
    expect(candidate?.content).toContain('src/auth.ts:3-6 (validateToken)');
    expect(candidate?.content).not.toContain('function other');
    expect(candidate?.content).not.toContain('sk-ant-api03');
    expect(candidate?.maskedSecretCount).toBeGreaterThan(0);
    expect(candidate?.tokenCount).toBe(new TokenCounter().countTokens(candidate?.content ?? ''));
  });

  test('falls back to line ± 15 outside any symbol', async () => {
    const lines = Array.from({ length: 80 }, (_, i) => `// line ${i + 1}`).join('\n');
    const rootPath = tree({ 'src/auth.ts': lines });
    const text = JS_STACK.replace('auth.ts:4', 'auth.ts:40');
    const candidate = await make().inspect({ text, rootPath });
    expect(candidate?.content).toContain('src/auth.ts:25-55 ---');
  });

  test('finds a moved file by name, but never guesses between equals', async () => {
    const rootPath = tree({ 'pkg/src/auth.ts': source, 'lib/src/auth.ts': source });
    const one = await make(['pkg/src/auth.ts']).inspect({ text: JS_STACK, rootPath });
    expect(one?.files).toEqual([{ path: 'pkg/src/auth.ts', line: 4 }]);
    const two = await make(['pkg/src/auth.ts', 'lib/src/auth.ts']).inspect({
      text: JS_STACK,
      rootPath,
    });
    expect(two?.files).toEqual([]);
  });

  test.skipIf(!Bun.which('rg'))(
    'the name search skips ignored folders',
    async () => {
      const root = tree({
        '.git/HEAD': 'ref: refs/heads/main',
        '.gitignore': 'dist/',
        'src/auth.ts': source,
        'src/other.ts': source,
        'dist/auth.ts': source,
      });
      // Far above the app's own limit: on a busy machine, starting ripgrep alone can take longer than that.
      const found = await findFilesWithRipgrep(root, ['auth.ts'], 15_000);
      expect(found.map((path) => path.replaceAll('\\', '/'))).toEqual(['src/auth.ts']);
    },
    20_000,
  );

  test('never reads outside the worktree', async () => {
    const outside = tree({ 'secret.ts': 'export const top = "outside";' });
    const rootPath = tree({ 'src/ok.ts': '' });
    try {
      symlinkSync(join(outside, 'secret.ts'), join(rootPath, 'src/link.ts'));
    } catch {
      // Windows without developer mode cannot create symlinks; the path cases still run.
    }
    const text = `Error: x happened\n    at a (../${basename(outside)}/secret.ts:1:1)\n    at b (${outside}/secret.ts:1:1)\n    at c (src/link.ts:1:1)`;
    const candidate = await make().inspect({ text, rootPath });
    expect(candidate?.files).toEqual([]);
    expect(candidate?.content).not.toContain('"outside"');
  });

  test('dedupes dismissed text and refuses short or oversized text', async () => {
    const detector = make();
    const first = await detector.inspect({ text: JS_STACK, rootPath: null });
    expect(first?.files).toEqual([]);
    detector.dismiss(first?.hash ?? '');
    expect(await detector.inspect({ text: `${JS_STACK}\n`, rootPath: null })).toBeNull();
    expect(await detector.inspect({ text: 'at a (b.ts:1:1)', rootPath: null })).toBeNull();
    const huge = `${PYTHON}\n${'x'.repeat(64 * 1024)}`;
    expect(await detector.inspect({ text: huge, rootPath: null })).toBeNull();
  });
});

describe('session recap', () => {
  const now = 1_800_000_000_000;
  const facts = (patch: Partial<ThreadProgressFacts> = {}): ThreadProgressFacts => ({
    turnCount: 1,
    lastTurn: {
      turnId: 't1',
      status: 'completed',
      needsReview: false,
      at: now - 60_000,
      prompt: 'Fix the\nlogin bug',
    },
    nextStep: 'Write\ntests',
    dismissedRecap: null,
    ...patch,
  });
  const dirty = { branch: 'feat/x', changedPaths: ['a.ts', 'b.ts'], hash: 'h1' };
  const build = (f: ThreadProgressFacts, status: typeof dirty | null = dirty) =>
    buildSessionRecap({ profileId: 'p', threadId: 'th', facts: f, status, now });
  const idleTurn = {
    ...facts().lastTurn,
    at: now - RECAP_IDLE_MS,
  } as ThreadProgressFacts['lastTurn'];

  test('builds three bullets from local facts', () => {
    expect(SessionRecapSchema.parse(build(facts()))).toMatchObject({
      reason: 'dirty_worktree',
      lastActivity: 'Fix the login bug',
      workingTree: { branch: 'feat/x', changedFiles: 2, available: true },
      nextStep: 'Write tests',
    });
    expect(build(facts({ lastTurn: idleTurn }), null)).toMatchObject({
      reason: 'idle',
      workingTree: { available: false },
    });
  });

  test('stays silent without a trigger, a turn, while one runs, or with nothing to pick up', () => {
    expect(build(facts(), null)).toBeNull();
    // Idle for days, but no open step and a clean tree: there is nothing to be left off.
    expect(build(facts({ nextStep: null, lastTurn: idleTurn }), null)).toBeNull();
    expect(
      build(facts({ nextStep: null, lastTurn: idleTurn }), { ...dirty, changedPaths: [] }),
    ).toBeNull();
    expect(build(facts({ nextStep: '   ', lastTurn: idleTurn }), null)).toBeNull();
    // A next step alone is enough when the user has been away.
    expect(build(facts({ lastTurn: idleTurn }), null)).toMatchObject({ reason: 'idle' });
    expect(build(facts(), { ...dirty, changedPaths: [] })).toBeNull();
    expect(build(facts({ lastTurn: null }))).toBeNull();
    const open = { ...facts().lastTurn, status: 'open' } as ThreadProgressFacts['lastTurn'];
    expect(build(facts({ lastTurn: open }))).toBeNull();
  });

  test('a dismissal holds until the turn or working tree changes', () => {
    const dismissedRecap = build(facts())?.fingerprint ?? '';
    expect(build(facts({ dismissedRecap }))).toBeNull();
    expect(build(facts({ dismissedRecap }), { ...dirty, hash: 'h2' })).not.toBeNull();
  });

  test('parses porcelain status, renames and detached heads', () => {
    expect(
      parseBranchStatus('## main...origin/main [ahead 1]\0 M a b.ts\0R  new.ts\0old.ts\0?? c.ts\0'),
    ).toEqual({ branch: 'main', changedPaths: ['a b.ts', 'new.ts', 'c.ts'] });
    expect(parseBranchStatus('## HEAD (no branch)\0').branch).toBeNull();
    expect(parseBranchStatus('## No commits yet on dev\0').branch).toBe('dev');
  });

  test('status reads are shared, cached briefly, bounded, and never throw', async () => {
    let calls = 0;
    let clock = 0;
    const timeouts: Array<number | undefined> = [];
    const exec: GitExecFn = async (_argv, options) => {
      calls += 1;
      timeouts.push(options?.timeoutMs);
      if (calls === 3) throw new Error('timeout');
      return { exitCode: 0, stdout: '## main\0 M a.ts\0', stderr: '' };
    };
    const reader = new WorktreeStatusReader(exec, () => clock);
    const root = tree({ '.git/index': 'x' });
    const [a, b] = await Promise.all([reader.read(root), reader.read(root)]);
    expect(a).toBe(b);
    await reader.read(root);
    expect(calls).toBe(1);
    clock = 6_000;
    await reader.read(root);
    expect(calls).toBe(2);
    clock = 12_000;
    expect(await reader.read(root)).toBeNull();
    expect(timeouts).toEqual([300, 300, 300]);
  });
});

// The profile database only opens on Windows drive paths, so this part needs a Windows host.
describe('DurableChatService daily-driver frames', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const close of closers.splice(0)) await close();
  });

  async function setup(
    events: readonly AdapterEvent[],
    setSessionTitle?: (title: string) => Promise<boolean>,
  ) {
    const dir = tree({ '.git/index': 'x' });
    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.sqlite'));
    const registry = new HarnessRegistry();
    registry.setCertification(
      'gemini-cli',
      {
        state: 'available',
        blocker: null,
        verifiedVersion: '9.0.0',
        capabilityTestDate: '2026-11-24',
      },
      'C:\\Tools\\gemini.cmd',
    );
    const adapter: AdapterContract = {
      probe: async () => ({
        routeKind: 'officialBinary',
        observableTurnEnd: true,
        toolIntents: true,
        enforceableReadOnly: false,
        modelSelection: true,
        systemPrefixControl: false,
        images: false,
        usage: false,
        nativeApprovals: true,
      }),
      async *start() {
        for (const ev of events) {
          await Bun.sleep(5);
          yield ev;
        }
      },
      requestStop: async () => ({ stopped: true, reason: 'requested' }),
      settle: async () => ({
        outcome: 'completed',
        observedEffects: [],
        usage: { inputTokens: 0, outputTokens: 0, provenance: 'unavailable' },
      }),
      ...(setSessionTitle ? { setSessionTitle } : {}),
    };
    const chat = new DurableChatService({
      worker,
      blobStore: new DiskBlobStore(join(dir, 'blobs')),
      principalId: 'p',
      profileId: 'p',
      flushIntervalMs: 20,
      registry,
      approvalMode: 'allow',
      defaultWorktreeRoot: dir,
      handoffGitExec: async () => ({ exitCode: 0, stdout: '## main\0 M a.ts\0', stderr: '' }),
      acpAdapterFactory: () => adapter,
    });
    closers.push(async () => {
      await chat.disposeMockPreviewServer();
      await worker.close();
    });
    const titles: string[] = [];
    chat.subscribeGenUi((frame) => {
      if (frame.type !== 'thread_title_updated') return;
      messageSchema.parse(frame);
      titles.push(`${frame.payload.titleSource}:${frame.payload.title}`);
    });
    async function call<T extends Message['type']>(
      type: string,
      payload: unknown,
      reply: T,
    ): Promise<Extract<Message, { type: T }>['payload']> {
      const res = await chat.handleCommand({
        v: 1,
        id: randomUUID(),
        type,
        payload,
      } as unknown as DurableInboundMessage);
      if (res.type !== reply) throw new Error(`expected ${reply}, got ${JSON.stringify(res)}`);
      messageSchema.parse(res);
      return res.payload as never;
    }
    const created = await call('thread.create', { title: 'raw first words' }, 'thread.accepted');
    const threadId = created.threadId as string;
    const turn = async (prompt: string): Promise<void> => {
      await call(
        'thread.send',
        { threadId, prompt, presetId: 'builder', route: 'acp', harnessId: 'gemini-cli' },
        'thread.accepted',
      );
      const { activeTurns } = chat as unknown as { activeTurns: Map<string, unknown> };
      for (let i = 0; activeTurns.size > 0 && i < 500; i += 1) await Bun.sleep(10);
      await Bun.sleep(30);
    };
    const title = async () =>
      (await call('thread.list', { cursor: null, limit: 10 }, 'thread.list.result')).items[0]
        ?.title;
    return { call, threadId, turn, titles, title };
  }

  const text = (value: string): AdapterEvent => ({ kind: 'text', text: value, tokenIndex: 0 });
  const done: AdapterEvent = { kind: 'done', reason: 'completed' };

  test('drafts, then refines a low-confidence title from the first turn', async () => {
    const t = await setup([text('## Login redirect audit\n\nLooks fine.'), done]);
    await t.turn('hmm the thing');
    // The better title is written after the turn ends, which takes longer on a busy machine.
    for (let i = 0; t.titles.length < 2 && i < 300; i += 1) await Bun.sleep(10);
    expect(t.titles.at(-1)).toBe('auto_refined:Login redirect audit');
    await t.turn('Fix the parser in `lexer.ts`');
    expect(t.titles.filter((x) => x.includes('lexer'))).toEqual([]);
  });

  test('a high-confidence draft is kept and an agent title upgrades it', async () => {
    const native: AdapterEvent = { kind: 'session_info', sessionId: 's', title: 'Agent title' };
    const t = await setup([text('## Something else here'), native, done]);
    await t.turn('Fix the parser in `lexer.ts`');
    expect(t.titles).toEqual(['auto_draft:Fix the parser in lexer.ts', 'acp_native:Agent title']);
  });

  test('a rename is locked and reaches the agent on its next turn', async () => {
    const sent: string[] = [];
    const native: AdapterEvent = { kind: 'session_info', sessionId: 's', title: 'Agent title' };
    const t = await setup([text('hi'), native, done], async (value) => {
      sent.push(value);
      return true;
    });
    const res = await t.call(
      'thread.title.set',
      { threadId: t.threadId, title: 'Mine' },
      'thread.title.result',
    );
    expect(res.titleSource).toBe('user');
    expect(sent).toEqual([]);
    await t.turn('Fix the parser');
    expect(sent).toEqual(['Mine']);
    expect(t.titles).toEqual([]);
    expect(await t.title()).toBe('Mine');
  });

  test('an agent title on a later turn does not rename the session', async () => {
    const events: AdapterEvent[] = [text('hi'), done];
    const t = await setup(events);
    await t.turn('Fix the parser in `lexer.ts`');
    events.unshift({ kind: 'session_info', sessionId: 's2', title: 'Only the last part' });
    await t.turn('and now the docs');
    expect(await t.title()).toBe('Fix the parser in lexer.ts');
  });

  test('an agent that refuses a rename is asked once, not on every event', async () => {
    let asked = 0;
    const t = await setup([text('a'), text('b'), text('c'), done], async () => {
      asked += 1;
      return false;
    });
    await t.call(
      'thread.title.set',
      { threadId: t.threadId, title: 'Mine' },
      'thread.title.result',
    );
    await t.turn('Fix the parser');
    expect(asked).toBe(1);
  });

  test('turning the setting off stops every automatic title', async () => {
    const native: AdapterEvent = { kind: 'session_info', sessionId: 's', title: 'Agent title' };
    const t = await setup([native, done]);
    await t.call(
      'titles.settings.set',
      { autoGenerateThreadTitles: false },
      'titles.settings.result',
    );
    await t.turn('Fix the parser');
    expect(await t.title()).toBe('raw first words');
  });

  test('recap shows the first open step of the reply until dismissed', async () => {
    const steps = Array.from({ length: 11 }, (_, i) => `- [${i === 0 ? 'x' : ' '}] Step ${i + 1}`);
    const t = await setup([text(steps.join('\n')), done]);
    const { threadId } = t;
    const recap = async () => (await t.call('recap.get', { threadId }, 'recap.result')).recap;
    expect(await recap()).toBeNull();
    await t.turn('Fix the parser');
    const shown = await recap();
    expect(shown).toMatchObject({ reason: 'dirty_worktree', nextStep: 'Step 2' });
    await t.call('recap.dismiss', { threadId, fingerprint: shown?.fingerprint }, 'recap.result');
    expect(await recap()).toBeNull();
  });

  test('the plan decides the next step, and an older turn never does', async () => {
    const plan = (ordinal: number, statuses: readonly string[]): AdapterEvent =>
      ({
        kind: 'plan',
        sessionId: 's',
        ordinal,
        entries: statuses.map((status, i) => ({
          content: `Plan ${i + 1}`,
          status,
          priority: 'medium',
        })),
      }) as AdapterEvent;
    const events = [
      plan(1, ['pending', 'pending', 'pending']),
      plan(2, ['completed', 'pending', 'in_progress']),
      text('- [ ] From the reply'),
      done,
    ];
    const t = await setup(events);
    const next = async () =>
      (await t.call('recap.get', { threadId: t.threadId }, 'recap.result')).recap?.nextStep;
    await t.turn('one');
    expect(await next()).toBe('Plan 3');
    events.splice(0, 2, plan(1, ['completed', 'completed']));
    await t.turn('two');
    expect(await next()).toBeNull();
    events.splice(0, 2, text('All good'));
    await t.turn('three');
    expect(await next()).toBeNull();
  });
});
