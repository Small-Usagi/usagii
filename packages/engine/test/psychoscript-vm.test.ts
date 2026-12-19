import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolPermissionRule } from '@usagii/shared';
import { createEphemeralArtifactStore } from '../src/db/ephemeral-artifact-store';
import { m0036EphemeralToolArtifacts } from '../src/db/migrations/0036-ephemeral-tool-artifacts';
import { createScriptHostBindings } from '../src/script/host-bindings';
import { MacroRunner, prependMacroRunsToPrompt } from '../src/script/macro-runner';
import { createRunScriptTool } from '../src/script/run-script-tool';
import { createPsychoscriptVm } from '../src/script/vm';
import { InlineShellRunner } from '../src/shell/inline-shell-runner';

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

  function makeShellRunner(rules: readonly ToolPermissionRule[] = []): InlineShellRunner {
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
    execFileSync('git', ['add', 'hello.txt'], { cwd: worktree });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: worktree });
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
});
