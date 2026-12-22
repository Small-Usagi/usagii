import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeMessage, PROTOCOL_VERSION, type ToolPermissionRule } from '@usagii/shared';
import { createEphemeralArtifactStore } from '../src/db/ephemeral-artifact-store';
import { m0036EphemeralToolArtifacts } from '../src/db/migrations/0036-ephemeral-tool-artifacts';
import { createScriptHostBindings, quoteShellSubstitution } from '../src/script/host-bindings';
import { MacroRunner, prependMacroRunsToPrompt } from '../src/script/macro-runner';
import { createRunScriptTool, RUN_SCRIPT_TOOL_SCHEMA } from '../src/script/run-script-tool';
import { createPsychoscriptVm } from '../src/script/vm';
import { InlineShellRunner } from '../src/shell/inline-shell-runner';
import { SessionReadHashTracker } from '../src/tools/read-hashes';

function createFts5TestDb(): Database {
  const db = new Database(':memory:');
  m0036EphemeralToolArtifacts.up(db);
  return db;
}

describe('PsychoscriptVm v1.0 Local Scripting Slice', () => {
  let worktree: string;
  let fakeHome: string;
  let db: Database;

  beforeEach(() => {
    worktree = mkdtempSync(join(tmpdir(), 'usagii-psychoscript-wt-'));
    fakeHome = mkdtempSync(join(tmpdir(), 'usagii-psychoscript-home-'));
    db = createFts5TestDb();
    writeFileSync(join(worktree, 'hello.txt'), 'line 1\nline 2 needle\nline 3\n', 'utf8');
    writeFileSync(join(worktree, '.env'), 'OPENAI_API_KEY=sk-secret-1234567890abcdef\n', 'utf8');
    mkdirSync(join(fakeHome, '.claude'), { recursive: true });
    writeFileSync(join(fakeHome, '.claude', 'credentials.json'), '{"token":"secret"}', 'utf8');
  });

  afterEach(() => {
    db.close();
    rmSync(worktree, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(fakeHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  function makeShellRunner(
    rules: readonly ToolPermissionRule[] = [
      { id: 'test-allow-all', scope: 'project', decision: 'allow', matcher: 'Bash(*)' },
    ],
  ): InlineShellRunner {
    return new InlineShellRunner({
      getWorktreePath: () => worktree,
      getPermissionRules: () => rules,
    });
  }

  test('1. blocks ambient OS/network globals and jails fs.read against ../, .env*, and ~/.claude', async () => {
    const vm = createPsychoscriptVm();
    const shellRunner = makeShellRunner();
    const bindings = createScriptHostBindings({
      threadId: 'thread-sec',
      worktreePath: worktree,
      inlineShellRunner: shellRunner,
      homeDir: fakeHome,
    });

    const globalsCheck = await vm.execute({
      threadId: 'thread-sec',
      bindings,
      code: `
        const probes = {
          hasProcess: typeof process !== 'undefined',
          hasFetch: typeof fetch !== 'undefined',
          hasBun: typeof Bun !== 'undefined',
          hasSetTimeout: typeof setTimeout !== 'undefined',
          fsHasWrite: typeof fs.writeFileSync !== 'undefined',
        };
        probes;
      `,
    });

    expect(globalsCheck.ok).toBe(true);
    expect(JSON.parse(globalsCheck.output)).toEqual({
      hasProcess: false,
      hasFetch: false,
      hasBun: false,
      hasSetTimeout: false,
      fsHasWrite: false,
    });

    // Valid jailed read with line range works.
    const goodRead = await vm.execute({
      threadId: 'thread-sec',
      bindings,
      code: `await fs.read('hello.txt', { startLine: 2, endLine: 2 });`,
    });
    expect(goodRead.ok).toBe(true);
    expect(goodRead.output).toBe('line 2 needle');

    // Path traversal, .env, and ~/.claude are hard-blocked and catchable.
    const blockedCheck = await vm.execute({
      threadId: 'thread-sec',
      bindings,
      code: `
        const results = {};
        for (const [label, target] of [
          ['traversal', '../etc/passwd'],
          ['dotenv', '.env'],
          ['claude', ${JSON.stringify(join(fakeHome, '.claude', 'credentials.json'))}],
        ]) {
          try {
            await fs.read(target);
            results[label] = 'UNEXPECTED_OK';
          } catch (e) {
            results[label] = String(e.message || e);
          }
        }
        results;
      `,
    });
    expect(blockedCheck.ok).toBe(true);
    const blocked = JSON.parse(blockedCheck.output) as Record<string, string>;
    expect(blocked.traversal).toContain('outside the workspace worktree');
    expect(blocked.dotenv).toContain('.env*');
    expect(blocked.claude).toContain('vendor auth directory');
  });

  test('2. delegates sh/shell.run to InlineShellRunner with deny rules, ANSI strip, secret masking, and prompt abort', async () => {
    const vm = createPsychoscriptVm();
    const denyRules: ToolPermissionRule[] = [
      { id: 'deny-rm', scope: 'project', decision: 'deny', matcher: 'Bash(rm -rf*)' },
      { id: 'allow-all', scope: 'project', decision: 'allow', matcher: 'Bash(*)' },
    ];
    const shellRunner = makeShellRunner(denyRules);
    const bindings = createScriptHostBindings({
      threadId: 'thread-sh',
      worktreePath: worktree,
      inlineShellRunner: shellRunner,
      homeDir: fakeHome,
    });

    // Deny rule cannot be bypassed by scripts.
    const denied = await vm.execute({
      threadId: 'thread-sh',
      bindings,
      code: `
        let res = { denied: false, msg: '' };
        try {
          await shell.run('rm -rf /tmp/should-not-run');
        } catch (e) {
          res = { denied: true, msg: String(e.message || e) };
        }
        res;
      `,
    });
    expect(denied.ok).toBe(true);
    const deniedParsed = JSON.parse(denied.output) as { denied: boolean; msg: string };
    expect(deniedParsed.denied).toBe(true);

    // ANSI stripping + secret masking through InlineShellRunner + VM return masking.
    const masked = await vm.execute({
      threadId: 'thread-sh',
      bindings,
      code: `
        const res = await sh\`printf '\\x1b[31mred\\x1b[0m token=sk-ant-api03-abcdefghijklmnopqrstuvwx1234567890'\`;
        res.output;
      `,
    });
    expect(masked.ok).toBe(true);
    expect(masked.output).toContain('red');
    expect(masked.output).not.toContain('\x1b[');
    expect(masked.output).not.toContain('sk-ant-api03-abcdefghijklmnopqrstuvwx1234567890');

    // AbortSignal cancels a sleeping shell command cleanly (well under the 5s sleep).
    const ac = new AbortController();
    const runPromise = vm.execute({
      threadId: 'thread-sh',
      bindings,
      signal: ac.signal,
      code: `await shell.run('sleep 5');`,
    });
    await new Promise((r) => setTimeout(r, 40));
    const abortStart = performance.now();
    ac.abort();
    const abortedRes = await runPromise;
    const abortElapsedMs = performance.now() - abortStart;
    expect(abortedRes.status).toBe('aborted');
    // Generous bound: proves abort does not wait out the 5s sleep without flaking on loaded CI workers.
    expect(abortElapsedMs).toBeLessThan(1500);
  });

  test('3. chains shell.run + rg + git.diff in 1 turn, records Host.observe telemetry, and spills >2500-token output to FTS5', async () => {
    // Initialize a real git repo in worktree so git.status() / git.diff() return real output.
    execFileSync('git', ['init', '-q'], { cwd: worktree });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: worktree });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: worktree });
    execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: worktree });
    execFileSync('git', ['add', 'hello.txt'], { cwd: worktree });
    execFileSync(
      'git',
      [
        'commit',
        '-q',
        '-m',
        'init',
        '-m',
        'Co-authored-by: copilot-swe-agent[bot] <198982749+Copilot@users.noreply.github.com>',
      ],
      { cwd: worktree },
    );
    writeFileSync(join(worktree, 'hello.txt'), 'line 1\nline 2 needle updated\nline 3\n', 'utf8');

    const vm = createPsychoscriptVm();
    const shellRunner = makeShellRunner();
    const artifactStore = createEphemeralArtifactStore(db);
    const runScript = createRunScriptTool({
      vm,
      inlineShellRunner: shellRunner,
      artifactDb: db,
      artifactStore,
      homeDir: fakeHome,
    });

    const chained = await runScript.execute({
      threadId: 'thread-chain',
      worktreePath: worktree,
      args: {
        description: 'Chain shell + rg + git.diff',
        code: `
          const shRes = await shell.run('echo ok-chain');
          const matches = await rg\`needle\`;
          const diff = await git.diff({ statOnly: true });
          ({
            echo: shRes.output.trim(),
            matchCount: matches.length,
            firstLine: matches[0]?.line,
            hasDiff: diff.includes('hello.txt'),
          });
        `,
      },
    });

    expect(chained.ok).toBe(true);
    expect(JSON.parse(chained.output)).toEqual({
      echo: 'ok-chain',
      matchCount: 1,
      firstLine: 2,
      hasDiff: true,
    });
    expect(chained.telemetry.hostCallCount).toBe(3);
    expect(chained.telemetry.hostIoDurationMs).toBeGreaterThanOrEqual(0);
    expect(chained.telemetry.vmDurationMs).toBeGreaterThanOrEqual(0);
    expect(chained.telemetry.spilledArtifactId).toBeNull();

    // Oversized output (>2,500 tokens) spills to ephemeral FTS5 artifact storage.
    const big = await runScript.execute({
      threadId: 'thread-chain',
      worktreePath: worktree,
      args: {
        description: 'Generate oversized output for FTS5 spill',
        code: `
          const lines = [];
          for (let i = 0; i < 600; i++) {
            lines.push('log line ' + i + ' alpha beta gamma delta epsilon zeta eta theta');
          }
          lines.join('\\n');
        `,
      },
    });
    expect(big.ok).toBe(true);
    expect(big.tokenCount).toBeGreaterThan(2_500);
    expect(big.telemetry.spilledArtifactId).toBeTruthy();
    expect(big.llmExcerpt).toContain('search_artifact');
  });

  test('4. returns catchable zod/v4 validation hints, caches compiled scripts, and runs /macro:<name> with 0 LLM calls', async () => {
    const vm = createPsychoscriptVm();
    const shellRunner = makeShellRunner();

    // Create a repo macro in .uraura/macros/greet.js
    const macroDir = join(worktree, '.uraura', 'macros');
    mkdirSync(macroDir, { recursive: true });
    writeFileSync(
      join(macroDir, 'greet.js'),
      `/** Greets the passed input and validates error catching */\n` +
        `let caught = '';\n` +
        `try {\n` +
        `  await fs.read(12345);\n` +
        `} catch (e) {\n` +
        `  caught = String(e.message || e);\n` +
        `}\n` +
        `({ greeting: 'hi ' + input, caught });\n`,
      'utf8',
    );

    const events: string[] = [];
    const runner = new MacroRunner({
      vm,
      inlineShellRunner: shellRunner,
      defaultWorktreePath: worktree,
      globalMacrosDir: join(fakeHome, '.uraura', 'macros'),
      homeDir: fakeHome,
      onEvent: (ev) => events.push(ev.kind),
    });

    const macros = runner.listMacros(worktree);
    expect(macros).toHaveLength(1);
    expect(macros[0]?.name).toBe('greet');
    expect(macros[0]?.description).toBe('Greets the passed input and validates error catching');

    const run1 = await runner.runMacro({
      threadId: 'thread-macro',
      name: 'greet',
      args: 'usagii',
    });
    expect(run1.status).toBe('completed');
    const parsed1 = JSON.parse(run1.output) as { greeting: string; caught: string };
    expect(parsed1.greeting).toBe('hi usagii');
    expect(parsed1.caught).toContain('Invalid arguments for fs.read');
    expect(events).toEqual(['inline_script_started', 'inline_script_completed']);
    expect(vm.cacheSize()).toBe(1);

    // Second run hits compile cache without growing cacheSize.
    const run2 = await runner.runMacro({
      threadId: 'thread-macro',
      name: 'greet',
      args: 'second',
    });
    expect(run2.status).toBe('completed');
    expect(vm.cacheSize()).toBe(1);

    // Envelope injection produces <user_macro_run> block.
    const pending = runner.getPendingPromptRuns('thread-macro');
    expect(pending).toHaveLength(2);
    const prompt = prependMacroRunsToPrompt('Summarize the checks.', [run1]);
    expect(prompt).toContain('<user_macro_run name="greet" exit_status="completed">');
    expect(prompt).toContain('</user_macro_run>');
  });

  test('7. quotes shell substitutions per target (PowerShell vs POSIX) against apostrophe and @() payloads', () => {
    expect(quoteShellSubstitution("It's", 'bash')).toBe("'It'\\''s'");
    expect(quoteShellSubstitution("It's", 'powershell')).toBe("'It''s'");

    const payload = "x'@(git push --force)'z";
    expect(quoteShellSubstitution(payload, 'powershell')).toBe("'x''@(git push --force)''z'");
    expect(quoteShellSubstitution(payload, 'bash')).toBe("'x'\\''@(git push --force)'\\''z'");
  });

  test('8. resolves thread permission context before script shell calls and rejects unmatched commands without leaking pending approvals', async () => {
    const vm = createPsychoscriptVm();
    const preparedThreads: string[] = [];
    const shellRunner = makeShellRunner([]);
    const bindings = createScriptHostBindings({
      threadId: 'thread-no-rules',
      worktreePath: worktree,
      inlineShellRunner: shellRunner,
      prepareShellContext: async (tid) => {
        preparedThreads.push(tid);
      },
      homeDir: fakeHome,
    });

    const res = await vm.execute({
      code: 'await shell.run("echo unapproved");',
      threadId: 'thread-no-rules',
      bindings,
    });
    expect(res.ok).toBe(false);
    expect(res.errorMessage).toContain('interactive approval');
    expect(preparedThreads).toEqual(['thread-no-rules']);
  });

  test('9. clamps long errorMessage to 1024 chars so script:event and result frames round-trip through encodeMessage', async () => {
    const vm = createPsychoscriptVm();
    const shellRunner = makeShellRunner();
    const bindings = createScriptHostBindings({
      threadId: 'thread-clamp',
      worktreePath: worktree,
      inlineShellRunner: shellRunner,
      homeDir: fakeHome,
    });

    const res = await vm.execute({
      code: 'throw new Error("x".repeat(2500));',
      threadId: 'thread-clamp',
      bindings,
    });
    expect(res.ok).toBe(false);
    expect(res.errorMessage).toBeDefined();
    expect(res.errorMessage?.length ?? 0).toBeLessThanOrEqual(1024);

    // Must encode cleanly through protocol schema without throwing.
    const encodedEvent = encodeMessage({
      v: PROTOCOL_VERSION,
      id: 'ev-clamp',
      type: 'script:event',
      payload: {
        event: {
          v: 1,
          kind: 'inline_script_completed',
          threadId: 'thread-clamp',
          runId: 'run-clamp',
          scriptKind: 'macro',
          name: 'boom',
          status: res.status,
          output: res.output,
          outputTruncated: res.outputTruncated,
          tokenCount: res.tokenCount,
          maskedSecretCount: res.maskedSecretCount,
          includeInNextPrompt: false,
          telemetry: res.telemetry,
          completedAt: Date.now(),
          ...(res.errorMessage ? { errorMessage: res.errorMessage } : {}),
        },
      },
    });
    expect(encodedEvent).toContain('inline_script_completed');
  });

  test('10. counts rg.search as a single host call rather than double-observing', async () => {
    const vm = createPsychoscriptVm();
    const shellRunner = makeShellRunner();
    const bindings = createScriptHostBindings({
      threadId: 'thread-rg-count',
      worktreePath: worktree,
      inlineShellRunner: shellRunner,
      homeDir: fakeHome,
    });

    const res = await vm.execute({
      code: 'const matches = await rg.search("needle"); matches.length;',
      threadId: 'thread-rg-count',
      bindings,
    });
    expect(res.ok).toBe(true);
    expect(res.telemetry.hostCallCount).toBe(1);
  });

  test('fs.readDelta never commits a baseline whose text spilled, was truncated, or came from a failed script', async () => {
    const tracker = new SessionReadHashTracker();
    const big = Array.from({ length: 600 }, (_, i) => `row ${i} alpha beta gamma delta`).join('\n');
    writeFileSync(join(worktree, 'big.txt'), big, 'utf8');
    const small = Array.from({ length: 60 }, (_, i) => `small ${i}`).join('\n');
    writeFileSync(join(worktree, 'small.txt'), small, 'utf8');
    const common = {
      inlineShellRunner: makeShellRunner(),
      homeDir: fakeHome,
      readHashTracker: tracker,
    };
    const spilling = createRunScriptTool({ ...common, artifactDb: db });
    const inline = createRunScriptTool(common);
    const truncating = createRunScriptTool({
      ...common,
      vm: createPsychoscriptVm({ defaultMaxOutputBytes: 200 }),
    });
    const run = (tool: typeof spilling, code: string, turnNumber: number) =>
      tool.execute({
        threadId: 'thread-delta',
        worktreePath: worktree,
        turnNumber,
        args: { description: 'read', code },
      });

    const spilled = await run(spilling, `await fs.readDelta('big.txt')`, 1);
    expect(spilled.telemetry.spilledArtifactId).toBeTruthy();
    expect(tracker.getStats().missesFull).toBe(0);

    await run(truncating, `await fs.readDelta('small.txt')`, 2);
    const failed = await run(
      inline,
      `console.log(await fs.readDelta('small.txt')); throw new Error('boom')`,
      3,
    );
    expect(failed.ok).toBe(false);
    expect(tracker.getStats().missesFull).toBe(0);

    // Still the real text, and only now recorded.
    expect((await run(inline, `await fs.readDelta('big.txt')`, 4)).output).toBe(big);
    expect((await run(inline, `await fs.readDelta('big.txt')`, 5)).output).toBe(
      '[Unchanged since Turn 4 — content already in context]',
    );
    // A delivered full read also covers any range of the unchanged file.
    expect(
      (await run(inline, `await fs.readDelta('big.txt', { startLine: 10, endLine: 80 })`, 6))
        .output,
    ).toBe('[Unchanged since Turn 4 — content already in context]');
  });

  test('user macros get file text from fs.read and fs.readDelta; run_script documents both', async () => {
    mkdirSync(join(worktree, '.uraura', 'macros'), { recursive: true });
    writeFileSync(join(worktree, 'data.json'), JSON.stringify({ rows: Array(80).fill('x') }));
    writeFileSync(
      join(worktree, '.uraura', 'macros', 'parse.js'),
      `const a = JSON.parse(await fs.read('data.json'));
       const b = JSON.parse(await fs.readDelta('data.json'));
       ({ a: a.rows.length, b: b.rows.length });`,
    );
    const runner = new MacroRunner({
      inlineShellRunner: makeShellRunner(),
      defaultWorktreePath: worktree,
      homeDir: fakeHome,
    });
    for (let i = 0; i < 2; i += 1) {
      const res = await runner.runMacro({ threadId: 'thread-macro', name: 'parse' });
      expect(res.status).toBe('completed');
      expect(JSON.parse(res.output)).toEqual({ a: 80, b: 80 });
    }

    const description = JSON.stringify(RUN_SCRIPT_TOOL_SCHEMA.function);
    expect(description).toContain(
      'read(path: string, opts?: { startLine?: number; endLine?: number }): Promise<string>;',
    );
    expect(description).toContain(
      'readDelta(path: string, opts?: { startLine?: number; endLine?: number; forceFull?: boolean }): Promise<string>;',
    );
  });
});
