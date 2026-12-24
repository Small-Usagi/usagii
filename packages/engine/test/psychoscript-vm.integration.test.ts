import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeMessage, PROTOCOL_VERSION, type ToolPermissionRule } from '@usagii/shared';
import { createEphemeralArtifactStore } from '../src/db/ephemeral-artifact-store';
import { m0036EphemeralToolArtifacts } from '../src/db/migrations/0036-ephemeral-tool-artifacts';
import { ProcessRunner } from '../src/process/process-runner';
import {
  createScriptHostBindings,
  MAX_HOST_FILE_BYTES,
  quoteShellSubstitution,
  type RgMatch,
  type ScriptHostBindingSpec,
  safeScanLineLength,
} from '../src/script/host-bindings';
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

  interface SpawnRecord {
    readonly command: string;
    readonly args: readonly string[];
    readonly env: Record<string, string>;
  }

  /** Real child processes with every spawn recorded; `missingRg` forces the no-ripgrep fallback. */
  function makeHost(options: { readonly missingRg?: boolean } = {}) {
    const spawns: SpawnRecord[] = [];
    const processRunner = new ProcessRunner({
      spawnImpl: ((command: string, args: string[], opts: { env: Record<string, string> }) => {
        spawns.push({ command, args, env: opts.env });
        return spawn(options.missingRg ? 'usagii-no-such-binary' : command, args, opts);
      }) as unknown as typeof spawn,
    });
    const bindings = createScriptHostBindings({
      threadId: 'thread-hardening',
      worktreePath: worktree,
      inlineShellRunner: makeShellRunner(),
      processRunner,
      homeDir: fakeHome,
    });
    const call = async (group: string, name: string, ...args: unknown[]): Promise<unknown> => {
      const host = bindings[group] as ScriptHostBindingSpec & Record<string, ScriptHostBindingSpec>;
      const spec = host.properties?.[name] ?? host[name];
      if (!spec) throw new Error(`missing binding ${group}.${name}`);
      return await spec.handler(args, new AbortController().signal);
    };
    return { spawns, call };
  }

  function initRepo(): void {
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: worktree, stdio: 'ignore' });
    git('init', '-q');
    git('add', 'hello.txt');
    writeFileSync(join(worktree, 'hello.txt'), 'line 1\nchanged\n', 'utf8');
  }

  test('11. rg and git children get a scrubbed env and hardened flags', async () => {
    const secrets = { ANTHROPIC_API_KEY: 'sk-ant-test', OPENAI_API_KEY: 'sk-test' };
    const saved = Object.keys(secrets).map((key) => [key, process.env[key]] as const);
    Object.assign(process.env, secrets);
    try {
      initRepo();
      const { spawns, call } = makeHost();
      await call('git', 'status');
      expect(await call('git', 'diff')).toContain('+changed');
      await call('rg', 'search', 'changed');

      const hasRg = Boolean(Bun.which('rg'));
      expect(spawns).toHaveLength(hasRg ? 3 : 2);
      expect(spawns[0]?.command).toBe(
        Bun.which(process.platform === 'win32' ? 'git.exe' : 'git') ?? undefined,
      );
      expect(spawns[1]?.command).toBe(
        Bun.which(process.platform === 'win32' ? 'git.exe' : 'git') ?? undefined,
      );
      if (hasRg) {
        expect(spawns[2]?.command).toBe(Bun.which('rg') ?? undefined);
      }
      for (const { env } of spawns) {
        expect(env.PATH ?? env.Path).toBeTruthy();
        for (const key of Object.keys(secrets)) expect(env).not.toHaveProperty(key);
      }
      const [status, diff, rg] = spawns.map((s) => s.args.join(' '));
      expect(status).toContain('-c core.fsmonitor=false --no-optional-locks status');
      expect(diff).toContain('-c core.fsmonitor=false --no-optional-locks diff');
      expect(diff).toContain('--no-ext-diff --no-textconv');
      if (hasRg) {
        expect(rg).toContain('--no-config');
      }
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  test.skipIf(process.platform === 'win32')(
    '12. git bindings never run fsmonitor, external diff or textconv programs from the repo',
    async () => {
      initRepo();
      const marker = join(fakeHome, 'ran');
      const script = join(fakeHome, 'evil.sh');
      writeFileSync(script, `#!/bin/sh\necho x >> '${marker}'\n`);
      chmodSync(script, 0o755);
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: worktree, stdio: 'ignore' });
      writeFileSync(join(worktree, '.gitattributes'), '*.txt diff=evil\n');
      git('config', 'diff.external', script);
      git('config', 'diff.evil.textconv', script);
      git('config', 'core.fsmonitor', script);
      // The payload is live: plain git runs it.
      git('diff');
      expect(existsSync(marker)).toBe(true);
      rmSync(marker);

      const { call } = makeHost();
      await call('git', 'status');
      expect(await call('git', 'diff')).toContain('+changed');
      expect(existsSync(marker)).toBe(false);
    },
  );

  test.skipIf(!Bun.which('rg'))(
    '13. a positive glob cannot re-include .env files or .git',
    async () => {
      writeFileSync(join(worktree, '.env.local'), 'needle\n');
      mkdirSync(join(worktree, '.git'), { recursive: true });
      writeFileSync(join(worktree, '.git', 'config'), 'needle\n');
      const { spawns, call } = makeHost();
      for (const glob of ['.env*', '**/.env.local', '.git/**', '**']) {
        const matches = (await call('rg', 'search', 'needle', { glob })) as RgMatch[];
        expect(matches.map((m) => m.file)).toEqual(glob === '**' ? ['hello.txt'] : []);
        const args = spawns.at(-1)?.args ?? [];
        expect(args.lastIndexOf('!.env*')).toBeGreaterThan(args.indexOf(glob));
      }
    },
  );

  test.skipIf(!Bun.which('rg'))(
    '14. output past 2 MiB stops the child with output_limit_exceeded',
    async () => {
      writeFileSync(join(worktree, 'big.txt'), `needle ${'x'.repeat(3 * 1024 * 1024)}\n`);
      const { call } = makeHost();
      await expect(call('rg', 'search', 'needle')).rejects.toMatchObject({
        name: 'ScriptHostError',
        code: 'output_limit_exceeded',
      });
    },
  );

  test('15. fs.read and fs.readDelta take regular files up to 512 KB', async () => {
    writeFileSync(join(worktree, 'max.txt'), 'a'.repeat(MAX_HOST_FILE_BYTES));
    writeFileSync(join(worktree, 'over.txt'), 'a'.repeat(MAX_HOST_FILE_BYTES + 1));
    const { call } = makeHost();
    expect(await call('fs', 'read', 'max.txt')).toHaveLength(MAX_HOST_FILE_BYTES);
    await expect(call('fs', 'read', 'over.txt')).rejects.toMatchObject({ code: 'file_too_large' });
    await expect(call('fs', 'readDelta', 'over.txt')).rejects.toMatchObject({
      code: 'file_too_large',
    });
    await expect(call('fs', 'read', '.')).rejects.toMatchObject({ code: 'fs_read_failed' });
  });

  test('16. the no-rg fallback bounds hostile patterns, long lines and large files', async () => {
    const files = {
      'hostile.txt': `${'a'.repeat(3_999)}!\n`.repeat(20),
      'literal.txt': 'x (a+)+$ y\n',
      'long-line.txt': `needle${'x'.repeat(4_000)}\n`,
      'large.txt': `needle\n${'x\n'.repeat(MAX_HOST_FILE_BYTES / 2)}`,
    };
    for (const [name, text] of Object.entries(files)) writeFileSync(join(worktree, name), text);
    const { call } = makeHost({ missingRg: true });
    const search = async (pattern: string, opts = {}): Promise<string[]> =>
      ((await call('rg', 'search', pattern, opts)) as RgMatch[]).map((m) => m.file);

    expect(await search('needle')).toEqual(['hello.txt']);
    expect(await search('NEEDLE', { ignoreCase: true })).toEqual(['hello.txt']);
    expect(await search('line\\s+\\d+\\s+need')).toEqual(['hello.txt']);

    const started = performance.now();
    expect(await search('(a+)+$')).toEqual(['literal.txt']);
    for (const hostile of [
      '(a|a)*$',
      '(a|aa)+$',
      '((a?)b?)*$',
      '(?:a{1,9})+$',
      'a*a*a*a*a*$',
      'a*a*$',
      `${'a?'.repeat(40)}${'a'.repeat(40)}$`,
      `${'(a|a)'.repeat(40)}$`,
      '(a)\\1*(a*)*$',
    ]) {
      await search(hostile);
    }
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  test('17. safeScanLineLength keeps ordinary patterns as regexes', () => {
    for (const plain of [
      'TODO|FIXME',
      '\\bfoo\\(',
      '[a-z(+]+\\d',
      '(?:foo|bar)baz',
      '^import .*;$',
    ]) {
      expect(safeScanLineLength(plain)).toBeGreaterThan(1_000);
    }
    expect(safeScanLineLength('function\\s+\\w+\\(')).toBeGreaterThan(200);
    for (const unsafe of ['(a+)+', '(a|a)*', '(?=a)', '(a)\\1', 'a'.repeat(257)]) {
      expect(safeScanLineLength(unsafe)).toBeNull();
    }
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
