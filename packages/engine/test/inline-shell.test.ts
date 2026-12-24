import { afterEach, describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  INLINE_SHELL_SPILL_TOKEN_THRESHOLD,
  parseUserTurnEnvelope,
  serializeUserTurnEnvelope,
  type ToolPermissionRule,
} from '@usagii/shared';
import { sanitizeUserTurnEnvelope } from '../src/composer/mention-resolver';
import { EventStoreRouter } from '../src/db/event-store-router';
import { GlobalStore } from '../src/db/global-store';
import { ProfileStore } from '../src/db/profile-store';
import type { ManagedChildHandle, ProcessRunner } from '../src/process/process-runner';
import { type InlineShellAgentEvent, InlineShellRunner } from '../src/shell/inline-shell-runner';

/** A scripted child: emits `chunks` on stdout one macrotask apart, then closes with `exitCode`. */
function fakeProcessRunner(script: {
  readonly chunks?: readonly Buffer[];
  /** Emitted on stderr after every stdout chunk. */
  readonly stderrChunks?: readonly Buffer[];
  readonly exitCode?: number;
  readonly throwOnSpawn?: Error;
}): ProcessRunner {
  return {
    spawnManaged(): ManagedChildHandle {
      if (script.throwOnSpawn) throw script.throwOnSpawn;
      const proc = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter;
        stderr: EventEmitter;
      };
      proc.stdout = new EventEmitter();
      proc.stderr = new EventEmitter();
      void (async () => {
        for (const chunk of script.chunks ?? []) {
          await new Promise((r) => setTimeout(r, 0));
          proc.stdout.emit('data', chunk);
        }
        for (const chunk of script.stderrChunks ?? []) {
          await new Promise((r) => setTimeout(r, 0));
          proc.stderr.emit('data', chunk);
        }
        await new Promise((r) => setTimeout(r, 0));
        proc.emit('close', script.exitCode ?? 0);
      })();
      return {
        process: proc as unknown as ManagedChildHandle['process'],
        identity: null,
        job: null,
        requestStop: async () => ({ exited: true }),
      };
    },
  } as unknown as ProcessRunner;
}

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('InlineShellRunner', () => {
  test('executes command via ProcessRunner with 0 LLM calls, strips ANSI, masks secrets, persists 1 final row to EventStoreRouter, and tracks cd continuity', async () => {
    const root = makeTempDir('usagii-inline-shell-');
    const subDir = join(root, 'nested-dir');
    mkdirSync(subDir, { recursive: true });

    const globalStore = new GlobalStore(root);
    const profileStore = new ProfileStore(root, 'work');
    const router = new EventStoreRouter({
      globalStore,
      activeProfileStore: profileStore,
      getDefaultThreadScope: () => 'profile',
      promoteProjectToGlobal: () => true,
    });

    const profileThread = router.createThread({ title: 'Profile Shell Thread', scope: 'profile' });
    const globalThread = router.createThread({ title: 'Global Shell Thread', scope: 'global' });

    const events: InlineShellAgentEvent[] = [];
    const runner = new InlineShellRunner({
      eventStoreRouter: router,
      getWorktreePath: () => root,
      onEvent: (ev) => events.push(ev),
    });

    try {
      const fakeSecret = 'sk-proj-abcdefghijklmnopqrstuvwxyz1234567890';
      const run = await runner.runInline({
        threadId: profileThread.id,
        // `printf` is not available in Windows PowerShell; node prints the same ANSI line on both.
        command: `node -e "process.stdout.write('\\x1b[32mhello-ansi\\x1b[0m token=${fakeSecret}\\n')"`,
      });

      expect(run.status).toBe('completed');
      expect(run.exitCode).toBe(0);
      expect(run.output).toContain('hello-ansi');
      expect(run.output).not.toContain('\x1b[');
      expect(run.output).not.toContain(fakeSecret);
      expect(run.maskedSecretCount).toBeGreaterThanOrEqual(1);
      expect(run.includeInNextPrompt).toBe(true);

      // Events streamed over 16ms batcher never contain raw ANSI or raw secret.
      expect(events.some((e) => e.kind === 'inline_shell_started')).toBe(true);
      expect(events.some((e) => e.kind === 'inline_shell_completed')).toBe(true);
      for (const ev of events) {
        if (ev.kind === 'inline_shell_chunk') {
          expect(ev.chunk).not.toContain('\x1b[');
          expect(ev.chunk).not.toContain(fakeSecret);
        }
      }

      // Persists exactly 1 final row into active profile.db (not global.db).
      const profileEvents = profileStore.listEvents(profileThread.id);
      expect(profileEvents).toHaveLength(1);
      expect(profileEvents[0]?.kind).toBe('inline_shell_run');
      expect(profileEvents[0]?.payloadJson).not.toContain(fakeSecret);
      expect(globalStore.listEvents(profileThread.id)).toHaveLength(0);

      // Global thread writes strictly into global.db.
      const globalRun = await runner.runInline({
        threadId: globalThread.id,
        command: 'echo global-ok',
      });
      expect(globalRun.status).toBe('completed');
      expect(globalStore.listEvents(globalThread.id)).toHaveLength(1);
      expect(profileStore.listEvents(globalThread.id)).toHaveLength(0);

      // Per-thread `cd <path>` working directory continuity.
      const cdRun = await runner.runInline({
        threadId: profileThread.id,
        command: 'cd nested-dir',
      });
      expect(cdRun.status).toBe('completed');
      expect(cdRun.exitCode).toBe(0);
      expect(runner.getThreadCwd(profileThread.id)).toBe(subDir);

      const pwdRun = await runner.runInline({
        threadId: profileThread.id,
        // `pwd` is a PowerShell alias for Get-Location (table output) on Windows, so ask
        // node for the process cwd and compare canonical paths (Windows temp dirs can be
        // 8.3 short names such as `RUNNER~1`).
        command: 'node -e "process.stdout.write(process.cwd())"',
      });
      expect(pwdRun.status).toBe('completed');
      expect(realpathSync.native(pwdRun.output.trim())).toBe(realpathSync.native(subDir));
    } finally {
      runner.dispose();
      profileStore.close();
      globalStore.close();
    }
    // Starts several real shells: 6 to 10 seconds on a CI machine that has nothing else to do.
  }, 60_000);

  test('enforces allow/ask/deny wildcard rules and aborts a long-running process cleanly within <250ms', async () => {
    const root = makeTempDir('usagii-inline-shell-rules-');
    const rules: ToolPermissionRule[] = [
      { id: 'r1', scope: 'project', decision: 'allow', matcher: 'Bash(echo *)' },
      { id: 'r2', scope: 'project', decision: 'ask', matcher: 'Bash(git push*)' },
      { id: 'r3', scope: 'user', decision: 'deny', matcher: 'Bash(rm -rf *)' },
      // Even if an allow rule also matches, deny must strictly win.
      { id: 'r4', scope: 'project', decision: 'allow', matcher: 'Bash(rm -rf *)' },
    ];

    const runner = new InlineShellRunner({
      getWorktreePath: () => root,
      getPermissionRules: () => rules,
    });

    try {
      // 1. Deny strictly wins.
      const denied = await runner.runInline({
        threadId: 'thread-rules',
        command: 'rm -rf /tmp/nonexistent-usagii-test',
      });
      expect(denied.status).toBe('denied');
      expect(denied.ruleDecision).toBe('deny');
      expect(denied.includeInNextPrompt).toBe(false);

      // 2. Ask pauses for inline confirmation unless approved: true.
      const paused = await runner.runInline({
        threadId: 'thread-rules',
        command: 'git push --dry-run',
      });
      expect(paused.status).toBe('pending_approval');
      expect(paused.ruleDecision).toBe('ask');
      expect(paused.includeInNextPrompt).toBe(false);

      // 3. Allow runs directly.
      const allowed = await runner.runInline({
        threadId: 'thread-rules',
        command: 'echo allowed-ok',
      });
      expect(allowed.status).toBe('completed');
      expect(allowed.output.trim()).toBe('allowed-ok');

      // 4. Abort a long-running process cleanly within <250 ms.
      const runId = 'abort-target-run';
      const runPromise = runner.runInline({
        threadId: 'thread-rules',
        runId,
        command: 'sleep 30',
      });

      // Wait briefly for child process spawn.
      await new Promise((resolve) => setTimeout(resolve, 60));

      const abortStart = performance.now();
      const abortedFlag = await runner.abortInline('thread-rules', runId);
      const abortedRun = await runPromise;
      const abortElapsedMs = performance.now() - abortStart;

      expect(abortedFlag).toBe(true);
      expect(abortedRun.status).toBe('aborted');
      expect(abortElapsedMs).toBeLessThan(250);
    } finally {
      runner.dispose();
    }
  });

  test('auto-spills output >2,500 tokens to FTS5 artifact store, builds compact excerpt, and marks runs consumed once sent', async () => {
    const root = makeTempDir('usagii-inline-shell-spill-');
    const runner = new InlineShellRunner({
      getWorktreePath: () => root,
    });

    try {
      // Generate > 2,500 tokens of realistic log lines with a unique searchable needle in the middle.
      const run = await runner.runInline({
        threadId: 'thread-spill',
        command:
          "node -e \"for (let i = 1; i <= 450; i++) { console.log('line ' + i + ': ' + (i === 225 ? 'NEEDLE_ALPHA_9981 failure trace' : 'compiling workspace module package bundle status ok')); }\"",
      });

      expect(run.status).toBe('completed');
      expect(run.tokenCount).toBeGreaterThan(INLINE_SHELL_SPILL_TOKEN_THRESHOLD);
      expect(run.spilledArtifactId).not.toBeNull();
      expect(run.llmExcerpt).toBeDefined();
      expect(run.llmExcerpt).toContain('search_artifact');
      expect(run.llmExcerpt).toContain(run.spilledArtifactId as string);
      expect(run.llmExcerpt).toContain('[exit_code=0]');
      // Compact excerpt omits the middle needle, while full output stays in UI card & FTS5 store.
      expect(run.llmExcerpt).not.toContain('NEEDLE_ALPHA_9981');
      expect(run.output).toContain('NEEDLE_ALPHA_9981');

      // FTS5 search_artifact finds the spilled needle line accurately.
      const hits = runner.searchArtifact(run.spilledArtifactId as string, 'NEEDLE_ALPHA_9981');
      expect(hits.length).toBeGreaterThanOrEqual(1);
      expect(hits[0]?.lineNo).toBe(225);
      expect(hits[0]?.text).toContain('NEEDLE_ALPHA_9981');

      // Compiling the next user turn injects `<user_terminal_run>` into the user turn envelope
      // and marks the run consumed (`attachedToTurnId`) so it is NOT re-injected on turn 2.
      const turn1 = runner.compileUserTurnEnvelope({
        threadId: 'thread-spill',
        turnId: 'turn-001',
        prompt: 'Why did the build fail?',
      });
      expect(turn1.attachedRuns).toHaveLength(1);
      expect(turn1.text).toContain('<user_terminal_run ');
      expect(turn1.text).toContain(`artifact_id="${run.spilledArtifactId}"`);
      expect(turn1.text).toContain('exit_code="0"');
      expect(turn1.text).toContain('Why did the build fail?');

      // `parseUserTurnEnvelope` strips `<user_terminal_run>` cleanly for display surfaces.
      const parsed = parseUserTurnEnvelope(turn1.text);
      expect(parsed.prompt).toBe('Why did the build fail?');
      expect(parsed.terminalRuns).toHaveLength(1);
      expect(parsed.terminalRuns?.[0]?.exitCode).toBe(0);
      expect(parsed.terminalRuns?.[0]?.artifactId).toBe(run.spilledArtifactId ?? undefined);

      // Subsequent turn does NOT re-inject already-consumed runs.
      const turn2 = runner.compileUserTurnEnvelope({
        threadId: 'thread-spill',
        turnId: 'turn-002',
        prompt: 'Thanks!',
      });
      expect(turn2.attachedRuns).toHaveLength(0);
      expect(turn2.text).toBe('Thanks!');
      expect(runner.getRun(run.runId)?.attachedToTurnId).toBe('turn-001');
    } finally {
      runner.dispose();
    }
  });

  test('masks secrets and decodes text split across reads, in live chunks and the final record', async () => {
    const secret = 'sk-proj-abcdefghijklmnopqrstuvwxyz1234567890';
    const full = Buffer.from(`\x1b[32mgreen\x1b[0m token=${secret} caf\u00e9\n`, 'utf8');
    // Cut inside the escape sequence, the secret and the two-byte `é`.
    const cuts = [3, full.indexOf('sk-proj') + 10, full.length - 2];
    const chunks: Buffer[] = [];
    let at = 0;
    for (const cut of cuts) {
      chunks.push(full.subarray(at, cut));
      at = cut;
    }
    chunks.push(full.subarray(at));

    const events: InlineShellAgentEvent[] = [];
    const runner = new InlineShellRunner({
      processRunner: fakeProcessRunner({ chunks }),
      getWorktreePath: () => tmpdir(),
      onEvent: (ev) => events.push(ev),
    });
    try {
      const run = await runner.runInline({ threadId: 't-split', command: 'emit' });
      expect(run.output).toContain('green token=');
      expect(run.output).toContain('caf\u00e9');
      expect(run.output).not.toContain('\ufffd');
      expect(run.output).not.toContain(secret);
      expect(run.output).not.toContain('[0m');
      const live = events
        .filter((e) => e.kind === 'inline_shell_chunk')
        .map((e) => (e.kind === 'inline_shell_chunk' ? e.chunk : ''))
        .join('');
      expect(live).toContain('caf\u00e9');
      expect(live).not.toContain(secret.slice(0, 20));
      expect(live).not.toContain('\x1b');
    } finally {
      runner.dispose();
    }
  });

  test('live chunks stay masked when the label went out in an earlier read', async () => {
    const bearerValue = 'abcdefghijklmnop12345';
    const password = 'hunter2secretvalue';
    // A long unbroken run forces a cut between `password: ` and its value.
    const filler = 'y'.repeat(9000);
    const chunks = [
      Buffer.from('Authorization: Bearer\n'),
      Buffer.from(`${bearerValue}\n`),
      Buffer.from(`${filler} password: `),
      Buffer.from(`${password}${'z'.repeat(600)}`),
      Buffer.from('\n'),
    ];
    const events: InlineShellAgentEvent[] = [];
    const runner = new InlineShellRunner({
      processRunner: fakeProcessRunner({ chunks }),
      getWorktreePath: () => tmpdir(),
      onEvent: (ev) => events.push(ev),
    });
    try {
      const run = await runner.runInline({ threadId: 't-ctx', command: 'emit' });
      const live = events
        .filter((e) => e.kind === 'inline_shell_chunk')
        .map((e) => (e.kind === 'inline_shell_chunk' ? e.chunk : ''))
        .join('');
      expect(live).toContain('Authorization: Bearer');
      expect(live).not.toContain(bearerValue);
      expect(live).not.toContain(password);
      expect(run.output).not.toContain(bearerValue);
      expect(run.output).not.toContain(password);
    } finally {
      runner.dispose();
    }
  });

  test('never force-cuts inside a credential longer than the live flush limit', async () => {
    const value = `Q${'a'.repeat(9500)}`;
    const events: InlineShellAgentEvent[] = [];
    const runner = new InlineShellRunner({
      processRunner: fakeProcessRunner({
        chunks: [
          Buffer.from(`password=${value.slice(0, 9000)}`),
          Buffer.from(`${value.slice(9000)}\n`),
        ],
      }),
      getWorktreePath: () => tmpdir(),
      onEvent: (ev) => events.push(ev),
    });
    try {
      await runner.runInline({ threadId: 't-longcred', command: 'emit' });
      const live = events
        .filter((e) => e.kind === 'inline_shell_chunk')
        .map((e) => (e.kind === 'inline_shell_chunk' ? e.chunk : ''))
        .join('');
      expect(live).toContain('password=');
      expect(live).not.toContain('aaaaaaaaaaaaaaaaaaaa');
    } finally {
      runner.dispose();
    }
  });

  test('a long quoted value with spaces is never split from its label in live output', async () => {
    const quoted = `"${'b '.repeat(5000)}end"`;
    const events: InlineShellAgentEvent[] = [];
    const runner = new InlineShellRunner({
      processRunner: fakeProcessRunner({
        chunks: [
          Buffer.from(`password=${quoted.slice(0, 9000)}`),
          Buffer.from(`${quoted.slice(9000)}\n`),
        ],
      }),
      getWorktreePath: () => tmpdir(),
      onEvent: (ev) => events.push(ev),
    });
    try {
      const run = await runner.runInline({ threadId: 't-quoted', command: 'emit' });
      const live = events
        .filter((e) => e.kind === 'inline_shell_chunk')
        .map((e) => (e.kind === 'inline_shell_chunk' ? e.chunk : ''))
        .join('');
      expect(live).toContain('password=');
      expect(live).not.toContain('b b b b b b b b');
      expect(run.output).not.toContain('b b b b b b b b');
    } finally {
      runner.dispose();
    }
  });

  test('a private key streamed across reads never reaches live output', async () => {
    const bodyLines = Array.from(
      { length: 30 },
      (_, i) => `MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC${String(i).padStart(2, '0')}`,
    );
    const chunks = [
      Buffer.from('key follows\n-----BEGIN PRIVATE KEY-----\n'),
      ...bodyLines.map((line) => Buffer.from(`${line}\n`)),
      Buffer.from('-----END PRIVATE KEY-----\n'),
      Buffer.from('after-key-ok\n'),
    ];
    const events: InlineShellAgentEvent[] = [];
    const runner = new InlineShellRunner({
      processRunner: fakeProcessRunner({ chunks }),
      getWorktreePath: () => tmpdir(),
      onEvent: (ev) => events.push(ev),
    });
    try {
      const run = await runner.runInline({ threadId: 't-pem', command: 'emit' });
      const live = events
        .filter((e) => e.kind === 'inline_shell_chunk')
        .map((e) => (e.kind === 'inline_shell_chunk' ? e.chunk : ''))
        .join('');
      expect(live).toContain('key follows');
      expect(live).toContain('after-key-ok');
      expect(live).not.toContain('MIIEvQIBADANBgkq');
      expect(run.output).not.toContain('MIIEvQIBADANBgkq');
    } finally {
      runner.dispose();
    }
  });

  test('a private-key tail without its BEGIN line never reaches live output', async () => {
    const bodyLines = Array.from(
      { length: 10 },
      (_, i) => `MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC${String(i).padStart(2, '0')}`,
    );
    const chunks = [
      Buffer.from('tail follows\n'),
      ...bodyLines.map((line) => Buffer.from(`${line}\n`)),
      // PEM's last body line is often short.
      Buffer.from('QUJD\n'),
      Buffer.from('-----END PRIVATE KEY-----\n'),
      Buffer.from('after-tail-ok\n'),
      Buffer.from('QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=\n'),
      Buffer.from('plain-after-base64\n'),
    ];
    const events: InlineShellAgentEvent[] = [];
    const runner = new InlineShellRunner({
      processRunner: fakeProcessRunner({ chunks }),
      getWorktreePath: () => tmpdir(),
      onEvent: (ev) => events.push(ev),
    });
    try {
      const run = await runner.runInline({ threadId: 't-pem-tail', command: 'emit' });
      const live = events
        .filter((e) => e.kind === 'inline_shell_chunk')
        .map((e) => (e.kind === 'inline_shell_chunk' ? e.chunk : ''))
        .join('');
      expect(live).toContain('tail follows');
      expect(live).toContain('[REDACTED PRIVATE KEY]');
      expect(live).toContain('after-tail-ok');
      expect(live).not.toContain('MIIEvQIBADANBgkq');
      expect(run.output).not.toContain('MIIEvQIBADANBgkq');
      // Base64 not followed by an END line is ordinary output and is released.
      expect(live).toContain('QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=');
      expect(live).toContain('plain-after-base64');
    } finally {
      runner.dispose();
    }
  });

  test('settles a run whose spawn throws as failed, and ignores a relative cwd', async () => {
    const root = makeTempDir('usagii-inline-shell-spawnfail-');
    const events: InlineShellAgentEvent[] = [];
    const runner = new InlineShellRunner({
      processRunner: fakeProcessRunner({ throwOnSpawn: new Error('unsupported_path') }),
      getWorktreePath: () => root,
      onEvent: (ev) => events.push(ev),
    });
    try {
      const run = await runner.runInline({ threadId: 't-fail', command: 'echo hi', cwd: '.' });
      expect(run.status).toBe('failed');
      expect(run.cwd).toBe(root);
      expect(run.errorMessage).toContain('unsupported_path');
      expect(runner.getRun(run.runId)?.status).toBe('failed');
      expect(events.some((e) => e.kind === 'inline_shell_completed')).toBe(true);
    } finally {
      runner.dispose();
    }
  });

  test('binds approval to the pending run and rejects run ids owned by another run', async () => {
    const rules: ToolPermissionRule[] = [
      { id: 'a1', scope: 'project', decision: 'ask', matcher: 'Bash(deploy*)' },
    ];
    const runner = new InlineShellRunner({
      processRunner: fakeProcessRunner({ chunks: [Buffer.from('deployed\n')] }),
      getWorktreePath: () => tmpdir(),
      getPermissionRules: () => rules,
    });
    try {
      // A bare `approved: true` with no matching pending approval still pauses.
      const forged = await runner.runInline({
        threadId: 't-ask',
        runId: 'forged',
        command: 'deploy prod',
        approved: true,
      });
      expect(forged.status).toBe('pending_approval');

      // Approving a different command than the one shown does not run it.
      const swapped = await runner.runInline({
        threadId: 't-ask',
        runId: 'forged',
        command: 'deploy everything',
        approved: true,
      });
      expect(swapped.status).toBe('pending_approval');

      // The paused run, approved as shown, runs.
      const approved = await runner.runInline({
        threadId: 't-ask',
        runId: 'forged',
        command: 'deploy everything',
        approved: true,
      });
      expect(approved.status).toBe('completed');

      // A finished run's id cannot be reused, nor taken by another thread.
      await expect(
        runner.runInline({ threadId: 't-ask', runId: 'forged', command: 'echo again' }),
      ).rejects.toThrow('already in use');
      await expect(
        runner.runInline({ threadId: 't-other', runId: 'forged', command: 'echo again' }),
      ).rejects.toThrow('already in use');
      expect(runner.listRuns('t-other')).toHaveLength(0);
    } finally {
      runner.dispose();
    }
  });

  test('expands $VAR / ~ in a native cd and refuses forms it cannot reproduce', async () => {
    const root = makeTempDir('usagii-inline-shell-cdexp-');
    const subDir = join(root, 'target-dir');
    mkdirSync(subDir, { recursive: true });
    const runner = new InlineShellRunner({
      getWorktreePath: () => root,
      getProfileEnv: () => ({ USAGII_CD_TARGET: subDir }),
      platform: 'linux',
    });
    try {
      const expanded = await runner.runInline({
        threadId: 't-cd',
        command: 'cd $USAGII_CD_TARGET',
      });
      expect(expanded.status).toBe('completed');
      expect(runner.getThreadCwd('t-cd')).toBe(subDir);

      const braced = await runner.runInline({
        threadId: 't-cd2',
        command: `cd \${USAGII_CD_TARGET}`,
      });
      expect(braced.status).toBe('completed');
      expect(runner.getThreadCwd('t-cd2')).toBe(subDir);

      for (const command of ['cd -', 'cd ~nobody', 'cd $USAGII_UNSET_VAR_XYZ']) {
        const refused = await runner.runInline({ threadId: 't-cd', command });
        expect(refused.status).toBe('failed');
        expect(runner.getThreadCwd('t-cd')).toBe(subDir);
      }
    } finally {
      runner.dispose();
    }
  });

  test('native cd ~ follows the child HOME, and a WSL cd keeps a trailing-space path without streaming pwd', async () => {
    const root = makeTempDir('usagii-inline-shell-home-');
    const profileHome = join(root, 'profile-home');
    mkdirSync(join(profileHome, 'proj'), { recursive: true });
    const native = new InlineShellRunner({
      getWorktreePath: () => root,
      getProfileEnv: () => ({ HOME: profileHome }),
      platform: 'linux',
    });
    try {
      expect((await native.runInline({ threadId: 't-home', command: 'cd ~' })).status).toBe(
        'completed',
      );
      expect(native.getThreadCwd('t-home')).toBe(profileHome);
      await native.runInline({ threadId: 't-home2', command: 'cd ~/proj' });
      expect(native.getThreadCwd('t-home2')).toBe(join(profileHome, 'proj'));
    } finally {
      native.dispose();
    }

    const events: InlineShellAgentEvent[] = [];
    const wsl = new InlineShellRunner({
      processRunner: fakeProcessRunner({ chunks: [Buffer.from('/home/u/dir with trailing \n')] }),
      getWorktreePath: () => '/home/u',
      getWslDistro: () => 'Ubuntu',
      onEvent: (ev) => events.push(ev),
    });
    try {
      const run = await wsl.runInline({
        threadId: 't-wsl',
        command: 'cd "dir with trailing "',
      });
      expect(run.status).toBe('completed');
      expect(wsl.getThreadCwd('t-wsl')).toBe('/home/u/dir with trailing ');
      expect(run.output).toBe('/home/u/dir with trailing ');
      expect(events.some((e) => e.kind === 'inline_shell_chunk')).toBe(false);
    } finally {
      wsl.dispose();
    }
  });

  test('a WSL cd into a secret-looking directory keeps the real path as the thread cwd', async () => {
    const dir = '/home/u/sk-proj-abcdefghijklmnopqrstuvwxyz1234567890';
    const runner = new InlineShellRunner({
      processRunner: fakeProcessRunner({ chunks: [Buffer.from(`${dir}\n`)] }),
      getWorktreePath: () => '/home/u',
      getWslDistro: () => 'Ubuntu',
    });
    try {
      const run = await runner.runInline({ threadId: 't-wsl-mask', command: `cd ${dir}` });
      expect(run.status).toBe('completed');
      expect(runner.getThreadCwd('t-wsl-mask')).toBe(dir);
      expect(run.output).not.toContain('sk-proj-abcdefghijklmnop');
      // The recorded (persisted, prompt-bound) cwd is masked; only the internal one is real.
      expect(run.cwd).not.toContain('sk-proj-abcdefghijklmnop');
      expect(runner.getRun(run.runId)?.cwd).not.toContain('sk-proj-abcdefghijklmnop');
    } finally {
      runner.dispose();
    }
  });

  test('a WSL cd reads the landed path from stdout even when stderr arrives after pwd', async () => {
    const runner = new InlineShellRunner({
      processRunner: fakeProcessRunner({
        chunks: [Buffer.from('/home/u/target\n')],
        stderrChunks: [Buffer.from('warning: profile script noise\n')],
      }),
      getWorktreePath: () => '/home/u',
      getWslDistro: () => 'Ubuntu',
    });
    try {
      const run = await runner.runInline({ threadId: 't-wsl-stderr', command: 'cd target' });
      expect(run.status).toBe('completed');
      expect(runner.getThreadCwd('t-wsl-stderr')).toBe('/home/u/target');
    } finally {
      runner.dispose();
    }
  });

  test('a native cd records secret-looking paths masked, for both success and failure', async () => {
    const root = makeTempDir('usagii-inline-shell-cdmask-');
    const secretDir = join(root, 'sk-proj-abcdefghijklmnopqrstuvwxyz1234567890');
    mkdirSync(secretDir, { recursive: true });
    const runner = new InlineShellRunner({ getWorktreePath: () => root, platform: 'linux' });
    try {
      const ok = await runner.runInline({ threadId: 't-cdmask', command: `cd ${secretDir}` });
      expect(ok.status).toBe('completed');
      expect(runner.getThreadCwd('t-cdmask')).toBe(secretDir);
      for (const field of [ok.output, ok.cwd, ok.command]) {
        expect(field).not.toContain('sk-proj-abcdefghijklmnop');
      }

      const missing = await runner.runInline({
        threadId: 't-cdmask',
        command: 'cd sk-proj-zyxwvutsrqponmlkjihgfedcba0987654321',
      });
      expect(missing.status).toBe('failed');
      expect(missing.output).not.toContain('sk-proj-zyxwvutsrqponml');
      expect(missing.errorMessage ?? '').not.toContain('sk-proj-zyxwvutsrqponml');
    } finally {
      runner.dispose();
    }
  });

  test('bounds the spill excerpt when the output is one huge line', async () => {
    const huge = `${'x'.repeat(400_000)}\n`;
    const runner = new InlineShellRunner({
      processRunner: fakeProcessRunner({ chunks: [Buffer.from(huge)] }),
      getWorktreePath: () => tmpdir(),
    });
    try {
      const run = await runner.runInline({ threadId: 't-huge', command: 'dump' });
      expect(run.spilledArtifactId).not.toBeNull();
      expect(run.llmExcerpt).toBeDefined();
      expect((run.llmExcerpt ?? '').length).toBeLessThan(65_536);
      expect(run.llmExcerpt).toContain('[line truncated]');
    } finally {
      runner.dispose();
    }
  });

  test('envelope rewrites keep terminal runs next to context pills', () => {
    const text = serializeUserTurnEnvelope({
      prompt: 'why?',
      pills: [{ prefix: '!', kind: 'terminal', ref: '!terminal', content: 'pill body' }],
      terminalRuns: [
        {
          command: 'bun test',
          cwd: '/repo',
          exitCode: 1,
          output: 'excerpt',
          spilledArtifactId: 'shell_art_1',
        },
      ],
    });
    const parsed = parseUserTurnEnvelope(sanitizeUserTurnEnvelope(text));
    expect(parsed.prompt).toBe('why?');
    expect(parsed.refs).toHaveLength(1);
    expect(parsed.terminalRuns).toHaveLength(1);
    expect(parsed.terminalRuns?.[0]?.artifactId).toBe('shell_art_1');
    expect(parsed.terminalRuns?.[0]?.output).toBe('excerpt');
  });
});
