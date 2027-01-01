import { afterEach, describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pendingApprovalItemSchema } from '@usagii/shared';
import { ApprovalPolicyEngine, approvalToolKey, toPendingApprovalItem } from '../src/acp/approvals';
import {
  isAmbiguousTerminalArgv,
  resolveContainedPath,
  WorktreeBroker,
  WorktreeBrokerError,
} from '../src/acp/worktree-broker';
import { createTempDirTracker } from './helpers/temp-dir';

const temps = createTempDirTracker();
const { dirs: tempDirs, make: tempDir } = temps;

afterEach(() => {
  temps.cleanup();
});

describe('Slice 2 & 3: Worktree Path Guard & Broker (R9)', () => {
  test('allows contained reads/writes and blocks traversal, UNC, ADS, cross-env, and symlink escapes with zero path leakage', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-wt-guard-'));
    tempDirs.push(dir);
    const outsideDir = mkdtempSync(join(tmpdir(), 'usagii-wt-outside-'));
    tempDirs.push(outsideDir);

    const insideFile = join(dir, 'src', 'hello.txt');
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(insideFile, 'line1\nline2\nline3', 'utf8');
    writeFileSync(join(outsideDir, 'secret.txt'), 'TOP_SECRET', 'utf8');

    // Attempt symlink/junction inside worktree pointing outside root.
    const symlinkTarget = join(dir, 'escape-link');
    let symlinkCreated = false;
    try {
      symlinkSync(outsideDir, symlinkTarget, 'junction');
      symlinkCreated = true;
    } catch {
      symlinkCreated = false;
    }

    const grantedBroker = new WorktreeBroker({
      worktreeRoot: dir,
      authorizeMutation: async () => true,
      maxFileBytes: 128,
    });

    // Valid read with line/limit slicing.
    expect(await grantedBroker.readTextFile({ path: 'src/hello.txt', line: 2, limit: 1 })).toEqual({
      content: 'line2',
    });

    // Valid write inside root.
    await grantedBroker.writeTextFile({ path: 'notes/out.txt', content: 'written' });
    expect(readFileSync(join(dir, 'notes', 'out.txt'), 'utf8')).toBe('written');

    const badPaths = [
      '..\\outside.txt',
      outsideDir,
      `${outsideDir}\\secret.txt`,
      '\\\\evil-server\\share\\file.txt',
      '\\\\?\\C:\\Windows\\System32\\drivers\\etc\\hosts',
      'src\\hello.txt:ads_stream',
      '/etc/passwd',
      'bad\0name.txt',
    ];
    if (symlinkCreated) {
      badPaths.push('escape-link\\secret.txt');
    }

    for (const bad of badPaths) {
      let caught: unknown;
      try {
        resolveContainedPath(dir, bad);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(WorktreeBrokerError);
      expect((caught as WorktreeBrokerError).code).toBe('path_denied');
      // Never embed the offending path or root path in error text.
      expect((caught as Error).message).not.toContain(outsideDir);
      expect((caught as Error).message).not.toContain('evil-server');
    }

    // Write size limit enforcement.
    try {
      await grantedBroker.writeTextFile({ path: 'big.txt', content: 'x'.repeat(256) });
      throw new Error('expected size_limit');
    } catch (err) {
      expect((err as WorktreeBrokerError).code).toBe('size_limit');
    }
  });

  test('terminal/create runs a bare command line in a shell, quotes and globs intact, and never as a plain rule match', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-wt-line-'));
    tempDirs.push(dir);
    const opaque: boolean[] = [];
    const broker = new WorktreeBroker({
      worktreeRoot: dir,
      authorizeMutation: async (_kind, _title, _detail, _subject, options) => {
        opaque.push(options?.opaqueSubject === true);
        return true;
      },
      baseEnv: process.env,
    });
    const run = async (command: string) => {
      const { terminalId } = await broker.terminalCreate({ command });
      await broker.terminalWaitForExit(terminalId);
      return broker.terminalOutput(terminalId).output.replace(/\r\n/g, '\n').trim();
    };
    expect(await run('echo hello')).toBe('hello');
    expect(await run("printf '%s|' 'a  b' 'c*' > l.txt && cat l.txt && echo && ls *.txt")).toBe(
      'a  b|c*|\nl.txt',
    );
    // No spaces, yet still two commands: a rule for the first word must not cover it.
    expect(await run('pwd;ls')).toContain('l.txt');
    expect(opaque).toEqual([true, true, true]);
    await broker.disposeAll();
  });

  test('enforces mutation approvals for fs/write and terminal/create and bounds terminal output', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-wt-term-'));
    tempDirs.push(dir);

    const deniedBroker = new WorktreeBroker({
      worktreeRoot: dir,
      authorizeMutation: async () => false,
    });
    try {
      await deniedBroker.writeTextFile({ path: 'blocked.txt', content: 'nope' });
      throw new Error('expected approval_denied');
    } catch (err) {
      expect((err as WorktreeBrokerError).code).toBe('approval_denied');
    }
    expect(existsSync(join(dir, 'blocked.txt'))).toBe(false);

    try {
      await deniedBroker.terminalCreate({ command: process.execPath, args: ['-v'] });
      throw new Error('expected approval_denied');
    } catch (err) {
      expect((err as WorktreeBrokerError).code).toBe('approval_denied');
    }

    const allowedBroker = new WorktreeBroker({
      worktreeRoot: dir,
      authorizeMutation: async () => true,
      maxTerminalOutputBytes: 32,
      baseEnv: process.env,
    });
    const created = await allowedBroker.terminalCreate({
      command: process.execPath,
      args: ['-e', 'console.log("0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ")'],
    });
    const exit = await allowedBroker.terminalWaitForExit(created.terminalId);
    expect(exit.exitCode).toBe(0);
    const out = allowedBroker.terminalOutput(created.terminalId);
    expect(out.truncated).toBe(true);
    expect(Buffer.byteLength(out.output, 'utf8')).toBeLessThanOrEqual(32);
    await allowedBroker.disposeAll();
  });

  test('denies .git writes, passes path/command detail to approvals, validates line/limit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-wt-git-'));
    tempDirs.push(dir);
    mkdirSync(join(dir, '.git', 'hooks'), { recursive: true });
    writeFileSync(join(dir, 'a.txt'), 'l1\nl2', 'utf8');
    const details: Array<string | undefined> = [];
    const broker = new WorktreeBroker({
      worktreeRoot: dir,
      authorizeMutation: async (_kind, _key, detail) => {
        details.push(detail);
        return true;
      },
    });

    for (const bad of ['.git/hooks/pre-commit', '.GIT/config', 'sub/.git', '.git./config']) {
      let caught: unknown;
      try {
        await broker.writeTextFile({ path: bad, content: 'x' });
      } catch (err) {
        caught = err;
      }
      expect((caught as WorktreeBrokerError).code).toBe('path_denied');
    }
    expect(details).toHaveLength(0);

    await broker.writeTextFile({ path: 'src/ok.txt', content: 'x' });
    expect(details[0]?.replaceAll('\\', '/')).toBe('src/ok.txt');

    for (const args of [{ line: 0 }, { line: 1.5 }, { limit: -1 }, { line: Number.NaN }]) {
      let caught: unknown;
      try {
        await broker.readTextFile({ path: 'a.txt', ...args });
      } catch (err) {
        caught = err;
      }
      expect((caught as WorktreeBrokerError).code).toBe('invalid_argument');
    }
  });

  test('terminal cap is race-safe across concurrent creates and keeps byte-exact tail output', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-wt-cap-'));
    tempDirs.push(dir);
    const broker = new WorktreeBroker({
      worktreeRoot: dir,
      authorizeMutation: async () => {
        await new Promise((r) => setTimeout(r, 20));
        return true;
      },
      maxActiveTerminals: 1,
      maxTerminalOutputBytes: 10,
      baseEnv: process.env,
    });
    const results = await Promise.allSettled([
      broker.terminalCreate({
        command: process.execPath,
        args: ['-e', 'process.stdout.write("é".repeat(40))'],
      }),
      broker.terminalCreate({ command: process.execPath, args: ['-v'] }),
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(((rejected[0] as PromiseRejectedResult).reason as WorktreeBrokerError).code).toBe(
      'terminal_limit',
    );
    const { terminalId } = (ok[0] as PromiseFulfilledResult<{ terminalId: string }>).value;
    await broker.terminalWaitForExit(terminalId);
    const out = broker.terminalOutput(terminalId);
    expect(out.truncated).toBe(true);
    expect(out.output.length).toBeGreaterThan(0);
    expect(out.output).not.toContain('�');

    // Exited terminal no longer counts toward the cap.
    const again = await broker.terminalCreate({ command: process.execPath, args: ['-v'] });
    await broker.terminalWaitForExit(again.terminalId);
    await broker.disposeAll();
  });
});

describe('Slice 3: ApprovalPolicyEngine Deny/Ask/Allow & Single-Resolution Latch (R8)', () => {
  test('enforces single-resolution latch, allow_tool_in_thread reuse, stale refusal, and abort/timeout denial', async () => {
    const approvals = new ApprovalPolicyEngine({ defaultMode: 'ask', timeoutMs: 250 });

    const requestedIds: string[] = [];
    const pending1 = approvals.requestApproval(
      {
        threadId: 'th-1',
        turnId: 'turn-1',
        sessionId: 'sess-1',
        toolCallId: 'tc-1',
        toolKey: 'edit:write_file',
        title: 'Write config',
        toolKind: 'edit',
      },
      {
        onRequested: (rec) => requestedIds.push(rec.requestId),
      },
    );

    expect(requestedIds).toHaveLength(1);
    const reqId = requestedIds[0] ?? '';

    // First resolution succeeds.
    const firstResolve = approvals.resolveRequest(reqId, 'allow_tool_in_thread', 'th-1');
    expect(firstResolve.ok).toBe(true);
    expect((await pending1).decision).toBe('allow_tool_in_thread');

    // Reusing / re-resolving the same requestId fails closed.
    const secondResolve = approvals.resolveRequest(reqId, 'reject_once', 'th-1');
    expect(secondResolve).toEqual({ ok: false, code: 'already_resolved' });
    expect(approvals.resolveRequest('unknown-id', 'allow_once', 'th-1')).toEqual({
      ok: false,
      code: 'not_found',
    });

    // Subsequent identical toolKey in same thread is automatically allowed via thread grant.
    const grantedImmediately = await approvals.requestApproval({
      threadId: 'th-1',
      turnId: 'turn-2',
      sessionId: 'sess-1',
      toolCallId: 'tc-2',
      toolKey: 'edit:write_file',
      title: 'Write config 2',
      toolKind: 'edit',
    });
    expect(grantedImmediately.reason).toBe('thread_grant');

    // Timeout denies unanswered requests safely.
    const timedOut = await approvals.requestApproval({
      threadId: 'th-1',
      turnId: 'turn-2',
      sessionId: 'sess-1',
      toolCallId: 'tc-3',
      toolKey: 'exec:bash',
      title: 'Run command',
      toolKind: 'execute',
    });
    expect(timedOut.decision).toBe('reject_once');
    expect(timedOut.reason).toBe('timeout');

    // cancelAllPending denies active requests on stop/switch/shutdown.
    const cancelledPromise = approvals.requestApproval({
      threadId: 'th-1',
      turnId: 'turn-3',
      sessionId: 'sess-1',
      toolCallId: 'tc-4',
      toolKey: 'exec:test',
      title: 'Run test',
      toolKind: 'execute',
    });
    expect(approvals.cancelAllPending('stop')).toBe(1);
    const cancelledRes = await cancelledPromise;
    expect(cancelledRes.decision).toBe('reject_once');
    expect(cancelledRes.reason).toBe('stop');
  });

  test('a request cancelled from onRequested is never announced as pending', async () => {
    const events: string[] = [];
    const approvals = new ApprovalPolicyEngine({
      defaultMode: 'ask',
      observer: {
        onPending: (r) => events.push(`pending:${r.requestId}`),
        onSettled: (r) => events.push(`settled:${r.requestId}`),
      },
    });
    const res = await approvals.requestApproval(
      {
        requestId: 'req-1',
        threadId: 't',
        turnId: 'u',
        sessionId: 's',
        toolCallId: 'c',
        toolKey: 'terminal/create',
        title: 'x',
        toolKind: 'execute',
      },
      { onRequested: (r) => approvals.cancelRequest(r.requestId, 'stop') },
    );
    expect(res.decision).toBe('reject_once');
    expect(events).toEqual(['settled:req-1']);
    // A request still awaiting a decision is announced.
    const pending = approvals.requestApproval({
      requestId: 'req-2',
      threadId: 't',
      turnId: 'u',
      sessionId: 's',
      toolCallId: 'c2',
      toolKey: 'terminal/create',
      title: 'y',
      toolKind: 'execute',
    });
    expect(events).toContain('pending:req-2');
    approvals.cancelRequest('req-2');
    await pending;
  });
});

describe('WorktreeBroker write hooks, CRLF size cap, and terminal teardown/survivors', () => {
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

  function fakeTerminal(broker: WorktreeBroker, survive: boolean) {
    const proc = new EventEmitter() as EventEmitter & {
      pid: undefined;
      exitCode: number | null;
      kill: () => boolean;
    };
    proc.pid = undefined;
    proc.exitCode = null;
    proc.kill = () => {
      if (!survive) {
        setTimeout(() => {
          proc.exitCode = 137;
          proc.emit('exit', 137, null);
        }, 10);
      }
      return true;
    };
    let resolveExit: (v: { exitCode: number | null; signal: string | null }) => void = () => {};
    const term = {
      id: 't1',
      command: 'fake',
      args: [],
      proc,
      job: null,
      chunks: [],
      totalBytes: 0,
      truncated: false,
      exitCode: null as number | null,
      signal: null,
      exited: new Promise((r) => {
        resolveExit = r;
      }),
    };
    proc.once('exit', (code: number) => {
      term.exitCode = code;
      resolveExit({ exitCode: code, signal: null });
    });
    // Mirrors the broker: an `error` (e.g. a failed kill) also settles `exited` with -1.
    proc.once('error', () => {
      term.exitCode = -1;
      resolveExit({ exitCode: -1, signal: null });
    });
    (broker as unknown as { terminals: Map<string, unknown> }).terminals.set('t1', term);
    return { proc, term };
  }

  test('WorktreeBroker commits the preparation only after the write, and cancels it on a stop', async () => {
    const root = tempDir('usagii-r4-prep-');
    writeFileSync(join(root, 'a.txt'), 'old');
    const log: string[] = [];
    let gate: Promise<void> = Promise.resolve();
    const broker = new WorktreeBroker({
      worktreeRoot: root,
      authorizeMutation: async () => true,
      onBeforeWrite: async () => {
        log.push('prepare');
        await gate;
        return {
          commit: () => log.push(`commit:${readFileSync(join(root, 'a.txt'), 'utf8')}`),
          cancel: async () => {
            log.push('cancel');
          },
        };
      },
    });
    await broker.writeTextFile({ path: 'a.txt', content: 'new' });
    // Committed after the write was performed.
    expect(log).toEqual(['prepare', 'commit:new']);

    log.length = 0;
    let open: () => void = () => {};
    gate = new Promise<void>((r) => {
      open = r;
    });
    const ac = new AbortController();
    const pending = broker.writeTextFile(
      { path: 'a.txt', content: 'newer' },
      { signal: ac.signal },
    );
    await sleep(5);
    ac.abort();
    open();
    await expect(pending).rejects.toMatchObject({ code: 'write_cancelled' });
    expect(log).toEqual(['prepare', 'cancel']);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('new');
  });

  test('writeTextFile never writes when disposeAll or the RPC signal fires during onBeforeWrite', async () => {
    const root = tempDir('usagii-write-stop-');
    writeFileSync(join(root, 'a.txt'), 'old');
    let releaseHook: (() => void) | undefined;
    const broker = new WorktreeBroker({
      worktreeRoot: root,
      authorizeMutation: async () => true,
      onBeforeWrite: () =>
        new Promise<void>((res) => {
          releaseHook = res;
        }),
    });
    const pending = broker.writeTextFile({ path: 'a.txt', content: 'new' });
    await sleep(10);
    await broker.disposeAll();
    releaseHook?.();
    await expect(pending).rejects.toMatchObject({ code: 'write_cancelled' });
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('old');

    const ac = new AbortController();
    const pending2 = broker.writeTextFile({ path: 'a.txt', content: 'new' }, { signal: ac.signal });
    await sleep(10);
    ac.abort();
    releaseHook?.();
    await expect(pending2).rejects.toMatchObject({ code: 'write_cancelled' });
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('old');
  });

  test('an LF payload under the cap that exceeds it as CRLF is rejected and the file is untouched', async () => {
    const root = tempDir('usagii-pr6-crlf-');
    const target = join(root, 'win.txt');
    writeFileSync(target, 'one\r\ntwo\r\n');
    const calls: string[] = [];
    const broker = new WorktreeBroker({
      worktreeRoot: root,
      authorizeMutation: async () => {
        calls.push('authorize');
        return true;
      },
      onBeforeWrite: () => {
        calls.push('onBeforeWrite');
      },
    });
    // 262,145 LF bytes pass the 512 KiB input cap but become 524,290 bytes as CRLF.
    const payload = '\n'.repeat(262_145);
    expect(Buffer.byteLength(payload, 'utf8')).toBeLessThanOrEqual(512 * 1024);

    await expect(broker.writeTextFile({ path: 'win.txt', content: payload })).rejects.toMatchObject(
      { code: 'size_limit' },
    );
    expect(readFileSync(target, 'utf8')).toBe('one\r\ntwo\r\n');
    expect(calls).toEqual([]);

    // A converted payload that still fits is written with CRLF as before.
    await broker.writeTextFile({ path: 'win.txt', content: 'a\nb\n' });
    expect(readFileSync(target, 'utf8')).toBe('a\r\nb\r\n');
  });

  test('WorktreeBroker.disposeAll waits for a release that already unregistered its terminal', async () => {
    const root = tempDir('usagii-r6-release-');
    const broker = new WorktreeBroker({
      worktreeRoot: root,
      authorizeMutation: async () => true,
      baseEnv: process.env,
    });
    // A fake child (terminal spawning is Windows/WSL-only) that exits 50 ms after being killed.
    const proc = new EventEmitter() as EventEmitter & {
      pid: undefined;
      exitCode: number | null;
      kill: () => boolean;
    };
    proc.pid = undefined;
    proc.exitCode = null;
    proc.kill = () => {
      setTimeout(() => {
        proc.exitCode = 137;
        proc.emit('exit', 137, null);
      }, 50);
      return true;
    };
    const terminalId = 'term-1';
    (broker as unknown as { terminals: Map<string, unknown> }).terminals.set(terminalId, {
      id: terminalId,
      command: 'fake',
      args: [],
      proc,
      job: null,
      chunks: [],
      totalBytes: 0,
      truncated: false,
      exitCode: null,
      signal: null,
      exited: new Promise(() => undefined),
    });
    let releaseDone = false;
    const release = broker.terminalRelease(terminalId).then(() => {
      releaseDone = true;
    });
    await broker.disposeAll();
    expect(releaseDone).toBe(true);
    expect(broker.survivingTerminalCount).toBe(0);
    await release;
  });

  test('a surviving terminal is cleared, and waiters released, once it later exits', async () => {
    const broker = new WorktreeBroker({
      worktreeRoot: tempDir('usagii-r7-survivor-'),
      authorizeMutation: async () => true,
      baseEnv: process.env,
    });
    const { proc } = fakeTerminal(broker, true);
    // Survives both reap deadlines (no exit event, no pid to probe -> treated as gone by the OS
    // probe), so mark it a survivor directly through the private reap result path.
    (broker as unknown as { markSurvivor(t: unknown): void }).markSurvivor(
      (broker as unknown as { terminals: Map<string, unknown> }).terminals.get('t1'),
    );
    expect(broker.survivingTerminalCount).toBe(1);
    let released = false;
    const wait = broker.whenNoSurvivingTerminals().then(() => {
      released = true;
    });
    await sleep(5);
    expect(released).toBe(false);
    proc.exitCode = 0;
    proc.emit('exit', 0, null);
    await wait;
    expect(released).toBe(true);
    expect(broker.survivingTerminalCount).toBe(0);
  });

  test('a failed kill (error event) never clears a survivor that is still running', async () => {
    const broker = new WorktreeBroker({
      worktreeRoot: tempDir('usagii-r8-survivor-'),
      authorizeMutation: async () => true,
      baseEnv: process.env,
    });
    const { proc, term } = fakeTerminal(broker, true);
    // A failed kill makes Node emit `error`, which settles `exited` (-1) while the child runs on.
    (broker as unknown as { markSurvivor(t: unknown): void }).markSurvivor(term);
    expect(broker.survivingTerminalCount).toBe(1);
    proc.emit('error', new Error('kill EPERM'));
    await sleep(5);
    expect(broker.survivingTerminalCount).toBe(1);
    proc.exitCode = 0;
    proc.emit('exit', 0, null);
    await broker.whenNoSurvivingTerminals();
    expect(broker.survivingTerminalCount).toBe(0);
  });

  // Real process: Windows only (a POSIX temp root has no distro, so it cannot be spawned there).
  test.skipIf(process.platform !== 'win32')(
    'a terminal that really started is killed by disposeAll',
    async () => {
      const root = tempDir('usagii-pr6-term-dispose-');
      const broker = new WorktreeBroker({
        worktreeRoot: root,
        authorizeMutation: async () => true,
      });
      const { terminalId } = await broker.terminalCreate({
        command: process.execPath,
        args: ['-e', "process.stdout.write('ready\\n'); setInterval(() => {}, 1000)"],
      });
      // Readiness: the child actually started (a failed spawn never prints).
      for (let i = 0; i < 200 && !broker.terminalOutput(terminalId).output.includes('ready'); i++) {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(broker.terminalOutput(terminalId).output).toContain('ready');
      expect(broker.terminalOutput(terminalId).exitStatus).toBeNull();
      const exited = broker.terminalWaitForExit(terminalId);
      await broker.disposeAll();
      const status = await exited;
      // Killed (non-zero code or a signal), not a spawn error (-1) or a clean exit.
      expect(status.exitCode === -1).toBe(false);
      expect(status.exitCode !== 0 || status.signal !== null).toBe(true);
      expect(() => broker.terminalOutput(terminalId)).toThrow();
    },
  );

  test('disposeAll kills a started terminal on every platform (fake process, injected fs)', async () => {
    const killed: string[] = [];
    const fakeSpawn = (() => {
      const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
      const stream = (): EventEmitter => Object.assign(new EventEmitter(), { destroy() {} });
      Object.assign(child, {
        pid: undefined,
        exitCode: null,
        stdin: null,
        stdout: stream(),
        stderr: stream(),
        kill: (signal: string) => {
          killed.push(signal);
          setTimeout(() => child.emit('exit', null, signal), 0);
          return true;
        },
      });
      setTimeout(() => (child.stdout as EventEmitter).emit('data', Buffer.from('ready\n')), 0);
      return child;
    }) as unknown as typeof import('node:child_process').spawn;
    const broker = new WorktreeBroker({
      worktreeRoot: 'C:\\repo',
      authorizeMutation: async () => true,
      spawnImpl: fakeSpawn,
      fs: {
        realpathSync: () => 'C:\\repo',
        existsSync: () => true,
        statSync: () => ({ size: 0 }),
        readFileSync: () => '',
        writeFileSync: () => undefined,
        mkdirSync: () => undefined,
      },
    });
    const { terminalId } = await broker.terminalCreate({ command: 'node', args: ['serve.js'] });
    for (let i = 0; i < 50 && !broker.terminalOutput(terminalId).output.includes('ready'); i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(broker.terminalOutput(terminalId).output).toContain('ready');
    const exited = broker.terminalWaitForExit(terminalId);
    await broker.disposeAll();
    expect(await exited).toEqual({ exitCode: null, signal: 'SIGKILL' });
    expect(killed).toEqual(['SIGKILL']);
    expect(() => broker.terminalOutput(terminalId)).toThrow();
  });

  describe('WSL terminal teardown sweeps', () => {
    const WSL_ROOT = '\\\\wsl.localhost\\Ubuntu\\home\\u\\repo';

    function wslBroker(runWsl: (args: readonly string[]) => Promise<boolean>, delays: number[]) {
      const spawned: { command: string; args: string[]; env: Record<string, string> }[] = [];
      const fakeSpawn = ((
        command: string,
        args: string[],
        opts: { env: Record<string, string> },
      ) => {
        const proc = new EventEmitter() as EventEmitter & {
          pid: undefined;
          exitCode: number | null;
          signalCode: string | null;
          stdout: null;
          stderr: null;
          kill: () => boolean;
        };
        proc.pid = undefined;
        proc.exitCode = null;
        proc.signalCode = null;
        proc.stdout = null;
        proc.stderr = null;
        // The `wsl.exe` host exits at once on kill; its Linux children are not visible here.
        proc.kill = () => {
          setTimeout(() => {
            proc.exitCode = 137;
            proc.emit('exit', 137, null);
          }, 1);
          return true;
        };
        spawned.push({ command, args, env: opts.env });
        return proc;
      }) as unknown as typeof import('node:child_process').spawn;
      const broker = new WorktreeBroker({
        worktreeRoot: WSL_ROOT,
        authorizeMutation: async () => true,
        baseEnv: { PATH: 'x', WSLENV: 'FOO/u' },
        fs: {
          realpathSync: (p) => p,
          existsSync: () => true,
          statSync: () => ({ size: 0 }),
          readFileSync: () => '',
          writeFileSync: () => {},
          mkdirSync: () => {},
        },
        spawnImpl: fakeSpawn,
        runWsl,
        wslSweepRetryDelaysMs: delays,
      });
      return { broker, spawned };
    }

    test('a WSL terminal is tagged and stays a survivor until a post-exit Linux sweep succeeds', async () => {
      const sweeps: (readonly string[])[] = [];
      let sweepResult = false;
      const { broker, spawned } = wslBroker(
        async (args) => {
          sweeps.push(args);
          return sweepResult;
        },
        [20],
      );
      const { terminalId } = await broker.terminalCreate({ command: 'npm', args: ['test'] });
      expect(spawned[0]?.command).toBe('wsl.exe');
      const token = spawned[0]?.env.USAGII_AUTO_VERIFY_RUN_ID ?? '';
      expect(token.startsWith('usagii-term-')).toBe(true);
      expect(spawned[0]?.env.WSLENV).toBe('FOO/u:USAGII_AUTO_VERIFY_RUN_ID');

      await broker.terminalKill(terminalId);
      // The host exited, but the first Linux sweep could not confirm the tagged children gone.
      expect(sweeps).toHaveLength(1);
      expect(sweeps[0]).toEqual(expect.arrayContaining(['-d', 'Ubuntu', '--exec', 'sh', '-c']));
      expect(sweeps[0]?.at(-1)).toContain(token);
      expect(broker.survivingTerminalCount).toBe(1);
      sweepResult = true;
      await broker.whenNoSurvivingTerminals();
      expect(sweeps).toHaveLength(2);
      expect(broker.survivingTerminalCount).toBe(0);
    });

    test('when every sweep fails the terminal stays a survivor', async () => {
      const { broker } = wslBroker(async () => false, [1, 1]);
      const { terminalId } = await broker.terminalCreate({ command: 'npm', args: ['test'] });
      await broker.terminalRelease(terminalId);
      await sleep(30);
      expect(broker.survivingTerminalCount).toBe(1);
    });
  });
});

describe('isAmbiguousTerminalArgv', () => {
  test('flags executables and plain-program arguments whose boundaries joining loses', () => {
    expect(isAmbiguousTerminalArgv('npm', ['test'])).toBe(false);
    expect(isAmbiguousTerminalArgv('npm test', [])).toBe(true);
    expect(isAmbiguousTerminalArgv('', ['x'])).toBe(true);
    expect(isAmbiguousTerminalArgv('git', ['commit -m', 'x'])).toBe(true);
    expect(isAmbiguousTerminalArgv('git', ['log', ''])).toBe(true);
    expect(isAmbiguousTerminalArgv('git', ['"a'])).toBe(true);
    // `sh -c <script>` with a single script argument keeps its meaning when joined.
    expect(isAmbiguousTerminalArgv('bash', ['-c', 'npm test'])).toBe(false);
    // cmd re-parses a command line the launch quoted with `\"` escapes it does not understand:
    // never exempt.
    expect(isAmbiguousTerminalArgv('C:\\Windows\\System32\\cmd.exe', ['/c', 'npm test'])).toBe(
      true,
    );
  });

  test('a shell payload carrying CR / LF stays opaque: joining would erase its command separators', () => {
    expect(isAmbiguousTerminalArgv('sh', ['-c', 'echo OK\nrm -f victim'])).toBe(true);
    expect(isAmbiguousTerminalArgv('bash', ['-lc', 'echo OK\rrm -f victim'])).toBe(true);
    expect(isAmbiguousTerminalArgv('cmd.exe', ['/c', 'echo OK\r\ndel victim'])).toBe(true);
    expect(isAmbiguousTerminalArgv('sh', ['-c', 'echo OK'])).toBe(false);
  });

  test('a POSIX shell is provable only as `[-flags] -c <one script>`', () => {
    expect(isAmbiguousTerminalArgv('sh', ['-c', 'echo OK'])).toBe(false);
    expect(isAmbiguousTerminalArgv('/bin/bash', ['-l', '-c', 'npm test'])).toBe(false);
    expect(isAmbiguousTerminalArgv('bash', ['-lc', 'npm test'])).toBe(false);
    // Arguments after the script are positional parameters, not command source.
    expect(isAmbiguousTerminalArgv('sh', ['-c', 'ls', 'extra'])).toBe(true);
    expect(isAmbiguousTerminalArgv('sh', ['-c', 'ls "$0"', 'x'])).toBe(true);
    expect(isAmbiguousTerminalArgv('bash', ['-c', 'npm test', 'rm -rf victim'])).toBe(true);
    // No `-c`, an option with a value, or `--`: the command source cannot be established.
    expect(isAmbiguousTerminalArgv('sh', ['script.sh'])).toBe(true);
    expect(isAmbiguousTerminalArgv('bash', ['-o', 'pipefail', '-c', 'ls'])).toBe(true);
    expect(isAmbiguousTerminalArgv('bash', ['-c', '--', 'ls'])).toBe(true);
    // A leading quote is stripped by rule matching.
    expect(isAmbiguousTerminalArgv('sh', ['-c', "'a' && rm 'b'"], { nativeWindows: false })).toBe(
      true,
    );
  });

  test('on native Windows a POSIX shell script with quotes, escapes or globs is opaque', () => {
    expect(isAmbiguousTerminalArgv('bash.exe', ['-c', 'git commit -m "x"'])).toBe(true);
    expect(isAmbiguousTerminalArgv('bash.exe', ['-c', 'rm *.tmp'])).toBe(true);
    expect(
      isAmbiguousTerminalArgv('bash', ['-c', 'git commit -m "x"'], { nativeWindows: false }),
    ).toBe(false);
  });

  test('cmd never gets an exemption for boundary-unsafe arguments', () => {
    expect(isAmbiguousTerminalArgv('cmd.exe', ['/c', 'npm test'])).toBe(true);
    expect(isAmbiguousTerminalArgv('cmd', ['/c', 'echo "a & b"'])).toBe(true);
    expect(isAmbiguousTerminalArgv('cmd', ['/c', 'npm', 'test'])).toBe(false);
  });

  test('PowerShell joins the words after -Command; quotes and unsafe options stay opaque', () => {
    expect(isAmbiguousTerminalArgv('pwsh', ['-NoProfile', '-Command', 'npm test'])).toBe(false);
    expect(isAmbiguousTerminalArgv('pwsh', ['-c', 'Write-Output "hi"'])).toBe(true);
    expect(isAmbiguousTerminalArgv('pwsh', ['-WorkingDirectory', 'C:\\a b', '-c', 'ls'])).toBe(
      true,
    );
    expect(isAmbiguousTerminalArgv('powershell.exe', ['-File', 'x y.ps1'])).toBe(true);
    expect(isAmbiguousTerminalArgv('pwsh', ['-Command', '-'])).toBe(true);
  });

  test('wsl checks its inner argv as a Linux argv', () => {
    expect(isAmbiguousTerminalArgv('wsl.exe', ['-e', 'sh', '-c', 'ls', 'extra'])).toBe(true);
    expect(isAmbiguousTerminalArgv('wsl', ['-d', 'Ubuntu', '--', 'npm', 'test'])).toBe(false);
    expect(isAmbiguousTerminalArgv('wsl', ['-e', 'sh', '-c', 'ls'])).toBe(false);
    expect(isAmbiguousTerminalArgv('wsl', ['--unknown', 'x'])).toBe(true);
  });
});

describe('approval list items and thread grants', () => {
  const record = {
    requestId: 'apr-0fa71f82-1b0a-4ea8-a779-c6451b95dac8',
    threadId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    turnId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    sessionId: 's',
    toolCallId: 'toolu_1',
    toolKey: 'execute:x',
    toolKind: 'execute',
  };

  test('a long command stays complete, and nothing can exceed the list limits', () => {
    const command = `echo "${'long '.repeat(200)}"`;
    const item = toPendingApprovalItem({ ...record, title: command });
    expect(item.title).toBe(command);
    expect(pendingApprovalItemSchema.safeParse(item).success).toBe(true);
    const huge = toPendingApprovalItem({
      ...record,
      title: 'é'.repeat(9000),
      toolKey: 'k'.repeat(500),
      toolCallId: 'c'.repeat(500),
    });
    expect(pendingApprovalItemSchema.safeParse(huge).success).toBe(true);
    expect(huge.title.endsWith('é…')).toBe(true);
  });

  test('allowing a command in the thread covers that exact command only', () => {
    const key = (command: string, title = command) =>
      approvalToolKey({ title, rawInput: { command } }, 'execute', title);
    const start = 'cd "C:/a rather long project folder/app" && echo ';
    expect(key(`${start}hi`)).not.toBe(key(`${start}hi && rm -rf .`));
    expect(key(`${start}hi`)).toBe(key(`${start}hi`));
    // Same readable text once the paths are hidden, different folders.
    expect(key('rm -rf C:/one', 'rm -rf C:[path]')).not.toBe(
      key('rm -rf C:/two', 'rm -rf C:[path]'),
    );
    expect(key('git push')).toBe('execute:git push');
    expect(approvalToolKey(undefined, 'edit', 'Edit file')).toBe('edit:Edit file');
    // Under any name for it, several at once, or a kind that doesn't say it runs something.
    const named = (kind: string, rawInput: object) =>
      approvalToolKey({ title: 'Run tests', kind, rawInput }, kind, 'Run tests');
    for (const kind of ['execute', 'other', 'read', 'search', 'edit', 'fetch', 'think']) {
      expect(named(kind, { cmd: 'npm test' })).not.toBe(named(kind, { cmd: 'rm -rf src' }));
      expect(named(kind, { command: 'ls', cmd: 'a' })).not.toBe(
        named(kind, { command: 'ls', cmd: 'b' }),
      );
    }
    const list = { command: 'echo safe', cmd: 'rm -rf build' };
    expect(named('execute', list)).not.toBe(
      named('execute', { command: JSON.stringify(Object.entries(list)) }),
    );
    expect(named('execute', { command: ['ls', '-l'] })).not.toBe(
      named('execute', { command: '["ls","-l"]' }),
    );
    // A tool's own name stands for the tool, whatever it is given.
    const own = (query: string) =>
      approvalToolKey(
        { title: 'mcp__x__run', kind: 'other', rawInput: { command: query } },
        'other',
        'mcp__x__run',
      );
    expect(own('a')).toBe(own('b'));
  });
});
