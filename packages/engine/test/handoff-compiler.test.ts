import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type McpServerRecord, SemanticSnapshotSchema } from '@usagii/shared';
import type { HandoffSourceRow } from '../src/acp/handoff';
import {
  buildOpenSessionExtras,
  shouldSpillTerminalOutput,
  supportsMcpHttp,
} from '../src/adapters/acp/client-requests';
import { createDirectStoreCacheBackend, LocalCache } from '../src/cache/local-cache';
import { AstWorkingSetLedger } from '../src/context/ast-ledger';
import { BackgroundCompactor } from '../src/context/background-compactor';
import { HandoffCompiler, WARM_DELTA_SUMMARY_MAX_TOKENS } from '../src/context/handoff-compiler';
import { buildHarnessKey, HarnessPool } from '../src/context/harness-pool';
import { gateMcpServersForTurn } from '../src/context/mcp-gate';
import { SemanticSnapshotBuilder, SNAPSHOT_TOKEN_LIMIT } from '../src/context/semantic-snapshot';
import { TokenCounter } from '../src/context/tokenizer';
import { createContextStore } from '../src/db/context-store';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { compileGenUiCatalogBundle } from '../src/genui/catalog-compiler';
import type { GitExecFn } from '../src/git/service';
import { fakeSwitchGit } from './helpers/fake-switch-git';

/** A repo root `resolveGit` accepts on this host (a bare POSIX path needs a distro on Windows). */
const RT_REPO = process.platform === 'win32' ? 'C:\\usagii-rt-repo' : '/tmp/usagii-rt-repo';

function makeMcpServer(serverId: string, displayName: string): McpServerRecord {
  return {
    serverId,
    displayName,
    transport: 'stdio',
    targetEnv: 'windows',
    commandOrUrl: `npx ${serverId}`,
    enabled: true,
    allowedEnvVars: [],
    allowedRoots: [],
    vaultHandleId: null,
    updatedAt: 1_000,
  };
}

function makeRows(): HandoffSourceRow[] {
  const rows: HandoffSourceRow[] = [];
  let seq = 1;
  rows.push({
    seq: String(seq++),
    turnId: 'turn-1',
    presetId: 'builder',
    kind: 'turn.started',
    payloadJson: JSON.stringify({
      prompt: 'Ship zero-spike HandoffCompiler and warm-session delta injection.',
    }),
  });
  rows.push({
    seq: String(seq++),
    turnId: 'turn-1',
    presetId: 'builder',
    kind: 'tool.call',
    payloadJson: JSON.stringify({
      toolCallId: 'tc-1',
      title: 'bun test packages/engine/test/handoff-compiler.test.ts',
    }),
  });
  rows.push({
    seq: String(seq++),
    turnId: 'turn-1',
    presetId: 'builder',
    kind: 'tool.update',
    payloadJson: JSON.stringify({
      toolCallId: 'tc-1',
      status: 'failed',
      exitCode: 1,
      summary: 'Cannot resolve optional MCP schema package',
    }),
  });
  rows.push({
    seq: String(seq++),
    turnId: 'turn-2',
    presetId: 'builder',
    kind: 'diff.hunk_reverted',
    payloadJson: JSON.stringify({
      filePath: 'packages/engine/src/context/handoff-compiler.ts',
      header: '@@ -120,4 +120,8 @@',
      reason: 'Reverted greedy full-history replay',
    }),
  });
  rows.push({
    seq: String(seq++),
    turnId: 'turn-2',
    presetId: 'builder',
    kind: 'tool.call',
    payloadJson: JSON.stringify({
      toolCallId: 'tc-2',
      title: 'tsc --noEmit',
    }),
  });
  rows.push({
    seq: String(seq++),
    turnId: 'turn-2',
    presetId: 'builder',
    kind: 'tool.update',
    payloadJson: JSON.stringify({
      toolCallId: 'tc-2',
      status: 'failed',
      exitCode: 2,
      summary: 'TS2322 on warmSessionReused field',
    }),
  });
  rows.push({
    seq: String(seq++),
    turnId: 'turn-3',
    presetId: 'builder',
    kind: 'text.range',
    payloadJson: JSON.stringify({
      startByte: 0,
      text: 'Implemented AstWorkingSetLedger symbol map and SemanticSnapshotBuilder.',
    }),
  });
  return rows;
}

describe('Zero-Spike HandoffCompiler, AstWorkingSetLedger & Warm-Session Delta Injection', () => {
  test('AstWorkingSetLedger tracks (filePath, symbolName, lineStart, lineEnd) cached by (absPath, floor(mtimeMs), size) within ~300 tokens', async () => {
    const db = new Database(':memory:', { strict: true });
    runMigrations(db, MIGRATIONS);
    const dir = mkdtempSync(join(tmpdir(), 'usagii-handoff-ast-'));
    try {
      mkdirSync(join(dir, 'src'), { recursive: true });
      const file = join(dir, 'src', 'compiler.ts');
      writeFileSync(
        file,
        [
          'export class HandoffCompiler {',
          '  compile(): string {',
          '    return "ok";',
          '  }',
          '}',
          'export function measureTokens(text: string): number {',
          '  return text.length;',
          '}',
        ].join('\n'),
        'utf8',
      );
      const store = createContextStore(db, () => 1_000);
      const cache = new LocalCache({ backend: createDirectStoreCacheBackend(store) });
      const counter = new TokenCounter();
      const ledger = new AstWorkingSetLedger({ cache, tokenCounter: counter });

      await ledger.recordFileTouch({
        threadId: 't-ast',
        filePath: 'src/compiler.ts',
        worktreeRoot: dir,
      });
      const entries = ledger.listEntries('t-ast', dir);
      expect(
        entries.some(
          (e) =>
            e.filePath === 'src/compiler.ts' &&
            e.symbolName === 'HandoffCompiler' &&
            e.lineStart === 1,
        ),
      ).toBe(true);
      expect(
        entries.some(
          (e) =>
            e.filePath === 'src/compiler.ts' &&
            e.symbolName === 'measureTokens' &&
            e.lineStart === 6,
        ),
      ).toBe(true);

      const formatted = ledger.formatWorkingSet('t-ast', 300, dir);
      expect(counter.countTokens(formatted)).toBeLessThanOrEqual(300);

      // Update file + mtimeMs -> cache invalidates cleanly and reflects new symbol
      writeFileSync(
        file,
        'export function warmDeltaOnly(): string {\n  return "delta";\n}\n',
        'utf8',
      );
      const bumped = new Date(Date.now() + 10_000);
      utimesSync(file, bumped, bumped);
      await ledger.recordFileTouch({
        threadId: 't-ast',
        filePath: 'src/compiler.ts',
        worktreeRoot: dir,
      });
      const refreshed = ledger.listEntries('t-ast', dir);
      expect(refreshed.some((e) => e.symbolName === 'warmDeltaOnly')).toBe(true);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('SemanticSnapshotBuilder compiles <2k-token World-State Snapshot with 3-bullet Do Not Retry constraints and 0 LLM calls', async () => {
    const counter = new TokenCounter();
    const astLedger = new AstWorkingSetLedger({ tokenCounter: counter });
    const builder = new SemanticSnapshotBuilder();
    await astLedger.recordFileTouch({
      threadId: 't-snap',
      filePath: 'packages/engine/src/context/handoff-compiler.ts',
      worktreeRoot: '/tmp/usagii-mock-repo',
      content: 'export class HandoffCompiler {\n  compile() {\n    return true;\n  }\n}\n',
    });

    const mockDiff = [
      'diff --git a/packages/engine/src/context/handoff-compiler.ts b/packages/engine/src/context/handoff-compiler.ts',
      'index 111..222 100644',
      '--- a/packages/engine/src/context/handoff-compiler.ts',
      '+++ b/packages/engine/src/context/handoff-compiler.ts',
      '@@ -1,3 +1,4 @@',
      ' export class HandoffCompiler {',
      '+  // warm delta',
      '   compile() {',
      '     return true;',
    ].join('\n');

    const res = await builder.build({
      threadId: 't-snap',
      rows: makeRows(),
      checklistItems: [
        { itemId: 'chk-1', label: 'Add HarnessPool maxWarm=2', checked: true, revision: 1 },
        { itemId: 'chk-2', label: 'Wire SubagentCard', checked: false, revision: 0 },
      ],
      failedCommands: [
        { command: 'bun run build', exitCode: 1, summary: 'Duplicate export name' },
        { command: 'bun test old-suite', exitCode: 1, summary: 'Obsolete fixture' },
      ],
      revertedHunks: [
        {
          filePath: 'packages/shared/src/protocol.ts',
          header: '@@ -10,3 +10,5 @@',
          reason: 'Broke strict schema',
        },
      ],
      worktreeRoot: '/tmp/usagii-mock-repo',
      gitExec: fakeSwitchGit({ diff: { exitCode: 0, stdout: mockDiff, stderr: '' } }),
      astLedger,
      tokenCounter: counter,
      targetFamily: 'openai',
    });

    // Strict <2k token budget measured with gpt-tokenizer
    expect(res.estimatedTokens).toBeLessThanOrEqual(SNAPSHOT_TOKEN_LIMIT);
    const parsed = SemanticSnapshotSchema.parse(res.snapshot);
    expect(parsed.totalTokens).toBeLessThan(2_000);
    // Bounded to at most 3 Do Not Retry bullets combining failed commands & reverted hunks
    expect(res.doNotRetry.length).toBe(3);
    expect(res.markdown).toContain('### Do Not Retry');
    expect(res.markdown).toContain('Reverted hunk in packages/shared/src/protocol.ts');
    expect(res.markdown).toContain('Ship zero-spike HandoffCompiler');
    expect(res.markdown).toContain('[x] Add HarnessPool maxWarm=2');
    expect(res.markdown).toContain('HandoffCompiler [L1-5]');
  });

  test('same-provider switch keeps frozen static prefix byte-for-byte identical; cross-harness strips unpinned MCP schemas to CodeModeRuntime stub', async () => {
    const counter = new TokenCounter();
    const astLedger = new AstWorkingSetLedger({ tokenCounter: counter });
    const compiler = new HandoffCompiler({ astLedger, tokenCounter: counter });

    const bundle = compileGenUiCatalogBundle('guided-tools', 'auto', {
      routeSupportsSemanticTools: true,
    });
    const prefixA = compiler.compileStaticPrefix(['AGENTS.md rules'], ['SKILL.md rules'], bundle);
    const prefixB = compiler.compileStaticPrefix(['AGENTS.md rules'], ['SKILL.md rules'], bundle);
    expect(Buffer.from(prefixA.serialized)).toEqual(Buffer.from(prefixB.serialized));

    const servers: McpServerRecord[] = [
      makeMcpServer('mcp-core', 'Core Search'),
      makeMcpServer('mcp-linear', 'Linear Issues'),
      makeMcpServer('mcp-figma', 'Figma Design'),
    ];

    // Same-provider switch -> keeps active session & MCP servers untouched
    const sameProvider = await compiler.compile({
      packetId: 'pkt-same',
      threadId: 'thread-1',
      rows: makeRows(),
      source: {
        route: 'openrouter',
        harnessId: null,
        providerId: 'openai',
        modelId: 'gpt-4.1-mini',
      },
      target: { route: 'openrouter', harnessId: null, providerId: 'openai', modelId: 'gpt-5' },
      mcpServers: servers,
      pinnedServerIds: new Set(['mcp-core']),
      staticPrefix: prefixA,
    });
    expect(sameProvider.strategy).toBe('cache-prefix-reuse');
    expect(sameProvider.shouldInjectReplay).toBe(false);
    expect(sameProvider.mcpGate?.activeServers.length).toBe(3);
    expect(sameProvider.mcpGate?.codeModeStub).toBeNull();

    // Cross-harness switch (`A -> B`) -> strips unpinned MCP schemas, exposes only pinned + CodeModeRuntime stub
    const crossHarness = await compiler.compile({
      packetId: 'pkt-cross',
      threadId: 'thread-1',
      rows: makeRows(),
      source: { route: 'acp', harnessId: 'claude-code' },
      target: { route: 'acp', harnessId: 'codex' },
      mcpServers: servers,
      pinnedServerIds: new Set(['mcp-core']),
      staticPrefix: prefixA,
    });
    expect(crossHarness.strategy).toBe('lean-snapshot-replay');
    expect(crossHarness.warmSessionReused).toBe(false);
    expect(crossHarness.estimatedTokens).toBeLessThan(2_000);
    expect(crossHarness.mcpGate?.activeServers.map((s) => s.serverId)).toEqual(['mcp-core']);
    expect(crossHarness.mcpGate?.strippedServerCount).toBe(2);
    expect(crossHarness.mcpGate?.codeModeStub?.name).toBe('code_mode_runtime');
    expect(crossHarness.mcpGate?.codeModeStub?.deferredServerNames).toEqual([
      'Linear Issues',
      'Figma Design',
    ]);
    expect(crossHarness.packet?.renderedReplay).toContain('Deferred idle MCP servers (2)');
    // No tool named code_mode_runtime is registered, so the model must never be told to call one.
    expect(crossHarness.packet?.renderedReplay).not.toContain('code_mode_runtime');
    expect(crossHarness.packet?.renderedReplay).toContain('### Do Not Retry');
  });

  test('A -> B -> A round-trip into warm HarnessPool (maxWarm=2) injects only the working-tree diff since the switch + <=300-token summary', async () => {
    const counter = new TokenCounter();
    const astLedger = new AstWorkingSetLedger({ tokenCounter: counter });
    const evicted: string[] = [];
    const pool = new HarnessPool({
      maxWarm: 2,
      onEvict: (s) => evicted.push(s.harnessKey),
    });
    const compiler = new HandoffCompiler({
      astLedger,
      tokenCounter: counter,
      harnessPool: pool,
    });

    const preSha = 'a1b2c3d4e5f6789012345678901234567890abcd';
    const postSha = 'ffeeddccbbaa99887766554433221100ffeeddcc';
    const gitCalls: Array<readonly string[]> = [];

    // 1. Switch A (claude-code) -> B (codex): cold boot for B, records A warm with preSwitchSha
    const firstSwitch = await compiler.compile({
      packetId: 'pkt-a-to-b',
      threadId: 'thread-rt',
      rows: makeRows(),
      source: { route: 'acp', harnessId: 'claude-code' },
      target: { route: 'acp', harnessId: 'codex' },
      sourceSessionId: 'sess-claude-1',
      worktreeRoot: RT_REPO,
      gitExec: fakeSwitchGit({ head: preSha }, gitCalls),
    });
    expect(firstSwitch.strategy).toBe('lean-snapshot-replay');
    expect(firstSwitch.preSwitchSha).toBe(preSha);
    expect(pool.listWarm('thread-rt').length).toBe(2);

    // 2. Round-trip B (codex) -> A (claude-code) while A is warm: injects only `git diff <preSha> --` (working tree) + <=300t summary
    const verboseSummaryFromB =
      'Codex refactored the subagent orchestrator, added advisory SQLite file claims, and verified all unit tests. '.repeat(
        60,
      );
    const deltaDiff = [
      'diff --git a/packages/engine/src/orchestrator/step-tracker.ts b/packages/engine/src/orchestrator/step-tracker.ts',
      '--- a/packages/engine/src/orchestrator/step-tracker.ts',
      '+++ b/packages/engine/src/orchestrator/step-tracker.ts',
      '@@ -1,2 +1,3 @@',
      ' export class StepTracker {',
      '+  readonly batchIntervalMs = 16;',
      ' }',
    ].join('\n');

    const roundTrip = await compiler.compile({
      packetId: 'pkt-b-to-a',
      threadId: 'thread-rt',
      rows: makeRows(),
      source: { route: 'acp', harnessId: 'codex' },
      target: { route: 'acp', harnessId: 'claude-code' },
      sourceSummary: verboseSummaryFromB,
      worktreeRoot: RT_REPO,
      gitExec: fakeSwitchGit(
        { head: postSha, diff: { exitCode: 0, stdout: deltaDiff, stderr: '' } },
        gitCalls,
      ),
    });

    expect(roundTrip.strategy).toBe('warm-session-delta');
    expect(roundTrip.warmSessionReused).toBe(true);
    expect(roundTrip.preSwitchSha).toBe(preSha);
    expect(roundTrip.packet?.prefixHash).toBe(firstSwitch.packet?.prefixHash);
    expect(roundTrip.estimatedTokens).toBeLessThan(2_000);
    // The delta compares the base with a tree of the working files, so uncommitted edits count.
    const diffCall = gitCalls.find((argv) => argv.includes('diff') && argv.includes(preSha));
    expect(diffCall).toBeDefined();
    expect(diffCall?.some((arg) => arg.includes('..'))).toBe(false);
    expect(diffCall?.at(-1)).toBe('--');
    // `git stash create` would run the repository's own filters.
    expect(gitCalls.some((argv) => argv.includes('stash'))).toBe(false);

    const replay = roundTrip.packet?.renderedReplay ?? '';
    expect(replay).toContain('<warm_session_delta');
    expect(replay).toContain(preSha);
    expect(replay).toContain('batchIntervalMs = 16');
    // Verify B's summary section is strictly <= 300 tokens
    const summarySection =
      replay.split('### Summary From codex\n')[1]?.split('\n</warm_session_delta>')[0] ?? '';
    expect(summarySection.length).toBeGreaterThan(0);
    expect(counter.countTokens(summarySection)).toBeLessThanOrEqual(WARM_DELTA_SUMMARY_MAX_TOKENS);

    // 3. Warming a 3rd harness (gemini-cli) enforces maxWarm=2 LRU eviction
    pool.markWarm({
      threadId: 'thread-rt',
      harnessKey: buildHarnessKey({ route: 'acp', harnessId: 'gemini-cli' }),
      sessionId: 'sess-gemini-1',
    });
    expect(pool.listWarm('thread-rt').length).toBe(2);
    expect(evicted).toContain(buildHarnessKey({ route: 'acp', harnessId: 'codex' }));
  });
});

function makeCompiler(pool: HarnessPool): HandoffCompiler {
  const counter = new TokenCounter();
  return new HandoffCompiler({
    astLedger: new AstWorkingSetLedger({ tokenCounter: counter }),
    tokenCounter: counter,
    harnessPool: pool,
  });
}

const CLAUDE = { route: 'acp', harnessId: 'claude-code' } as const;
const CODEX = { route: 'acp', harnessId: 'codex' } as const;
const SHA_A = 'a'.repeat(40);
const DIRTY_SHA = 'b'.repeat(40);

/** Switch A -> B so A is warm with a recorded base; returns that base. */
async function switchAway(
  compiler: HandoffCompiler,
  threadId: string,
  git = fakeSwitchGit({ head: SHA_A }),
) {
  const res = await compiler.compile({
    packetId: `pkt-away-${threadId}`,
    threadId,
    rows: makeRows(),
    source: CLAUDE,
    target: CODEX,
    sourceSessionId: 'sess-claude',
    worktreeRoot: RT_REPO,
    gitExec: git,
  });
  return res.preSwitchSha;
}

function switchBack(compiler: HandoffCompiler, threadId: string, git: GitExecFn) {
  return compiler.compile({
    packetId: `pkt-back-${threadId}-${Math.random()}`,
    threadId,
    rows: makeRows(),
    source: CODEX,
    target: CLAUDE,
    sourceSummary: 'B finished the refactor.',
    worktreeRoot: RT_REPO,
    gitExec: git,
  });
}

describe('Warm-session delta: base, overflow, failure and concurrency', () => {
  test('switching back reads the working files once and keeps that state as the next base', async () => {
    const pool = new HarnessPool();
    const compiler = makeCompiler(pool);
    await switchAway(compiler, 't-once');
    const calls: Array<readonly string[]> = [];
    const git = fakeSwitchGit({ dirtyCommit: DIRTY_SHA, head: SHA_A }, calls);
    const back = await switchBack(compiler, 't-once', git);
    expect(back.strategy).toBe('warm-session-delta');
    expect(calls.filter((argv) => argv.includes('write-tree'))).toHaveLength(1);
    expect(pool.peekWarmSession('t-once', buildHarnessKey(CODEX))?.preSwitchSha).toBe(DIRTY_SHA);
  });

  test('a failed commit of the next base does not cost the delta', async () => {
    const compiler = makeCompiler(new HarnessPool());
    await switchAway(compiler, 't-no-commit');
    const answer = fakeSwitchGit({
      dirtyCommit: DIRTY_SHA,
      head: SHA_A,
      diff: { exitCode: 0, stdout: '+x\n', stderr: '' },
    });
    const back = await switchBack(compiler, 't-no-commit', async (argv, options) =>
      argv.includes('commit-tree')
        ? { exitCode: 1, stdout: '', stderr: '' }
        : answer(argv, options),
    );
    expect(back.strategy).toBe('warm-session-delta');
    expect(back.packet?.renderedReplay).toContain('+x');
  });

  test('the filters to switch off are read from the checkout that is captured', async () => {
    // The fake resolves every folder to C:/repo, as if a link had just been pointed there.
    const calls: Array<readonly string[]> = [];
    await makeCompiler(new HarnessPool()).compile({
      packetId: 'pkt-moved',
      threadId: 't-moved',
      rows: makeRows(),
      source: CLAUDE,
      target: CODEX,
      worktreeRoot: 'C:/link',
      gitExec: fakeSwitchGit({ head: SHA_A }, calls),
    });
    const listings = calls.filter((argv) => argv.includes('config') && argv.includes('--list'));
    expect(listings.length).toBeGreaterThan(0);
    for (const argv of listings) expect(argv[argv.indexOf('-C') + 1]).toBe('C:/repo');
  });

  test('a preflight writes no commit', async () => {
    const compiler = makeCompiler(new HarnessPool());
    await switchAway(compiler, 't-preflight');
    const calls: Array<readonly string[]> = [];
    await compiler.compile({
      packetId: 'preflight',
      recordCacheSavings: false,
      threadId: 't-preflight',
      rows: makeRows(),
      source: CODEX,
      target: CLAUDE,
      worktreeRoot: RT_REPO,
      gitExec: fakeSwitchGit({ dirtyCommit: DIRTY_SHA, head: SHA_A }, calls),
    });
    expect(calls.some((argv) => argv.includes('diff'))).toBe(true);
    expect(calls.some((argv) => argv.includes('commit-tree'))).toBe(false);
  });

  test('the switch base is a commit of the working files when the tree is dirty', async () => {
    const compiler = makeCompiler(new HarnessPool());
    const base = await switchAway(
      compiler,
      't-dirty',
      fakeSwitchGit({ dirtyCommit: DIRTY_SHA, head: SHA_A }),
    );
    expect(base).toBe(DIRTY_SHA);
  });

  test('a diff over the byte cap is kept with a visible truncation marker, not dropped', async () => {
    const compiler = makeCompiler(new HarnessPool());
    await switchAway(compiler, 't-trunc');
    const res = await switchBack(
      compiler,
      't-trunc',
      fakeSwitchGit({
        diff: {
          exitCode: 0,
          stdout: 'diff --git a/x.ts b/x.ts\n+const kept = 1;\n',
          stderr: '',
          truncated: true,
        },
        untracked: 'new-file.ts\0notes/todo.md\0',
      }),
    );
    expect(res.strategy).toBe('warm-session-delta');
    const replay = res.packet?.renderedReplay ?? '';
    expect(replay).toContain('const kept = 1;');
    expect(replay).toContain('diff truncated at 48 KB');
    expect(replay).toContain('- new-file.ts');
    expect(replay).toContain('- notes/todo.md');
  });

  test('when git cannot produce the delta, the switch falls back to the lean snapshot', async () => {
    const compiler = makeCompiler(new HarnessPool());
    await switchAway(compiler, 't-fail');
    const res = await switchBack(
      compiler,
      't-fail',
      fakeSwitchGit({ diff: new Error('git_failed') }),
    );
    expect(res.strategy).toBe('lean-snapshot-replay');
    expect(res.warmSessionReused).toBe(false);
  });

  test('an invalid caller-supplied base is never stored', async () => {
    const pool = new HarnessPool();
    const compiler = makeCompiler(pool);
    await compiler.compile({
      packetId: 'pkt-bad-sha',
      threadId: 't-bad',
      rows: makeRows(),
      source: CLAUDE,
      target: CODEX,
      preSwitchSha: '--output=/tmp/pwned',
      worktreeRoot: RT_REPO,
      gitExec: fakeSwitchGit({ head: SHA_A }),
    });
    const warmA = pool.listWarm('t-bad').find((s) => s.harnessKey === buildHarnessKey(CLAUDE));
    expect(warmA?.preSwitchSha).toBeNull();
  });

  test('SHA-256 object names (64 hex chars) are accepted as bases', async () => {
    const compiler = makeCompiler(new HarnessPool());
    const sha256 = 'c'.repeat(64);
    expect(await switchAway(compiler, 't-sha256', fakeSwitchGit({ head: sha256 }))).toBe(sha256);
  });

  test('preflight is read-only: no LRU refresh and no recorded switch', async () => {
    let now = 1_000;
    const pool = new HarnessPool({ now: () => now });
    const compiler = makeCompiler(pool);
    await switchAway(compiler, 't-pre');
    const before = pool.peekWarmSession('t-pre', buildHarnessKey(CLAUDE));
    now = 5_000;
    await compiler.preflight({
      threadId: 't-pre',
      rows: makeRows(),
      source: CODEX,
      target: CLAUDE,
      worktreeRoot: RT_REPO,
      gitExec: fakeSwitchGit({ diff: { exitCode: 0, stdout: '+x\n', stderr: '' } }),
    });
    const after = pool.peekWarmSession('t-pre', buildHarnessKey(CLAUDE));
    expect(after?.lastActiveAt).toBe(before?.lastActiveAt);
    expect(after?.preSwitchSha).toBe(SHA_A);
  });

  test('idle sessions expire after idleTtlMs', () => {
    let now = 0;
    const pool = new HarnessPool({ idleTtlMs: 1_000, now: () => now });
    const key = buildHarnessKey(CLAUDE);
    pool.markWarm({ threadId: 't-ttl', harnessKey: key, sessionId: 's' });
    now = 999;
    expect(pool.peekWarmSession('t-ttl', key)).not.toBeNull();
    now = 1_000;
    expect(pool.peekWarmSession('t-ttl', key)).toBeNull();
    expect(pool.getWarmSession('t-ttl', key)).toBeNull();
  });

  test('looking a session up does not make its cache last longer', () => {
    const MIN = 60_000;
    let now = 0;
    const pool = new HarnessPool({ now: () => now });
    const at = { threadId: 't-cache', harnessKey: buildHarnessKey(CLAUDE) };
    pool.recordSwitchAway({ ...at, sessionId: 's', preSwitchSha: null, cacheMsLeft: 25 * MIN });
    now = 24 * MIN;
    expect(pool.getWarmSession(at.threadId, at.harnessKey)).not.toBeNull();
    pool.markWarm({ ...at, sessionId: 's' });
    now = 33 * MIN;
    expect(pool.peekWarmSession(at.threadId, at.harnessKey)).not.toBeNull();
    now = 34 * MIN;
    expect(pool.peekWarmSession(at.threadId, at.harnessKey)).toBeNull();
  });

  test('a session is kept as long as its provider probably caches it, and never under 10 minutes', async () => {
    const MIN = 60_000;
    const keptFor = async (
      providerId: string,
      modelId: string,
      usedAgo = 0,
      switchedAgo?: number,
    ): Promise<number> => {
      const start = 1_700_000_000_000;
      let now = start;
      const pool = new HarnessPool({ now: () => now });
      const counter = new TokenCounter();
      const compiler = new HandoffCompiler({
        astLedger: new AstWorkingSetLedger({ tokenCounter: counter }),
        tokenCounter: counter,
        harnessPool: pool,
        now: () => now,
      });
      const source = { route: 'acp', harnessId: 'opencode', providerId, modelId } as const;
      await compiler.compile({
        packetId: 'pkt-keep',
        threadId: 't-keep',
        rows: [
          ...makeRows().map((row) => ({ ...row, createdAt: start - usedAgo })),
          ...(switchedAgo === undefined
            ? []
            : [
                {
                  seq: '999',
                  turnId: null,
                  presetId: 'builder',
                  kind: 'handoff.packet',
                  payloadJson: '{}',
                  createdAt: start - switchedAgo,
                },
              ]),
        ],
        source,
        target: { ...CLAUDE, providerId: 'anthropic' },
        sourceSessionId: 'sess-real',
        worktreeRoot: RT_REPO,
        gitExec: fakeSwitchGit({ head: SHA_A }),
      });
      const key = buildHarnessKey(source);
      let kept = 0;
      while (pool.peekWarmSession('t-keep', key)) {
        kept += 1;
        now = start + kept * MIN;
      }
      return kept;
    };
    expect(await keptFor('anthropic', 'claude-sonnet-5')).toBe(10);
    expect(await keptFor('openai', 'gpt-5.5')).toBe(25);
    expect(await keptFor('deepseek', 'deepseek-chat')).toBe(12 * 60);
    // The cache has been ageing since the last use, not since the switch.
    expect(await keptFor('openai', 'gpt-5.5', 10 * MIN)).toBe(15);
    expect(await keptFor('openai', 'gpt-5.5', 60 * MIN)).toBe(10);
    // Another switch in between is not a use.
    expect(await keptFor('openai', 'gpt-5.5', 10 * MIN, 0)).toBe(15);
  });

  test('concurrent switches on one thread are serialised: only one reuses the warm session', async () => {
    const compiler = makeCompiler(new HarnessPool());
    await switchAway(compiler, 't-race');
    const git = fakeSwitchGit({ delayMs: 20, diff: { exitCode: 0, stdout: '+x\n', stderr: '' } });
    const [first, second] = await Promise.all([
      switchBack(compiler, 't-race', git),
      switchBack(compiler, 't-race', git),
    ]);
    const strategies = [first.strategy, second.strategy];
    expect(strategies.filter((s) => s === 'warm-session-delta')).toHaveLength(1);
  });

  test('Wave 2: distro scoping, skipPoolUpdate, sourceProviderId, multi-turn warm summary, and caller budgetTokens', async () => {
    const { classifyTransition } = await import('../src/context/handoff-compiler');
    const { extractWarmDeltaSummary, filterUnduplicatedPins } = await import(
      '../src/context/handoff-helpers'
    );

    // Explicit distro mismatch triggers cold cross_provider switch, while missing distro does not.
    expect(classifyTransition({ ...CLAUDE, distro: null }, { ...CLAUDE, distro: 'Ubuntu' })).toBe(
      'cross_provider',
    );
    expect(classifyTransition(CLAUDE, { ...CLAUDE, distro: 'Ubuntu' })).toBe('same_model');
    expect(buildHarnessKey({ ...CLAUDE, distro: 'Ubuntu' })).toContain('|distro:Ubuntu');

    // skipPoolUpdate leaves HarnessPool and onCrossHarnessSwitch untouched.
    const pool = new HarnessPool();
    let switchedCount = 0;
    const tokenCounter = new TokenCounter();
    const compiler = new HandoffCompiler({
      astLedger: new AstWorkingSetLedger({ tokenCounter }),
      tokenCounter,
      harnessPool: pool,
      onCrossHarnessSwitch: () => {
        switchedCount += 1;
      },
    });
    const compiled = await compiler.compile({
      packetId: 'pkt-skip',
      threadId: 't-skip',
      rows: makeRows(),
      source: { ...CLAUDE, providerId: 'anthropic' },
      target: { ...CODEX, providerId: 'openai' },
      mode: 'lean',
      skipPoolUpdate: true,
      budgetTokens: 6_000,
      worktreeRoot: RT_REPO,
      gitExec: fakeSwitchGit({ head: SHA_A }),
    });
    expect(pool.listWarm('t-skip')).toHaveLength(0);
    expect(switchedCount).toBe(0);
    const parsedPacket = JSON.parse(compiled.packet?.packetJson ?? '{}') as {
      sourceProviderId?: string | null;
      targetProviderId?: string | null;
    };
    expect(parsedPacket.sourceProviderId).toBe('anthropic');
    expect(parsedPacket.targetProviderId).toBe('openai');

    // extractWarmDeltaSummary preserves multiple recent non-thought turns.
    const multiSummary = extractWarmDeltaSummary([
      { itemId: 'turn:t1:user', seq: '1', kind: 'turn', role: 'user', text: 'fix parser' },
      { itemId: 'turn:t1:thought:0', seq: '2', kind: 'thought', role: 'assistant', text: 'hmm' },
      {
        itemId: 'turn:t1:assistant',
        seq: '3',
        kind: 'turn',
        role: 'assistant',
        text: 'edited a.ts',
      },
      {
        itemId: 'turn:t2:assistant',
        seq: '4',
        kind: 'turn',
        role: 'assistant',
        text: 'tests pass',
      },
    ]);
    expect(multiSummary).toContain('fix parser');
    expect(multiSummary).toContain('edited a.ts');
    expect(multiSummary).toContain('tests pass');
    expect(multiSummary).not.toContain('hmm');

    const budgetedSummary = extractWarmDeltaSummary(
      [
        {
          itemId: 'turn:t1:user',
          seq: '1',
          kind: 'turn',
          role: 'user',
          text: `long request ${'context '.repeat(450)}`,
        },
        {
          itemId: 'turn:t1:assistant',
          seq: '2',
          kind: 'turn',
          role: 'assistant',
          text: 'FINAL_DECISION_KEEP_SQLITE',
        },
      ],
      { maxTokens: WARM_DELTA_SUMMARY_MAX_TOKENS, tokenCounter },
    );
    expect(budgetedSummary).toContain('FINAL_DECISION_KEEP_SQLITE');
    expect(tokenCounter.countTokens(budgetedSummary)).toBeLessThanOrEqual(
      WARM_DELTA_SUMMARY_MAX_TOKENS,
    );

    const chronological = extractWarmDeltaSummary(
      [
        { itemId: 'turn:t1:assistant', seq: '1', kind: 'turn', role: 'assistant', text: 'ready' },
        { itemId: 'turn:t2:user', seq: '2', kind: 'turn', role: 'user', text: 'Use Redis' },
        {
          itemId: 'turn:t3:user',
          seq: '3',
          kind: 'turn',
          role: 'user',
          text: 'Use Postgres instead',
        },
      ],
      { maxTokens: WARM_DELTA_SUMMARY_MAX_TOKENS, tokenCounter },
    );
    expect(chronological).toContain('Use Redis');
    expect(chronological).toContain('Use Postgres instead');
    expect(chronological.indexOf('Use Redis')).toBeLessThan(
      chronological.indexOf('Use Postgres instead'),
    );

    // filterUnduplicatedPins suppresses only complete matching blocks, never substrings.
    const kept = filterUnduplicatedPins(
      [
        {
          id: 'p1',
          threadId: 't',
          kind: 'message',
          target: 'turn:1:user',
          tokenCount: 2,
          createdAt: 1,
        },
        {
          id: 'p2',
          threadId: 't',
          kind: 'message',
          target: 'turn:2:user',
          tokenCount: 2,
          createdAt: 2,
        },
        {
          id: 'p3',
          threadId: 't',
          kind: 'message',
          target: 'turn:3:user',
          tokenCount: 2,
          createdAt: 3,
        },
      ],
      [
        { itemId: 'turn:1:user', seq: '1', kind: 'turn', role: 'user', text: 'Do not use Redis' },
        { itemId: 'turn:2:user', seq: '2', kind: 'turn', role: 'user', text: 'use Redis' },
        { itemId: 'turn:3:user', seq: '3', kind: 'turn', role: 'user', text: 'beta constraint' },
      ],
      '### Pinned Goal\nDo not use Redis',
    );
    expect(kept.map((p) => p.id)).toEqual(['p2', 'p3']);

    // Indentation is part of the text: YAML with another structure is another instruction.
    const goal = 'outer:\n inner:\n  flag: true';
    const pin = (id: string, target: string) =>
      ({ id, threadId: 't', kind: 'message', target, tokenCount: 2, createdAt: 1 }) as const;
    const text = (itemId: string, body: string) =>
      ({ itemId, seq: '1', kind: 'turn', role: 'user', text: body }) as const;
    const indented = filterUnduplicatedPins(
      [pin('same', 'turn:1:user'), pin('other', 'turn:2:user')],
      [text('turn:1:user', goal), text('turn:2:user', 'outer:\n inner:\nflag: true')],
      `### Pinned Goal\n${goal}`,
    );
    expect(indented.map((p) => p.id)).toEqual(['other']);

    // Lean preflight stays capped at SNAPSHOT_TOKEN_LIMIT while full mode honors budgetTokens.
    const preflightLean = await compiler.preflight({
      threadId: 't-budget',
      rows: makeRows(),
      source: CLAUDE,
      target: CODEX,
      mode: 'lean',
      budgetTokens: 8_000,
      worktreeRoot: RT_REPO,
      gitExec: fakeSwitchGit({ head: SHA_A }),
    });
    expect(preflightLean.budgetTokens).toBe(SNAPSHOT_TOKEN_LIMIT);

    const preflightFull = await compiler.preflight({
      threadId: 't-budget',
      rows: makeRows(),
      source: CLAUDE,
      target: CODEX,
      mode: 'full',
      budgetTokens: 8_000,
      worktreeRoot: RT_REPO,
      gitExec: fakeSwitchGit({ head: SHA_A }),
    });
    expect(preflightFull.budgetTokens).toBe(8_000);
  });

  test('Wave 3: warm-delta truncation notice, HTTP MCP mapping, ACP resume extras, and exit-only spill', async () => {
    const tokenCounter = new TokenCounter();
    const astLedger = new AstWorkingSetLedger({ tokenCounter });
    const compiler = new HandoffCompiler({ tokenCounter, astLedger });
    const CLAUDE = {
      route: 'acp' as const,
      harnessId: 'claude-code',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
    };
    const CODEX = {
      route: 'acp' as const,
      harnessId: 'codex',
      providerId: 'openai',
      modelId: 'gpt-5',
    };
    const hugeDiff = Array.from(
      { length: 400 },
      (_, i) => `+export const line_${i} = 'value_${i}';`,
    ).join('\n');
    const warm = await compiler.compile({
      packetId: 'pkt-trunc',
      threadId: 't-trunc',
      rows: [
        {
          seq: '1',
          eventId: 'e1',
          kind: 'turn.started',
          turnId: 'u1',
          presetId: 'builder',
          payloadJson: JSON.stringify({ prompt: 'Do work' }),
          createdAt: 1,
        },
        {
          seq: '2',
          eventId: 'e2',
          kind: 'text.range',
          turnId: 'u1',
          presetId: 'builder',
          payloadJson: JSON.stringify({ text: 'Done.' }),
          createdAt: 2,
        },
      ],
      source: CODEX,
      target: CLAUDE,
      mode: 'lean',
      budgetTokens: 250,
      worktreeRoot: RT_REPO,
      warmTargetSession: {
        threadId: 't-trunc',
        harnessKey: buildHarnessKey(CLAUDE),
        sessionId: 'sess-a',
        preSwitchSha: 'a'.repeat(40),
        prefixHash: 'h',
        lastActiveAt: 1,
        switchedAwayAt: 1,
        cachedUntil: 0,
      },
      deltaDiffText: hugeDiff,
    });
    expect(warm.strategy).toBe('warm-session-delta');
    expect(warm.packet?.renderedReplay).toContain('[diff truncated to fit handoff budget]');

    const httpMcp: McpServerRecord = {
      ...makeMcpServer('http-docs', 'Docs HTTP'),
      transport: 'streamable_http',
      commandOrUrl: 'https://mcp.example.com/rpc',
    };
    const gated = gateMcpServersForTurn({
      servers: [makeMcpServer('stdio-fs', 'FS'), httpMcp],
      transitionKind: 'same_model',
    });
    expect(gated.acpMcpServers).toEqual([
      { name: 'FS', command: 'npx stdio-fs', args: [] },
      { type: 'http', name: 'Docs HTTP', url: 'https://mcp.example.com/rpc' },
    ]);

    const extras = buildOpenSessionExtras(
      { systemPrompt: { mode: 'append', text: 'sys' } },
      { trace: '1' },
    );
    expect(extras.sessionExtras).toEqual({
      systemPrompt: { mode: 'append', text: 'sys' },
      _meta: { trace: '1' },
    });
    expect(extras.resumeExtras).toEqual({ _meta: { trace: '1' } });

    expect(shouldSpillTerminalOutput(true, { exitStatus: null, output: 'partial' })).toBe(false);
    expect(shouldSpillTerminalOutput(true, { exitStatus: { exitCode: 0 }, output: 'done' })).toBe(
      true,
    );
    expect(shouldSpillTerminalOutput(true, { exitStatus: { exitCode: 1 }, output: '' })).toBe(
      false,
    );
    expect(supportsMcpHttp({ agentCapabilities: {} })).toBe(false);
    expect(supportsMcpHttp({ agentCapabilities: { mcpCapabilities: { http: true } } })).toBe(true);
    expect(supportsMcpHttp({ agentCapabilities: { mcpCapabilities: { http: false } } })).toBe(
      false,
    );
  });

  test('BackgroundCompactor auto mode skips non-chat local models and falls back across AUTO_PREFERRED_MODELS', async () => {
    const db = new Database(':memory:', { strict: true });
    try {
      runMigrations(db, MIGRATIONS);
      const store = createContextStore(db, () => 1_000);
      const tokenCounter = new TokenCounter();
      const astLedger = new AstWorkingSetLedger({ tokenCounter });
      const localCache = new LocalCache({ backend: createDirectStoreCacheBackend(store) });
      const handoffCompiler = new HandoffCompiler({ tokenCounter, astLedger });
      const requestedModels: string[] = [];
      const fakeKeyStore = new Map([['openrouter', 'sk-or-test']]);
      const rows: HandoffSourceRow[] = Array.from({ length: 20 }, (_, idx) => ({
        seq: String(idx + 1),
        eventId: `e-${idx + 1}`,
        turnId: `00000000-0000-4000-8000-0000000001${String(Math.floor(idx / 2) + 1).padStart(2, '0')}`,
        presetId: 'builder',
        kind: idx % 2 === 0 ? 'turn.started' : 'text.range',
        payloadJson: JSON.stringify(
          idx % 2 === 0
            ? { prompt: `Turn ${Math.floor(idx / 2) + 1}: ` + 'details '.repeat(40) }
            : { text: `Reply ${Math.floor(idx / 2) + 1}: ` + 'summary '.repeat(40) },
        ),
        createdAt: 1_000 + idx,
      }));
      const worker = {
        contextOp: async (op: string) => {
          if (op === 'getContextSettings') {
            return {
              backgroundCompactionEnabled: true,
              autoSpillToolOutputs: true,
              collapsePassingChecks: true,
              compactionModel: 'auto',
              compactionThresholdTokens: 1,
              switchReplayMode: 'lean',
              switchBudgetTokens: 1_999,
            };
          }
          if (op === 'getLatestCompactionCheckpoint') return null;
          if (op === 'listContextPins') return [];
          if (op === 'saveCompactionCheckpoint') return undefined;
          if (op === 'cleanupEphemeralArtifactsOnCompaction')
            return { purgedThread: 0, purgedExpired: 0 };
          return undefined;
        },
        acpOp: async () => null,
        providerOp: async () => [
          {
            providerId: 'ollama',
            enabled: true,
            kind: 'custom',
            apiStyle: 'openai',
            baseUrl: 'http://127.0.0.1:11434/v1',
            models: [{ modelId: 'nomic-embed-text:latest' }],
          },
          {
            providerId: 'openrouter',
            enabled: true,
            kind: 'builtin',
            apiStyle: 'openai',
            baseUrl: 'https://openrouter.ai/api/v1',
            models: [],
          },
        ],
      };
      const compactor = new BackgroundCompactor({
        worker: worker as never,
        localCache,
        tokenCounter,
        astLedger,
        handoffCompiler,
        getWorktreeRoot: async () => undefined,
        keyStore: fakeKeyStore as never,
        readThreadRows: async () => rows,
        fetchImpl: async (_url, init) => {
          const body = JSON.parse(String(init?.body)) as { model: string };
          requestedModels.push(body.model);
          if (requestedModels.length === 1) {
            return {
              ok: false,
              status: 503,
              headers: {} as Record<string, string>,
              body: null,
            };
          }
          const sse =
            'data: {"choices":[{"delta":{"content":"Fallback checkpoint summary."}}]}\n\n' +
            'data: {"choices":[{"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\n' +
            'data: [DONE]\n\n';
          return {
            ok: true,
            status: 200,
            headers: { 'content-type': 'text/event-stream' } as Record<string, string>,
            body: new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode(sse));
                controller.close();
              },
            }),
          };
        },
      });
      const outcome = await compactor.compactNow('00000000-0000-4000-8000-000000000200');
      expect(outcome.compacted).toBe(true);
      expect(outcome.stage).toBe('stage2');
      expect(requestedModels).toEqual(['anthropic/claude-haiku-4.5', 'google/gemini-2.5-flash']);
    } finally {
      db.close();
    }
  });

  test('canReusePendingHandoff validates warm-session-delta against its own warmDeltaValid flag', async () => {
    const { canReusePendingHandoff } = await import('../src/context/handoff-helpers');
    const pending = { targetRoute: 'acp', targetHarnessId: 'opencode' };
    expect(
      canReusePendingHandoff({
        pending,
        hydrated: { strategy: 'warm-session-delta', targetProviderId: null },
        route: 'acp',
        harnessId: 'opencode',
        providerId: null,
        warmDeltaValid: false,
      }),
    ).toBe(false);
    expect(
      canReusePendingHandoff({
        pending,
        hydrated: { strategy: 'warm-session-delta', targetProviderId: null },
        route: 'acp',
        harnessId: 'opencode',
        providerId: null,
        warmDeltaValid: true,
      }),
    ).toBe(true);
    expect(
      canReusePendingHandoff({
        pending,
        hydrated: { strategy: 'lean-snapshot-replay', targetProviderId: null },
        route: 'acp',
        harnessId: 'opencode',
        providerId: null,
        warmDeltaValid: false,
      }),
    ).toBe(true);
  });
});
