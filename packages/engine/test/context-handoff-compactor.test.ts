import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  agentEventSchema,
  DEFAULT_CONTEXT_SETTINGS,
  type McpServerRecord,
  type Message,
  PROTOCOL_VERSION,
} from '@usagii/shared';
import { HarnessRegistry } from '../src/acp/registry';
import type {
  AdapterCapabilities,
  AdapterContract,
  AdapterEvent,
  SettleResult,
  StopStatus,
  TurnInput,
  TurnPolicy,
} from '../src/adapters/contract';
import type { OpenRouterFetchResponse } from '../src/adapters/openrouter/adapter';
import { NoopTxcriptCodec } from '../src/adapters/txcript-codec';
import { DiskBlobStore } from '../src/blobs/disk-store';
import { createWorkerCacheBackend, LocalCache } from '../src/cache/local-cache';
import {
  formatPinnedVerbatimSection,
  PINNED_VERBATIM_HEADING,
  splitTranscript,
  stripTrailingPinnedSection,
} from '../src/context/compaction-text';
import { gateMcpServersForTurn } from '../src/context/mcp-gate';
import { ContextService } from '../src/context/service';
import { SqliteWorkerClient } from '../src/db/worker-client';
import { ProviderKeyStore } from '../src/providers/key-store';
import { ProviderRegistryService } from '../src/providers/service';
import { DurableChatService } from '../src/turns/durable-chat';
import { waitIdle as waitForIdle } from './helpers/timing';

const CERT = (verifiedVersion: string) => ({
  state: 'available' as const,
  blocker: null,
  verifiedVersion,
  capabilityTestDate: '2026-11-24',
});

let seq = 0;
function cmd<T extends Message['type']>(
  type: T,
  payload: Extract<Message, { type: T }>['payload'],
): Extract<Message, { type: T }> {
  seq += 1;
  return { v: PROTOCOL_VERSION, id: `ctx-cmd-${seq}`, type, payload } as Extract<
    Message,
    { type: T }
  >;
}

function sseResponse(text: string): OpenRouterFetchResponse {
  const enc = new TextEncoder();
  return {
    ok: true,
    status: 200,
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          enc.encode(`data: {"choices":[{"delta":{"content":${JSON.stringify(text)}}}]}\n\n`),
        );
        controller.enqueue(
          enc.encode(
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":120,"completion_tokens":45}}\n\n',
          ),
        );
        controller.enqueue(enc.encode('data: [DONE]\n\n'));
        controller.close();
      },
    }),
  };
}

class RecordingAcpAdapter implements AdapterContract {
  readonly policies: TurnPolicy[] = [];
  constructor(private readonly responseText: string) {}
  async probe(): Promise<AdapterCapabilities> {
    return {
      routeKind: 'officialBinary',
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: true,
      modelSelection: true,
      systemPrefixControl: false,
      images: false,
      usage: true,
      nativeApprovals: true,
    };
  }
  start(_turnInput: TurnInput, policy: TurnPolicy): AsyncIterable<AdapterEvent> {
    this.policies.push(policy);
    const text = this.responseText;
    return {
      async *[Symbol.asyncIterator]() {
        yield { kind: 'text', text, tokenIndex: 0 };
        yield {
          kind: 'done',
          reason: 'completed',
          usage: {
            inputTokens: 800,
            outputTokens: 150,
            cacheReadTokens: 600,
            provenance: 'reported',
          },
        };
      },
    };
  }
  async requestStop(): Promise<StopStatus> {
    return { stopped: false, reason: 'already_done' };
  }
  async settle(): Promise<SettleResult> {
    return {
      outcome: 'completed',
      observedEffects: [],
      usage: { inputTokens: 800, outputTokens: 150, cacheReadTokens: 600, provenance: 'reported' },
    };
  }
}

const waitIdle = (chat: DurableChatService): Promise<void> =>
  waitForIdle(chat, { intervalMs: 20, settleMs: 20 });

describe('Phase 3 & 4: HandoffCompiler 3-way routing, MCP Gate, BackgroundCompactor & ContextService', () => {
  const dirs: string[] = [];
  const workers: SqliteWorkerClient[] = [];

  afterEach(async () => {
    while (workers.length > 0) await workers.pop()?.close();
    while (dirs.length > 0) {
      const dir = dirs.pop();
      // Background compaction may still run git in here. Waiting must not block: git can only finish while this
      // process reads its output, and Windows keeps the folder busy until it has.
      for (let left = 30; dir && existsSync(dir); left -= 1) {
        try {
          await rm(dir, { recursive: true, force: true });
        } catch (error) {
          if (left <= 0) throw error;
          await Bun.sleep(100);
        }
      }
    }
  });

  async function setup(options?: {
    readonly fetchImpl?: (
      url: string,
      init?: Record<string, unknown>,
    ) => Promise<OpenRouterFetchResponse>;
  }) {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-ctx-'));
    dirs.push(dir);
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(
      join(dir, 'src', 'app.ts'),
      'export function main(): number { return 42; }\n',
      'utf8',
    );

    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.sqlite'));
    workers.push(worker);

    const registry = new HarnessRegistry();
    registry.setCertification('claude-code', CERT('2.0.0'), 'C:\\Tools\\claude.exe');
    registry.setCertification('gemini-cli', CERT('0.70.0'), 'C:\\Tools\\gemini.cmd');
    registry.setCertification('codex', CERT('0.80.0'), 'C:\\Tools\\codex.exe');

    const keyStore = new ProviderKeyStore();
    const localCache = new LocalCache({ backend: createWorkerCacheBackend(worker) });
    const acpAdapters: RecordingAcpAdapter[] = [];

    const chat = new DurableChatService({
      worker,
      blobStore: new DiskBlobStore(join(dir, 'blobs')),
      principalId: 'principal-ctx',
      profileId: 'profile-ctx',
      flushIntervalMs: 20,
      fakeAdapterDefaults: { seed: 7, tokenCount: 8, tokensPerSec: 1_000 },
      registry,
      keyStore,
      localCache,
      defaultWorktreeRoot: dir,
      fetchImpl: options?.fetchImpl ?? (async () => sseResponse('COMPACTED-SUMMARY')),
      acpAdapterFactory: (input) => {
        const adapter = new RecordingAcpAdapter(`ACK:${input.launch.manifest.harnessId}`);
        acpAdapters.push(adapter);
        return adapter;
      },
    });
    const providers = new ProviderRegistryService({ worker, registry, keyStore, localCache });
    const context = new ContextService({ worker, localCache, chatDelegate: chat });

    const created = await chat.handleCommand(cmd('thread.create', { title: 'Zero Spike' }));
    const threadId = (created as Extract<Message, { type: 'thread.accepted' }>).payload.threadId;
    return { dir, worker, keyStore, localCache, chat, providers, context, threadId, acpAdapters };
  }

  test('consecutive warm turns send the same prefix and a direct Codex switch journals lean replay', async () => {
    const { dir, chat, worker, threadId, acpAdapters } = await setup();
    mkdirSync(join(dir, 'skills', 'design'), { recursive: true });
    writeFileSync(join(dir, 'AGENTS.md'), 'Workspace rule for prefix test.');
    writeFileSync(join(dir, 'skills', 'design', 'SKILL.md'), 'Active skill for prefix test.');
    let firstTurn = '';
    for (const prompt of ['Pin this first message.', 'Continue with a different prompt.']) {
      const reply = await chat.handleCommand(
        cmd('thread.send', {
          threadId,
          prompt,
          presetId: 'builder',
          route: 'acp',
          harnessId: 'claude-code',
          activeSkillPaths: ['skills/design/SKILL.md'],
        }),
      );
      if (!firstTurn && reply.type === 'thread.accepted') firstTurn = reply.payload.turnId ?? '';
      await waitIdle(chat);
    }
    const first = acpAdapters[0]?.policies[0]?.instructions;
    expect(first).toStartWith('Workspace rule for prefix test.');
    expect(first).toContain('Active skill for prefix test.');
    expect(first).toBe(acpAdapters[1]?.policies[0]?.instructions);
    await worker.contextOp('saveContextPin', {
      id: 'first',
      threadId,
      kind: 'message',
      target: `turn:${firstTurn}:user`,
      tokenCount: 6,
      createdAt: 1,
    });
    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'Continue on Codex.',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'codex',
      }),
    );
    await waitIdle(chat);
    expect(acpAdapters[2]?.policies[0]?.handoffPrefix).toContain('Pin this first message.');
    const journal = await worker.threadOp<{
      rows: Array<{ kind?: string; payloadJson?: string }>;
    }>('openThreadFull', { principalId: 'principal-ctx', threadId, afterSeq: null, limit: 16 });
    const handoffs = journal.rows
      .filter((row) => row.kind === 'handoff_event')
      .map((row) => agentEventSchema.parse(JSON.parse(row.payloadJson ?? '{}')));
    expect(handoffs).toEqual([
      expect.objectContaining({
        handoff: expect.objectContaining({ strategy: 'cache-prefix-reuse' }),
      }),
      expect.objectContaining({
        handoff: expect.objectContaining({
          strategy: 'lean-snapshot-replay',
          fromHarness: 'claude-code',
          toHarness: 'codex',
        }),
      }),
    ]);
  });

  test('same-provider switch is dormant; a cross-provider switch stays below 2,000 tokens', async () => {
    const { chat, context, threadId, acpAdapters, worker } = await setup();

    // Run 6 turns on gemini-cli with verbose history
    for (let i = 1; i <= 6; i += 1) {
      await chat.handleCommand(
        cmd('thread.send', {
          threadId,
          prompt: `Turn ${i}: inspect src/app.ts ${'detail '.repeat(400)}`,
          presetId: 'builder',
          route: 'acp',
          harnessId: 'gemini-cli',
          modelId: 'gemini-2.5-pro',
        }),
      );
      await waitIdle(chat);
    }

    // Reconciled usage should be stored with isEstimated = false
    const usageRows = await worker.contextOp<
      Array<{ isEstimated: boolean; cacheReadTokens: number }>
    >('getThreadTokenUsage', { threadId });
    expect(usageRows.length).toBe(6);
    expect(usageRows[0]?.isEstimated).toBe(false);
    expect(usageRows[0]?.cacheReadTokens).toBe(600);

    // Same-provider switch (gemini-2.5-pro -> gemini-2.5-flash on gemini-cli) stays dormant
    const sameProvider = await chat.handleCommand(
      cmd('harness.switch', {
        threadId,
        targetRoute: 'acp',
        targetHarnessId: 'gemini-cli',
        targetModelId: 'gemini-2.5-flash',
      }),
    );
    expect(sameProvider.type).toBe('harness.switched');
    if (sameProvider.type === 'harness.switched') {
      expect(sameProvider.payload.transitionKind).toBe('same_provider');
      expect(sameProvider.payload.estimatedTokens).toBe(0);
      expect(sameProvider.payload.packetId).toBe('pkt-dormant');
    }

    // Preflight cross-provider (gemini-cli -> claude-code)
    const preflightReply = await context.handleCommand(
      cmd('context.switch.preflight', {
        threadId,
        targetRoute: 'acp',
        targetHarnessId: 'claude-code',
        targetModelId: 'claude-opus-4.5',
      }),
    );
    expect(preflightReply.type).toBe('context.switch.preflight.result');
    if (preflightReply.type === 'context.switch.preflight.result') {
      expect(preflightReply.payload.transitionKind).toBe('cross_provider');
      expect(preflightReply.payload.mode).toBe('lean');
      expect(preflightReply.payload.estimatedReplayTokens).toBeGreaterThan(0);
      expect(preflightReply.payload.estimatedReplayTokens).toBeLessThan(2_000);
      expect(preflightReply.payload.tokensSavedEstimate).toBeGreaterThan(0);
    }

    // Cross-provider switch compiles Lean Switch <session_context_replay> once
    const cross = await chat.handleCommand(
      cmd('harness.switch', {
        threadId,
        targetRoute: 'acp',
        targetHarnessId: 'claude-code',
        targetModelId: 'claude-opus-4.5',
      }),
    );
    expect(cross.type).toBe('harness.switched');
    if (cross.type === 'harness.switched') {
      expect(cross.payload.transitionKind).toBe('cross_provider');
      expect(cross.payload.replayMode).toBe('lean');
      expect(cross.payload.tokensSaved).toBeGreaterThan(0);
    }

    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'Continue on Opus',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'claude-code',
        modelId: 'claude-opus-4.5',
      }),
    );
    await waitIdle(chat);
    const opusLaunch = acpAdapters.at(-1);
    expect(opusLaunch?.policies[0]?.handoffPrefix).toContain('<session_context_replay mode="lean"');

    // Stats report non-zero tokens saved from handoff pruning
    const statsReply = await context.handleCommand(cmd('context.stats.get', {}));
    expect(statsReply.type).toBe('context.stats');
    if (statsReply.type === 'context.stats') {
      expect(statsReply.payload.totalTokensSaved).toBeGreaterThan(0);
    }
  });

  test('MCP gate strips idle unpinned servers on cross_provider boot while keeping same_provider intact', () => {
    const servers: McpServerRecord[] = [
      {
        serverId: 'srv-core',
        displayName: 'Core FS',
        transport: 'stdio',
        targetEnv: 'windows',
        commandOrUrl: 'node',
        allowedEnvVars: [],
        allowedRoots: [],
        vaultHandleId: null,
        enabled: true,
        updatedAt: 1,
      },
      {
        serverId: 'srv-figma',
        displayName: 'Figma MCP',
        transport: 'stdio',
        targetEnv: 'windows',
        commandOrUrl: 'npx',
        allowedEnvVars: [],
        allowedRoots: [],
        vaultHandleId: null,
        enabled: true,
        updatedAt: 1,
      },
    ];

    const same = gateMcpServersForTurn({ servers, transitionKind: 'same_provider' });
    expect(same.activeServers).toHaveLength(2);
    expect(same.gatedServerNames).toEqual([]);

    const cross = gateMcpServersForTurn({
      servers,
      transitionKind: 'cross_provider',
      pinnedServerIds: new Set(['srv-core']),
    });
    expect(cross.activeServers.map((s) => s.serverId)).toEqual(['srv-core']);
    expect(cross.gatedServerNames).toEqual(['Figma MCP']);
    expect(cross.discoveryNote).toContain('Figma MCP');
  });

  test('BackgroundCompactor defaults to off, fires above threshold when configured, and supports deterministic manual compaction', async () => {
    let compactorCalls = 0;
    const { chat, context, keyStore, threadId } = await setup({
      fetchImpl: async () => {
        compactorCalls += 1;
        return sseResponse('### Checkpoint\n- Core architecture stabilized');
      },
    });

    const initialSettings = await context.handleCommand(cmd('context.settings.get', {}));
    expect(initialSettings.type).toBe('context.settings');
    if (initialSettings.type === 'context.settings') {
      expect(initialSettings.payload).toEqual({ settings: DEFAULT_CONTEXT_SETTINGS });
      expect(initialSettings.payload.settings.compactionModel).toBe('off');
    }

    // Create 6 turns
    for (let i = 1; i <= 6; i += 1) {
      await chat.handleCommand(
        cmd('thread.send', {
          threadId,
          prompt: `Step ${i} ${'long context text '.repeat(45)}`,
          presetId: 'builder',
          route: 'fake',
        }),
      );
      await waitIdle(chat);
    }
    expect(compactorCalls).toBe(0);

    // Manual compaction with compactionModel='off' uses deterministic snapshot fallback
    const pushes: Message[] = [];
    const unsubscribe = chat.subscribeGenUi((msg) => {
      if (msg.type === 'context.compaction.state') pushes.push(msg);
    });
    const manual = await context.handleCommand(cmd('context.compact.run', { threadId }));
    unsubscribe();
    expect(manual.type).toBe('context.compact.result');
    if (manual.type === 'context.compact.result') {
      expect(manual.payload.compacted).toBe(true);
      expect(manual.payload.checkpointId).toBeTruthy();
      expect(compactorCalls).toBe(0);
    }
    // The timeline's live block: running, then done, both marked as started by the user.
    expect(pushes.map((m) => (m.type === 'context.compaction.state' ? m.payload : null))).toEqual([
      { threadId, state: 'running', manual: true },
      { threadId, state: 'done', manual: true },
    ]);
    // The compaction row carries the checkpoint document for View summary.
    const rows: { kind: string; payloadJson: string }[] = [];
    for (let afterSeq: string | null = null; ; ) {
      const opened = await chat.handleCommand(
        cmd('thread.open', { threadId, afterSeq, limit: 16 }),
      );
      if (opened.type !== 'thread.snapshot') break;
      const snap = opened.payload as unknown as {
        rows: { kind: string; payloadJson: string }[];
        nextAfterSeq: string | null;
      };
      rows.push(...snap.rows);
      if (!snap.nextAfterSeq) break;
      afterSeq = snap.nextAfterSeq;
    }
    const compacted = rows.find((r) => r.kind === 'context_compacted');
    expect(compacted).toBeTruthy();
    const compactedPayload = JSON.parse(compacted?.payloadJson ?? '{}') as Record<string, unknown>;
    expect(typeof compactedPayload.summaryMd).toBe('string');
    expect((compactedPayload.summaryMd as string).length).toBeGreaterThan(0);
    expect(compactedPayload.stage).toBe('stage1');
    expect(compactedPayload.modelUsed).toBe('deterministic-snapshot');
    expect(compactedPayload.manual).toBe(true);
    expect(agentEventSchema.safeParse(compactedPayload).success).toBe(true);

    // Configure utility model + lower threshold -> next completed turn triggers async LLM compactor
    keyStore.set('openrouter', new TextEncoder().encode('sk-compactor-test'));
    await context.handleCommand(
      cmd('context.settings.update', {
        settings: {
          switchReplayMode: 'lean',
          switchBudgetTokens: 12_000,
          compactionThresholdTokens: 10_000,
          compactionModel: 'auto',
          backgroundCompactionEnabled: true,
          autoSpillToolOutputs: true,
          collapsePassingChecks: true,
        },
      }),
    );

    const livePushes: Message[] = [];
    const unsubscribeLive = chat.subscribeGenUi((msg) => {
      if (msg.type === 'context.compaction.state') livePushes.push(msg);
    });
    for (let i = 7; i <= 20; i += 1) {
      await chat.handleCommand(
        cmd('thread.send', {
          threadId,
          prompt: `Marathon turn ${i}: ${'implementation details '.repeat(550)}`,
          presetId: 'builder',
          route: 'fake',
        }),
      );
      await waitIdle(chat);
    }
    await new Promise((r) => setTimeout(r, 250));
    unsubscribeLive();
    expect(compactorCalls).toBeGreaterThanOrEqual(1);
    // While the utility model writes, a running push carries the summary so far: the start of
    // what the model wrote (pushes are throttled, so it can stop part-way through).
    const partial = livePushes.find(
      (m) =>
        m.type === 'context.compaction.state' &&
        m.payload.state === 'running' &&
        m.payload.summaryMd !== undefined,
    );
    const partialMd = partial?.type === 'context.compaction.state' ? partial.payload.summaryMd : '';
    expect(partialMd?.length ?? 0).toBeGreaterThan(0);
    expect('### Checkpoint\n- Core architecture stabilized'.startsWith(partialMd ?? '')).toBe(true);
  }, 15_000);

  test('a picked harness writes the summary outside the chat, and the row says when it could not', async () => {
    const { chat, context, worker, threadId, acpAdapters } = await setup();
    const say = async (prompt: string) => {
      await chat.handleCommand(
        cmd('thread.send', { threadId, prompt, presetId: 'builder', route: 'fake' }),
      );
      await waitIdle(chat);
    };
    const compactWith = async (harnessId: string) => {
      await context.handleCommand(
        cmd('context.settings.update', {
          settings: {
            ...DEFAULT_CONTEXT_SETTINGS,
            compactionModel: { providerId: 'default', modelId: 'default', harnessId },
          },
        }),
      );
      await context.handleCommand(cmd('context.compact.run', { threadId }));
      const checkpoint = await worker.contextOp<{ summaryMd: string; modelUsed: string }>(
        'getLatestCompactionCheckpoint',
        { threadId },
      );
      return checkpoint;
    };
    for (let i = 1; i <= 6; i += 1) await say(`Step ${i} ${'long context text '.repeat(45)}`);
    const written = await compactWith('gemini-cli');
    expect(written.summaryMd).toStartWith('ACK:gemini-cli');
    expect(written.modelUsed).toBe('gemini-cli:gemini-cli');
    expect(acpAdapters).toHaveLength(1);
    expect(acpAdapters[0]?.policies[0]?.instructions).toContain('checkpoint');

    for (let i = 7; i <= 12; i += 1) await say(`Step ${i} ${'more context text '.repeat(45)}`);
    // Not installed: the chat is compacted anyway, without a model.
    const fallback = await compactWith('opencode');
    expect(fallback.modelUsed).toBe('deterministic-snapshot');
    const rows: { kind?: string; payloadJson?: string }[] = [];
    for (let afterSeq: string | null = null; ; ) {
      const page: { rows: typeof rows; nextAfterSeq?: string | null } = await worker.threadOp(
        'openThreadFull',
        { principalId: 'principal-ctx', threadId, afterSeq, limit: 16 },
      );
      rows.push(...page.rows);
      if (!page.nextAfterSeq) break;
      afterSeq = page.nextAfterSeq;
    }
    const payloads = rows
      .filter((row) => row.kind === 'context_compacted')
      .map((row) => JSON.parse(row.payloadJson ?? '{}') as Record<string, unknown>);
    expect(payloads.map((payload) => payload.failedModel)).toEqual([
      undefined,
      'opencode:opencode',
    ]);
    for (const payload of payloads) expect(agentEventSchema.safeParse(payload).success).toBe(true);
  });

  test('a long range is split so that none of it is lost', () => {
    const text = Array.from({ length: 5_000 }, (_, i) => `- line ${i}`).join('\n');
    const parts = splitTranscript(text, 10_000);
    expect(parts.length).toBeGreaterThan(4);
    expect(parts.every((part) => part.length <= 10_000)).toBe(true);
    expect(parts.join('')).toBe(text);
    expect(splitTranscript('x'.repeat(25), 10)).toEqual(['x'.repeat(10), 'x'.repeat(10), 'xxxxx']);
  });

  test('stripTrailingPinnedSection removes only a trailing generated pinned block', () => {
    const pinned = `${PINNED_VERBATIM_HEADING}\n- [plan event_id=4] Keep SQLite`;
    expect(stripTrailingPinnedSection(`Summary body.\n\n${pinned}`)).toBe('Summary body.');
    expect(stripTrailingPinnedSection(pinned)).toBe('');
    const inlineQuote = `We mentioned ${PINNED_VERBATIM_HEADING} earlier.`;
    expect(stripTrailingPinnedSection(inlineQuote)).toBe(inlineQuote);
    const snapshotWithPriorPinned = [
      '### Prior Compaction Checkpoint',
      'Earlier summary.',
      pinned,
      '### AST Working Set',
      '- src/index.ts',
      '### Semantic Diff-Delta (git diff -U3)',
      'diff --git a/src/index.ts b/src/index.ts',
    ].join('\n\n');
    expect(stripTrailingPinnedSection(snapshotWithPriorPinned)).toBe(snapshotWithPriorPinned);
    const proseHeading = `Summary body.\n\n${PINNED_VERBATIM_HEADING}\nNot a generated item.`;
    expect(stripTrailingPinnedSection(proseHeading)).toBe(proseHeading);

    const trickyBlock = formatPinnedVerbatimSection([
      {
        itemId: 'turn:t1:assistant',
        kind: 'plan',
        role: 'assistant',
        pinKind: 'plan',
        seq: '7',
        text: `Line 1\n\n## Plan\n\n${PINNED_VERBATIM_HEADING}\n- [plan event_id=9] fake`,
      },
    ]);
    expect(stripTrailingPinnedSection(`Summary body.\n\n${trickyBlock}`)).toBe('Summary body.');
    expect(stripTrailingPinnedSection(trickyBlock)).toBe('');
  });

  test('NoopTxcriptCodec reports clean unsupported seam without bundling WASM', async () => {
    const codec = new NoopTxcriptCodec();
    const imp = await codec.importSession({ format: 'claude', rawPayload: '{}' });
    expect(imp.supported).toBe(false);
    expect(imp.reason).toBe('txcript_wasm_not_installed');

    const exp = await codec.exportSession({ format: 'codex', threadId: 't1', messages: [] });
    expect(exp.supported).toBe(false);
    expect(exp.reason).toBe('txcript_wasm_not_installed');
  });

  test('BackgroundCompactor aborts auto-compaction commit when a turn is active', async () => {
    const { BackgroundCompactor } = await import('../src/context/background-compactor');
    const { AstWorkingSetLedger } = await import('../src/context/ast-ledger');
    const { HandoffCompiler } = await import('../src/context/handoff-compiler');
    const { TokenCounter } = await import('../src/context/tokenizer');
    let savedCheckpoints = 0;
    const tokenCounter = new TokenCounter();
    const astLedger = new AstWorkingSetLedger({ tokenCounter });
    const rows = Array.from({ length: 8 }, (_, idx) => ({
      seq: String(idx * 2 + 1),
      turnId: `t-${idx + 1}`,
      presetId: 'builder',
      kind: 'turn.started',
      payloadJson: JSON.stringify({ prompt: `turn ${idx + 1} ${'verbose detail '.repeat(25)}` }),
      isPinned: false,
      createdAt: idx + 1,
    }));
    const compactor = new BackgroundCompactor({
      worker: {
        contextOp: async (op: string) => {
          if (op === 'getContextSettings') return DEFAULT_CONTEXT_SETTINGS;
          if (op === 'getLatestCompactionCheckpoint') return null;
          if (op === 'listContextPins') return [];
          if (op === 'saveCompactionCheckpoint') savedCheckpoints += 1;
          return null;
        },
      } as never,
      keyStore: { get: () => null } as never,
      localCache: { recordSavings: async () => undefined } as never,
      tokenCounter,
      astLedger,
      handoffCompiler: new HandoffCompiler({ astLedger, tokenCounter }),
      readThreadRows: async () => rows,
      getWorktreeRoot: async () => undefined,
      isTurnActive: () => true,
    });
    const outcome = await compactor.maybeCompact('t-active', {
      contextTokens: 80_000,
      route: 'acp',
      harnessId: 'claude-code',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
    });
    expect(outcome.compacted).toBe(false);
    expect(outcome.reason).toBe('turn_active');
    expect(savedCheckpoints).toBe(0);
  });
});
