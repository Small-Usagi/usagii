import { describe, expect, test } from 'bun:test';
import {
  COMPACTION_LIVE_SUMMARY_MAX_CHARS,
  type ContextSettings,
  type ProviderRecord,
} from '@usagii/shared';
import { BackgroundCompactor, LIVE_SUMMARY_INTERVAL_MS } from '../src/context/background-compactor';
import type { SqliteWorkerClient } from '../src/db/worker-client';
import { ProviderKeyStore } from '../src/providers/key-store';

type UtilityTarget = { readonly providerId: string; readonly endpoint: string } | null;

function openRouterRecord(enabled: boolean): ProviderRecord {
  return {
    providerId: 'openrouter',
    displayName: 'OpenRouter',
    kind: 'builtin',
    compatibility: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api',
    modelsEndpoint: '/api/v1/models',
    accessMode: 'api_key',
    accountAlias: 'OpenRouter',
    enabled,
    available: true,
    unavailableReason: null,
    updatedAt: 1,
    apiStyle: 'openai',
    useWith: 'direct',
    models: [],
    hasKey: false,
  } as unknown as ProviderRecord;
}

function compactorWith(providers: readonly ProviderRecord[], keyStore: ProviderKeyStore) {
  const worker = {
    providerOp: async (method: string) => (method === 'listProviders' ? providers : []),
  } as unknown as SqliteWorkerClient;
  return new BackgroundCompactor({
    worker,
    keyStore,
    localCache: {} as never,
    tokenCounter: {} as never,
    astLedger: {} as never,
    handoffCompiler: {} as never,
    readThreadRows: async () => [],
    getWorktreeRoot: async () => undefined,
  });
}

function resolveAuto(compactor: BackgroundCompactor): Promise<readonly UtilityTarget[]> {
  const settings = { compactionModel: 'auto' } as unknown as ContextSettings;
  return (
    compactor as unknown as {
      resolveUtilityTargets(s: ContextSettings): Promise<readonly UtilityTarget[]>;
    }
  ).resolveUtilityTargets(settings);
}

describe('background compactor auto fallback honours the stored enabled flag', () => {
  test('a disabled built-in OpenRouter with a stored key is not chosen', async () => {
    const keyStore = new ProviderKeyStore();
    keyStore.set('openrouter', new TextEncoder().encode('sk-disabled'));
    const compactor = compactorWith([openRouterRecord(false)], keyStore);
    expect(await resolveAuto(compactor)).toEqual([]);
  });

  test('an enabled built-in OpenRouter with a stored key returns ordered fallback candidates', async () => {
    const keyStore = new ProviderKeyStore();
    keyStore.set('openrouter', new TextEncoder().encode('sk-enabled'));
    const compactor = compactorWith([openRouterRecord(true)], keyStore);
    expect(await resolveAuto(compactor)).toEqual([
      {
        providerId: 'openrouter',
        endpoint: 'https://openrouter.ai/api/v1/chat/completions',
        modelId: 'anthropic/claude-haiku-4.5',
        apiKey: 'sk-enabled',
        keyOptional: false,
        verbatimModel: false,
      },
      {
        providerId: 'openrouter',
        endpoint: 'https://openrouter.ai/api/v1/chat/completions',
        modelId: 'google/gemini-2.5-flash',
        apiKey: 'sk-enabled',
        keyOptional: false,
        verbatimModel: false,
      },
      {
        providerId: 'openrouter',
        endpoint: 'https://openrouter.ai/api/v1/chat/completions',
        modelId: 'openai/gpt-4.1-mini',
        apiKey: 'sk-enabled',
        keyOptional: false,
        verbatimModel: false,
      },
    ] as unknown as readonly UtilityTarget[]);
  });

  test('without a stored OpenRouter key there is no fallback, enabled or not', async () => {
    const keyStore = new ProviderKeyStore();
    expect(await resolveAuto(compactorWith([openRouterRecord(true)], keyStore))).toEqual([]);
    expect(await resolveAuto(compactorWith([openRouterRecord(false)], keyStore))).toEqual([]);
  });
});

describe('background compactor live state', () => {
  test('a compaction with nothing to do sends no running or settle state', async () => {
    const states: string[] = [];
    const worker = {
      contextOp: async (method: string) =>
        method === 'getContextSettings' ? { compactionModel: 'off' } : null,
    } as unknown as SqliteWorkerClient;
    const compactor = new BackgroundCompactor({
      worker,
      keyStore: new ProviderKeyStore(),
      localCache: {} as never,
      tokenCounter: {} as never,
      astLedger: {} as never,
      handoffCompiler: {} as never,
      readThreadRows: async () => [],
      getWorktreeRoot: async () => undefined,
      onCompactionState: (_tid, state, manual) => states.push(`${state}:${manual}`),
    });
    const outcome = await compactor.compactNow('thread-1');
    expect(outcome.reason).toBe('too_few_turns');
    expect(states).toEqual([]);
  });

  test.each([
    [10, 'below_threshold'],
    // Over the threshold, but with nothing old enough to compact.
    [90_000, 'too_few_turns'],
  ])(
    'Compact pressed while the check after a reply of %i tokens runs is not refused',
    async (contextTokens, reason) => {
      const slow = Promise.withResolvers<void>();
      let reads = 0;
      const worker = {
        contextOp: async (method: string) => {
          if (method !== 'getContextSettings') return null;
          reads += 1;
          if (reads === 1) await slow.promise;
          return { compactionModel: 'off', compactionThresholdTokens: 45_000 };
        },
      } as unknown as SqliteWorkerClient;
      const compactor = new BackgroundCompactor({
        worker,
        keyStore: new ProviderKeyStore(),
        localCache: {} as never,
        tokenCounter: {} as never,
        astLedger: {} as never,
        handoffCompiler: { computeUncompactedTokens: () => 0 } as never,
        readThreadRows: async () => [],
        getWorktreeRoot: async () => undefined,
      });
      const check = compactor.maybeCompact('thread-1', { contextTokens, contextWindow: 100_000 });
      const manual = compactor.compactNow('thread-1');
      slow.resolve();
      expect((await check).reason).toBe(reason);
      // It got its turn: an empty chat has too few turns, instead of "already compacting".
      expect((await manual).reason).toBe('too_few_turns');
    },
  );

  test('Compact is refused when a reply started while it waited', async () => {
    const slow = Promise.withResolvers<void>();
    let reads = 0;
    const compactor = new BackgroundCompactor({
      worker: {
        contextOp: async () => {
          reads += 1;
          await slow.promise;
          return { compactionModel: 'off', compactionThresholdTokens: 45_000 };
        },
      } as unknown as SqliteWorkerClient,
      keyStore: new ProviderKeyStore(),
      localCache: {} as never,
      tokenCounter: {} as never,
      astLedger: {} as never,
      handoffCompiler: {} as never,
      readThreadRows: async () => [],
      getWorktreeRoot: async () => undefined,
    });
    let replying = false;
    const check = compactor.maybeCompact('thread-1', { contextTokens: 10, contextWindow: 100_000 });
    const manual = compactor.compactNow('thread-1', () => replying);
    replying = true;
    slow.resolve();
    expect((await check).reason).toBe('below_threshold');
    expect((await manual).reason).toBe('already_compacting');
    // It stopped before it read anything.
    expect(reads).toBe(1);
  });

  test('the summary being written is pushed as running, throttled, trimmed and capped', () => {
    const pushes: { state: string; summaryMd?: string }[] = [];
    let clock = 1_000;
    const compactor = new BackgroundCompactor({
      worker: {} as unknown as SqliteWorkerClient,
      keyStore: new ProviderKeyStore(),
      localCache: {} as never,
      tokenCounter: {} as never,
      astLedger: {} as never,
      handoffCompiler: {} as never,
      readThreadRows: async () => [],
      getWorktreeRoot: async () => undefined,
      now: () => clock,
      onCompactionState: (_tid, state, _manual, summaryMd) =>
        pushes.push(summaryMd === undefined ? { state } : { state, summaryMd }),
    });
    const notify = (
      compactor as unknown as {
        liveSummaryNotifier(threadId: string, manual: boolean): (text: string) => void;
      }
    ).liveSummaryNotifier('thread-1', true);
    notify('   ');
    notify('## Goal ');
    clock += LIVE_SUMMARY_INTERVAL_MS - 1;
    notify('## Goal\nShip');
    clock += 1;
    notify(`## Goal\nShip ${'x'.repeat(COMPACTION_LIVE_SUMMARY_MAX_CHARS)}`);
    expect(pushes).toHaveLength(2);
    expect(pushes[0]).toEqual({ state: 'running', summaryMd: '## Goal' });
    expect(pushes[1]?.summaryMd?.length).toBe(COMPACTION_LIVE_SUMMARY_MAX_CHARS);
  });
});
