import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import type { ChildProcess, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { WorktreeBroker } from '../src/acp/worktree-broker';
import { createDirectStoreCacheBackend, LocalCache } from '../src/cache/local-cache';
import { AstWorkingSetLedger } from '../src/context/ast-ledger';
import { BackgroundCompactor } from '../src/context/background-compactor';
import { HandoffCompiler } from '../src/context/handoff-compiler';
import { HarnessPool } from '../src/context/harness-pool';
import { TokenCounter } from '../src/context/tokenizer';
import { createContextStore } from '../src/db/context-store';
import {
  createEphemeralArtifactStore,
  EPHEMERAL_ARTIFACT_TTL_MS,
} from '../src/db/ephemeral-artifact-store';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { createThreadOpsStore } from '../src/db/thread-ops-store';
import { createTurnStore } from '../src/db/turn-store';
import type { SqliteWorkerClient } from '../src/db/worker-client';
import { ProviderKeyStore } from '../src/providers/key-store';
import {
  ARTIFACT_SPILL_TOKEN_THRESHOLD,
  EphemeralArtifactRegistry,
  maybeSpillToolOutput,
  SEARCH_ARTIFACT_MAX_TOKENS,
  SEARCH_ARTIFACT_TOOL_NAME,
  searchArtifact,
  spillWebFetchOutput,
} from '../src/tools/artifact-spiller';
import { collapsePassingCheckOutput } from '../src/tools/output-collapser';

function openMigratedMemoryDb(): Database {
  const db = new Database(':memory:');
  runMigrations(db, MIGRATIONS);
  return db;
}

function makeLargeLines(count: number, markerLine?: { index: number; text: string }): string {
  const lines: string[] = [];
  for (let i = 1; i <= count; i++) {
    if (markerLine && i === markerLine.index) {
      lines.push(markerLine.text);
    } else {
      lines.push(
        `line-${String(i).padStart(4, '0')}: compiler diagnostic verbose trace payload alpha beta gamma delta epsilon zeta eta theta`,
      );
    }
  }
  return lines.join('\n');
}

describe('ephemeral tool artifact spilling & search_artifact', () => {
  test('payloads <= 3,000 tokens pass through untouched (ANSI stripped) without SQLite writes', () => {
    const db = openMigratedMemoryDb();
    try {
      const store = createEphemeralArtifactStore(db);
      const raw = '\x1b[32mhello\x1b[0m\nworld\n\x1b[31mdone\x1b[0m';
      const result = maybeSpillToolOutput({
        store,
        threadId: 'thread-small',
        toolName: 'terminal_exec',
        rawText: raw,
        exitCode: 0,
      });

      expect(result.spilled).toBe(false);
      expect(result.artifactId).toBeUndefined();
      expect(result.output).toBe('hello\nworld\ndone');
      expect(result.totalTokens).toBeLessThanOrEqual(ARTIFACT_SPILL_TOKEN_THRESHOLD);
      expect(store.countForThread('thread-small')).toBe(0);
    } finally {
      db.close();
    }
  });

  test('passing bun test (exitCode === 0) collapses to a 1-line receipt before spill check', () => {
    const db = openMigratedMemoryDb();
    try {
      const store = createEphemeralArtifactStore(db);
      const verbosePassingTests = `${makeLargeLines(320)}\n 42 pass\n 0 fail\nRan 42 tests across 4 files. [120.00ms]`;
      const counter = new TokenCounter();
      expect(counter.countTokens(verbosePassingTests)).toBeGreaterThan(
        ARTIFACT_SPILL_TOKEN_THRESHOLD,
      );

      // Pipeline order: collapsePassingCheckOutput FIRST, then maybeSpillToolOutput.
      const collapsed = collapsePassingCheckOutput({
        command: 'bun',
        args: ['test'],
        exitCode: 0,
        output: verbosePassingTests,
      });
      expect(collapsed.collapsed).toBe(true);

      const spilled = maybeSpillToolOutput({
        store,
        threadId: 'thread-passing-test',
        toolName: 'terminal_exec',
        rawText: collapsed.output,
        exitCode: 0,
      });
      expect(spilled.spilled).toBe(false);
      expect(spilled.output).toContain('[check passed (exit 0): bun test');
      expect(spilled.output).toContain('42 pass');
      expect(store.countForThread('thread-passing-test')).toBe(0);
    } finally {
      db.close();
    }
  });

  test('payloads > 3,000 tokens spill to FTS5 with top 15 lines (and bottom 10 lines on non-zero exit)', () => {
    const db = openMigratedMemoryDb();
    try {
      const store = createEphemeralArtifactStore(db);
      const bigOutput = makeLargeLines(300, {
        index: 150,
        text: 'FATAL_NEEDLE: NullPointerException in PaymentGatewayRouter at line 150',
      });

      // Exit code 0 (non-check command, e.g. curl): top 15 lines only, no bottom 10 lines.
      const okSpill = maybeSpillToolOutput({
        store,
        threadId: 'thread-spill',
        toolName: 'terminal_exec',
        rawText: bigOutput,
        exitCode: 0,
      });
      expect(okSpill.spilled).toBe(true);
      expect(okSpill.artifactId).toBeTruthy();
      expect(okSpill.totalTokens).toBeGreaterThan(ARTIFACT_SPILL_TOKEN_THRESHOLD);
      expect(okSpill.totalLines).toBe(300);
      expect(okSpill.output).toContain('line-0001:');
      expect(okSpill.output).toContain('line-0015:');
      expect(okSpill.output).not.toContain('line-0016:');
      expect(okSpill.output).not.toContain('line-0300:');
      expect(okSpill.output).toContain(
        `[Output spilled to ephemeral artifact ${okSpill.artifactId} (${okSpill.totalTokens} tokens, 300 lines). Call search_artifact(artifactId, query) to inspect specific sections.]`,
      );

      // Non-zero exit code: top 15 lines + omitted marker + bottom 10 lines.
      const failSpill = maybeSpillToolOutput({
        store,
        threadId: 'thread-spill',
        toolName: 'terminal_exec',
        rawText: bigOutput,
        exitCode: 1,
      });
      expect(failSpill.spilled).toBe(true);
      expect(failSpill.artifactId).toBeTruthy();
      expect(failSpill.output).toContain('line-0001:');
      expect(failSpill.output).toContain('line-0015:');
      expect(failSpill.output).toContain('... (275 lines omitted) ...');
      expect(failSpill.output).toContain('line-0291:');
      expect(failSpill.output).toContain('line-0300:');
      expect(failSpill.output).not.toContain('line-0150:');

      // Web-fetch spill wrapper works identically.
      const webSpill = spillWebFetchOutput({
        store,
        threadId: 'thread-spill',
        url: 'https://example.com/docs',
        status: 200,
        rawText: bigOutput,
      });
      expect(webSpill.spilled).toBe(true);
      expect(webSpill.output).toContain('[web_fetch 200 https://example.com/docs]');
      expect(webSpill.output).toContain('Call search_artifact(artifactId, query)');
    } finally {
      db.close();
    }
  });

  test('search_artifact returns relevant FTS5 matches strictly bounded to <= 800 tokens', () => {
    const db = openMigratedMemoryDb();
    try {
      const counter = new TokenCounter();
      // Create an artifact with many matching occurrences so token cap is exercised.
      const lines: string[] = [];
      for (let i = 1; i <= 320; i++) {
        if (i % 10 === 0) {
          lines.push(
            `error-block-${i}: PostgreSQL deadlock detected in migration_worker_pool shard_${i} retrying transaction batch_commit_alpha`,
          );
        } else {
          lines.push(
            `info-line-${i}: steady background telemetry heartbeat metric counter nominal status green`,
          );
        }
      }
      const spilled = maybeSpillToolOutput({
        db,
        threadId: 'thread-search',
        toolName: 'terminal_exec',
        rawText: lines.join('\n'),
        exitCode: 1,
      });
      expect(spilled.spilled).toBe(true);
      const artifactId = spilled.artifactId ?? '';
      expect(artifactId.length).toBeGreaterThan(0);

      const res = searchArtifact({
        db,
        artifactId,
        threadId: 'thread-search',
        query: 'PostgreSQL deadlock migration',
        maxTokens: 2_000, // Caller asks for >800; must be clamped to <= 800.
      });

      expect(res.ok).toBe(true);
      expect(res.matches.length).toBeGreaterThan(0);
      expect(res.content).toContain('PostgreSQL deadlock');
      expect(res.tokens).toBeLessThanOrEqual(SEARCH_ARTIFACT_MAX_TOKENS);
      expect(counter.countTokens(res.content)).toBeLessThanOrEqual(SEARCH_ARTIFACT_MAX_TOKENS);

      // Cross-thread isolation: another thread cannot read this artifact.
      const crossThread = searchArtifact({
        db,
        artifactId,
        threadId: 'thread-other',
        query: 'PostgreSQL deadlock',
      });
      expect(crossThread.ok).toBe(false);
      expect(crossThread.error).toBe('artifact_not_found');
    } finally {
      db.close();
    }
  });

  test('EphemeralArtifactRegistry keeps idle threads at 0 schema tokens and activates on spill', () => {
    const registry = new EphemeralArtifactRegistry();
    expect(registry.getToolSchemasForThread('t-idle', [])).toEqual([]);

    registry.markArtifactSpilled('t-idle');
    const tools = registry.getToolSchemasForThread('t-idle', []);
    expect(tools.map((t) => t.function.name)).toEqual([SEARCH_ARTIFACT_TOOL_NAME]);

    const orderedBase = [
      {
        type: 'function' as const,
        function: { name: 'zeta_tool', description: 'z', parameters: {} },
      },
      {
        type: 'function' as const,
        function: { name: 'alpha_tool', description: 'a', parameters: {} },
      },
    ];
    expect(
      registry.getToolSchemasForThread('t-idle', orderedBase).map((t) => t.function.name),
    ).toEqual(['zeta_tool', 'alpha_tool', SEARCH_ARTIFACT_TOOL_NAME]);

    registry.clearThread('t-idle');
    expect(registry.getToolSchemasForThread('t-idle', [])).toEqual([]);
  });

  test('thread deletion, BackgroundCompactor compaction cut, and 24h TTL purge ephemeral artifacts', async () => {
    const db = openMigratedMemoryDb();
    try {
      let nowMs = 1_700_000_000_000;
      const nowFn = () => nowMs;
      const store = createEphemeralArtifactStore(db, nowFn);
      const turnStore = createTurnStore(db, nowFn);
      const threadOps = createThreadOpsStore(db, nowFn);
      const contextStore = createContextStore(db, nowFn);

      // 1. Thread deletion purges ephemeral artifacts + FTS5 entries.
      const created = await turnStore.createThread({
        principalId: 'local-owner',
        title: 'Disposable Thread',
        commandId: 'cmd-create-1',
      });
      const big = makeLargeLines(300);
      const spilledDelete = maybeSpillToolOutput({
        store,
        threadId: created.threadId,
        toolName: 'terminal_exec',
        rawText: big,
        exitCode: 1,
      });
      expect(spilledDelete.spilled).toBe(true);
      expect(store.countForThread(created.threadId)).toBe(1);

      threadOps.deleteThread({
        principalId: 'local-owner',
        threadId: created.threadId,
        commandId: 'cmd-delete-1',
      });
      expect(store.countForThread(created.threadId)).toBe(0);
      const ftsRemainingAfterDelete = db
        .query<{ cnt: number }, [string]>(
          'SELECT COUNT(*) AS cnt FROM ephemeral_tool_artifacts_fts WHERE thread_id = ?1',
        )
        .get(created.threadId);
      expect(ftsRemainingAfterDelete?.cnt ?? 0).toBe(0);

      // 2. 24h TTL expiration purges old artifacts while retaining fresh ones.
      const oldSpill = maybeSpillToolOutput({
        store,
        threadId: 'thread-ttl',
        toolName: 'web_fetch',
        rawText: big,
      });
      expect(oldSpill.spilled).toBe(true);
      nowMs += EPHEMERAL_ARTIFACT_TTL_MS + 60_000;
      const freshSpill = maybeSpillToolOutput({
        store,
        threadId: 'thread-ttl',
        toolName: 'web_fetch',
        rawText: big,
      });
      expect(freshSpill.spilled).toBe(true);

      const purgedExpired = store.purgeExpired({ optimize: true });
      expect(purgedExpired).toBe(1);
      expect(store.getArtifact({ artifactId: oldSpill.artifactId ?? '' })).toBeNull();
      expect(store.getArtifact({ artifactId: freshSpill.artifactId ?? '' })).not.toBeNull();

      // 3. BackgroundCompactor compaction cut purges thread artifacts via worker.contextOp.
      const compactedThread = await turnStore.createThread({
        principalId: 'local-owner',
        title: 'Compacted Thread',
        commandId: 'cmd-create-compact',
      });
      const compactedThreadId = compactedThread.threadId;
      const compactSpill = maybeSpillToolOutput({
        store,
        threadId: compactedThreadId,
        toolName: 'terminal_exec',
        rawText: big,
        exitCode: 1,
      });
      expect(compactSpill.spilled).toBe(true);
      expect(store.countForThread(compactedThreadId)).toBe(1);

      const fakeWorker = {
        contextOp: async (method: string, input?: unknown) =>
          (contextStore as unknown as Record<string, (arg: unknown) => unknown>)[method]?.(input),
        providerOp: async () => [],
      } as unknown as SqliteWorkerClient;

      const tokenCounter = new TokenCounter();
      const localCache = new LocalCache({
        backend: createDirectStoreCacheBackend(contextStore),
      });
      const astLedger = new AstWorkingSetLedger({ cache: localCache, tokenCounter });
      const harnessPool = new HarnessPool({ maxWarm: 1 });
      const handoffCompiler = new HandoffCompiler({
        astLedger,
        localCache,
        tokenCounter,
        harnessPool,
      });

      const compactor = new BackgroundCompactor({
        worker: fakeWorker,
        keyStore: new ProviderKeyStore(),
        localCache,
        tokenCounter,
        astLedger,
        handoffCompiler,
        readThreadRows: async () => [
          {
            seq: '1',
            turnId: 'turn-1',
            kind: 'user.message',
            presetId: 'builder',
            payloadJson: JSON.stringify({ prompt: 'Run full build and inspect logs' }),
            createdAt: nowMs,
          },
          {
            seq: '2',
            turnId: 'turn-1',
            kind: 'assistant.text',
            presetId: 'builder',
            payloadJson: JSON.stringify({ text: 'Completed build and analyzed logs.' }),
            createdAt: nowMs + 1,
          },
          {
            seq: '3',
            turnId: 'turn-2',
            kind: 'user.message',
            presetId: 'builder',
            payloadJson: JSON.stringify({ prompt: 'Check failing lint rules' }),
            createdAt: nowMs + 2,
          },
          {
            seq: '4',
            turnId: 'turn-2',
            kind: 'assistant.text',
            presetId: 'builder',
            payloadJson: JSON.stringify({ text: 'Fixed lint rules across engine.' }),
            createdAt: nowMs + 3,
          },
          {
            seq: '5',
            turnId: 'turn-3',
            kind: 'user.message',
            presetId: 'builder',
            payloadJson: JSON.stringify({ prompt: 'Verify migration tests' }),
            createdAt: nowMs + 4,
          },
          {
            seq: '6',
            turnId: 'turn-3',
            kind: 'assistant.text',
            presetId: 'builder',
            payloadJson: JSON.stringify({ text: 'All migration tests pass.' }),
            createdAt: nowMs + 5,
          },
          {
            seq: '7',
            turnId: 'turn-4',
            kind: 'user.message',
            presetId: 'builder',
            payloadJson: JSON.stringify({ prompt: 'Summarize final state' }),
            createdAt: nowMs + 6,
          },
          {
            seq: '8',
            turnId: 'turn-4',
            kind: 'assistant.text',
            presetId: 'builder',
            payloadJson: JSON.stringify({ text: 'Everything is verified and ready.' }),
            createdAt: nowMs + 7,
          },
          {
            seq: '9',
            turnId: 'turn-5',
            kind: 'user.message',
            presetId: 'builder',
            payloadJson: JSON.stringify({ prompt: 'Run final check' }),
            createdAt: nowMs + 8,
          },
          {
            seq: '10',
            turnId: 'turn-5',
            kind: 'assistant.text',
            presetId: 'builder',
            payloadJson: JSON.stringify({ text: 'Final check passed.' }),
            createdAt: nowMs + 9,
          },
        ],
        getWorktreeRoot: async () => undefined,
      });

      const outcome = await compactor.compactNow(compactedThreadId);
      expect(outcome.compacted).toBe(true);
      expect(store.countForThread(compactedThreadId)).toBe(0);
    } finally {
      db.close();
    }
  });

  test('WorktreeBroker.terminalOutput spills oversized non-zero output after passing-check collapse', async () => {
    const db = openMigratedMemoryDb();
    try {
      const store = createEphemeralArtifactStore(db);
      const spilledIds: string[] = [];
      const bigFailOutput = makeLargeLines(320);

      const fakeSpawnImpl = (() => {
        const proc = new EventEmitter() as ChildProcess;
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        (proc as unknown as { stdout: PassThrough }).stdout = stdout;
        (proc as unknown as { stderr: PassThrough }).stderr = stderr;
        (proc as unknown as { kill: () => boolean }).kill = () => true;
        setTimeout(() => {
          stdout.end(bigFailOutput);
          stderr.end();
          (proc as unknown as { exitCode: number | null }).exitCode = 1;
          proc.emit('exit', 1, null);
          proc.emit('close', 1, null);
        }, 5);
        return proc;
      }) as unknown as typeof spawn;

      const wslRoot = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo';
      const broker = new WorktreeBroker({
        worktreeRoot: wslRoot,
        authorizeMutation: async () => true,
        spawnImpl: fakeSpawnImpl,
        runWsl: async () => true,
        fs: {
          realpathSync: () => wslRoot,
          existsSync: () => true,
          statSync: () => ({ size: 0 }),
          readFileSync: () => '',
          writeFileSync: () => {},
          mkdirSync: () => {},
        } as unknown as NonNullable<ConstructorParameters<typeof WorktreeBroker>[0]['fs']>,
        sessionKey: 'thread-broker',
        collapsePassingChecks: true,
        artifactStore: store,
        onArtifactSpilled: (rec) => spilledIds.push(rec.artifactId),
      });

      const { terminalId } = await broker.terminalCreate({
        command: 'bun',
        args: ['test'],
      });
      await broker.terminalWaitForExit(terminalId);
      const out = broker.terminalOutput(terminalId);
      expect(out.exitStatus?.exitCode).toBe(1);
      expect(spilledIds.length).toBe(1);
      expect(out.output).toContain('line-0001:');
      expect(out.output).toContain('line-0015:');
      expect(out.output).toContain('line-0320:');
      expect(out.output).toContain(`Output spilled to ephemeral artifact ${spilledIds[0]}`);
      // ACP agents poll `terminal/output` again after exit: the same text reuses the artifact.
      const again = broker.terminalOutput(terminalId);
      expect(again.output).toBe(out.output);
      expect(spilledIds.length).toBe(1);
      expect(store.countForThread('thread-broker')).toBe(1);
      await broker.disposeAll();
    } finally {
      db.close();
    }
  });

  test('ContextSettings toggles can disable auto-spill and background compaction', async () => {
    const db = openMigratedMemoryDb();
    try {
      const contextStore = createContextStore(db);
      const big = makeLargeLines(320);

      // Turning autoSpillToolOutputs off keeps full output inline without SQLite writes.
      const updated = contextStore.updateContextSettings({
        ...contextStore.getContextSettings(),
        autoSpillToolOutputs: false,
        backgroundCompactionEnabled: false,
        collapsePassingChecks: false,
      });
      expect(updated.autoSpillToolOutputs).toBe(false);
      expect(updated.backgroundCompactionEnabled).toBe(false);
      expect(updated.collapsePassingChecks).toBe(false);

      const noSpill = contextStore.spillToolOutput({
        threadId: 'thread-no-spill',
        toolName: 'terminal_exec',
        rawText: big,
        exitCode: 1,
      });
      expect(noSpill.spilled).toBe(false);
      expect(noSpill.artifactId).toBeUndefined();
      expect(noSpill.output).toContain('line-0320:');
      expect(createEphemeralArtifactStore(db).countForThread('thread-no-spill')).toBe(0);

      // Turning backgroundCompactionEnabled off skips BackgroundCompactor.maybeCompact.
      const fakeWorker = {
        contextOp: async (method: string, input?: unknown) =>
          (contextStore as unknown as Record<string, (arg: unknown) => unknown>)[method]?.(input),
        providerOp: async () => [],
      } as unknown as SqliteWorkerClient;
      const tokenCounter = new TokenCounter();
      const localCache = new LocalCache({
        backend: createDirectStoreCacheBackend(contextStore),
      });
      const astLedger = new AstWorkingSetLedger({ cache: localCache, tokenCounter });
      const harnessPool = new HarnessPool({ maxWarm: 1 });
      const handoffCompiler = new HandoffCompiler({
        astLedger,
        localCache,
        tokenCounter,
        harnessPool,
      });
      const compactor = new BackgroundCompactor({
        worker: fakeWorker,
        keyStore: new ProviderKeyStore(),
        localCache,
        tokenCounter,
        astLedger,
        handoffCompiler,
        readThreadRows: async () => [],
        getWorktreeRoot: async () => undefined,
      });

      const outcome = await compactor.maybeCompact('thread-no-spill', {
        contextTokens: 90_000,
        contextWindow: 100_000,
      });
      expect(outcome.compacted).toBe(false);
      expect(outcome.reason).toBe('disabled');
    } finally {
      db.close();
    }
  });

  test('a live collapsePassingChecks getter applies a settings toggle to an existing broker', async () => {
    const passingOutput = `${'ok '.repeat(50)}\n 12 pass\n 0 fail\nRan 12 tests across 3 files.`;
    const fakeSpawnImpl = (() => {
      const proc = new EventEmitter() as ChildProcess;
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      (proc as unknown as { stdout: PassThrough }).stdout = stdout;
      (proc as unknown as { stderr: PassThrough }).stderr = stderr;
      (proc as unknown as { kill: () => boolean }).kill = () => true;
      setTimeout(() => {
        stdout.end(passingOutput);
        stderr.end();
        (proc as unknown as { exitCode: number | null }).exitCode = 0;
        proc.emit('exit', 0, null);
        proc.emit('close', 0, null);
      }, 5);
      return proc;
    }) as unknown as typeof spawn;
    const wslRoot = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo';
    let collapse = false;
    const broker = new WorktreeBroker({
      worktreeRoot: wslRoot,
      authorizeMutation: async () => true,
      spawnImpl: fakeSpawnImpl,
      runWsl: async () => true,
      fs: {
        realpathSync: () => wslRoot,
        existsSync: () => true,
        statSync: () => ({ size: 0 }),
        readFileSync: () => '',
        writeFileSync: () => {},
        mkdirSync: () => {},
      } as unknown as NonNullable<ConstructorParameters<typeof WorktreeBroker>[0]['fs']>,
      sessionKey: 'thread-toggle',
      collapsePassingChecks: () => collapse,
    });
    try {
      const { terminalId } = await broker.terminalCreate({ command: 'bun', args: ['test'] });
      await broker.terminalWaitForExit(terminalId);
      expect(broker.terminalOutput(terminalId).output).toBe(passingOutput);
      collapse = true;
      const collapsed = broker.terminalOutput(terminalId).output;
      expect(collapsed).not.toBe(passingOutput);
      expect(collapsed.split('\n').length).toBe(1);
    } finally {
      await broker.disposeAll();
    }
  });

  test('ContextStore.spillToolOutput purges expired artifacts on each new spill', () => {
    const db = openMigratedMemoryDb();
    try {
      let nowMs = 1_000_000;
      const context = createContextStore(db, () => nowMs);
      const store = createEphemeralArtifactStore(db, () => nowMs);
      const first = context.spillToolOutput({
        threadId: 'thread-never-compacts',
        toolName: 'terminal_exec',
        rawText: makeLargeLines(300),
      });
      expect(first.spilled).toBe(true);
      nowMs += EPHEMERAL_ARTIFACT_TTL_MS + 60_000;
      const second = context.spillToolOutput({
        threadId: 'thread-other',
        toolName: 'terminal_exec',
        rawText: makeLargeLines(310),
      });
      expect(second.spilled).toBe(true);
      expect(store.getArtifact({ artifactId: first.artifactId ?? '' })).toBeNull();
      expect(store.getArtifact({ artifactId: second.artifactId ?? '' })).not.toBeNull();
    } finally {
      db.close();
    }
  });

  test('cleanupOnCompaction with beforeCreatedAt preserves artifacts from kept recent turns', () => {
    const db = openMigratedMemoryDb();
    try {
      const nowMs = 2_000_000;
      const store = createEphemeralArtifactStore(db, () => nowMs);
      const oldArtifact = store.saveArtifact({
        threadId: 'thread-cutoff',
        toolName: 'terminal_exec',
        fullText: 'old spilled output',
        tokenCount: 4_000,
        createdAt: 1_000_000,
      });
      const recentArtifact = store.saveArtifact({
        threadId: 'thread-cutoff',
        toolName: 'terminal_exec',
        fullText: 'recent spilled output',
        tokenCount: 4_000,
        createdAt: 1_500_000,
      });
      const res = store.cleanupOnCompaction({
        threadId: 'thread-cutoff',
        beforeCreatedAt: 1_200_000,
      });
      expect(res.purgedThread).toBe(1);
      expect(store.getArtifact({ artifactId: oldArtifact.artifactId })).toBeNull();
      expect(store.getArtifact({ artifactId: recentArtifact.artifactId })).not.toBeNull();
    } finally {
      db.close();
    }
  });

  test('searchArtifact returns artifact_not_found when source tool event has block_recall exclusion', async () => {
    const db = openMigratedMemoryDb();
    try {
      const turnStore = createTurnStore(db, Date.now);
      const { threadId } = await turnStore.createThread({
        principalId: 'local-owner',
        title: 'Blocked Recall Thread',
        commandId: 'cmd-block-recall',
      });
      const started = await turnStore.startTurn({
        principalId: 'local-owner',
        threadId,
        prompt: 'run checks',
        presetId: 'builder',
        route: 'acp',
        commandId: 'cmd-block-turn',
      });
      const turnId = started.turnId;
      const eventId = 'ev-tool-1';
      const spilled = maybeSpillToolOutput({
        db,
        threadId,
        turnId,
        toolName: 'terminal_exec',
        rawText: makeLargeLines(300, { index: 100, text: 'secret_deadlock_marker' }),
        exitCode: 1,
      });
      expect(spilled.spilled).toBe(true);
      const artifactId = spilled.artifactId ?? '';
      // Even when tool.call persists no output/artifactId, turn_id links the artifact for block_recall.
      db.run(
        `INSERT INTO event_log (event_id, thread_id, turn_id, thread_rev, kind, actor_id, preset_id, preset_version, idempotency_key, payload_v, payload_json, created_at)
         VALUES (?1, ?2, ?3, COALESCE((SELECT MAX(thread_rev) FROM event_log WHERE thread_id = ?2), 0) + 1, 'tool.call', 'builder', 'builder', 1, 'idem-tool-1', 1, ?4, 1)`,
        [eventId, threadId, turnId, JSON.stringify({ callId: 'c1', title: 'terminal_exec' })],
      );
      expect(searchArtifact({ db, threadId, artifactId, query: 'secret_deadlock_marker' }).ok).toBe(
        true,
      );

      db.run(
        `INSERT INTO context_exclusions (
           id, thread_id, event_id, part_key, state, recall_policy, token_saved_est, created_at
         ) VALUES ('excl-1', ?1, ?2, '', 'active', 'block_recall', 100, 2)`,
        [threadId, eventId],
      );
      const blocked = searchArtifact({ db, threadId, artifactId, query: 'secret_deadlock_marker' });
      expect(blocked.ok).toBe(false);
      expect(blocked.error).toBe('artifact_not_found');

      // The same output in another turn is that turn's own; one of an unknown turn stays blocked.
      const spillAgain = (turn?: string) =>
        maybeSpillToolOutput({
          db,
          threadId,
          ...(turn ? { turnId: turn } : {}),
          toolName: 'terminal_exec',
          rawText: makeLargeLines(300, { index: 100, text: 'secret_deadlock_marker' }),
          exitCode: 1,
        }).artifactId ?? '';
      const find = (id: string) =>
        searchArtifact({ db, threadId, artifactId: id, query: 'secret_deadlock_marker' }).ok;
      expect(spillAgain(turnId)).toBe(artifactId);
      const other = spillAgain('another-turn');
      expect(other).not.toBe(artifactId);
      expect(find(other)).toBe(true);
      const unlinked = spillAgain();
      expect([artifactId, other]).not.toContain(unlinked);
      expect(find(unlinked)).toBe(false);
      db.run('UPDATE context_exclusions SET restored_at = 3');
      expect(find(unlinked)).toBe(true);
    } finally {
      db.close();
    }
  });
});
