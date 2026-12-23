import { afterEach, describe, expect, test } from 'bun:test';
import {
  BUILTIN_PROVIDERS,
  type HarnessSummary,
  type PlanAccess,
  type PlanHarnessAccess,
  type ProviderRecord,
} from '@usagii/shared';
import { missingKey, modelCatalog } from '../src/lib/model-catalog';
import { createNoopProviderIpc } from '../src/lib/noop-ipc';
import { createProviderSession, type ProviderSession } from '../src/lib/provider-session';

function plan(overrides: Partial<PlanHarnessAccess> = {}): PlanAccess {
  return {
    providerId: 'chatgpt-subscription',
    locked: null,
    harnesses: [
      {
        harnessId: 'opencode',
        relation: 'partner',
        chosen: true,
        installed: true,
        signIn: 'signed_in',
        locked: null,
        sourceUrl: null,
        checkedOn: null,
        signInCommand: 'opencode auth login openai',
        models: [{ modelId: 'openai/gpt-6-sol', displayName: 'gpt-6-sol' }],
        ...overrides,
      },
    ],
  };
}

const chatGpt = (overrides: Partial<ProviderRecord> = {}): ProviderRecord => {
  const base = BUILTIN_PROVIDERS.find((p) => p.providerId === 'chatgpt-subscription');
  if (!base) throw new Error('missing seed');
  return {
    ...base,
    enabled: true,
    useWith: 'codex',
    useWiths: ['codex', 'opencode'],
    ...overrides,
  };
};

describe('plan models in the picker', () => {
  const rows = (access: PlanAccess, provider = chatGpt(), harnessId = 'opencode') =>
    modelCatalog({ route: 'acp', harnessId, providers: [provider], planAccess: [access] });

  test('are offered under the chosen, signed-in harness and carry the plan id', () => {
    expect(rows(plan())).toEqual([
      expect.objectContaining({
        modelId: 'openai/gpt-6-sol',
        providerId: 'chatgpt-subscription',
        provider: chatGpt().displayName,
      }),
    ]);
    expect(rows(plan(), chatGpt(), 'pi')).toEqual([]);
  });

  test('are hidden unless chosen, signed in, unlocked and enabled', () => {
    for (const signIn of ['signed_out', 'signing_in', 'unknown'] as const) {
      expect(rows(plan({ signIn }))).toEqual([]);
    }
    expect(rows(plan({ chosen: false }))).toEqual([]);
    expect(rows(plan({ locked: 'not_supported_yet' }))).toEqual([]);
    expect(rows(plan(), chatGpt({ enabled: false }))).toEqual([]);
  });

  test('the own harness loses its models once the plan is taken away from it', () => {
    const codex = {
      harnessId: 'codex',
      displayName: 'Codex',
      availability: 'available',
      blocker: null,
      verifiedVersion: '1.0',
      enforceableReadOnly: true,
      isCustom: false,
      supportsModel: true,
      supportsEffort: true,
      customEndpointStyles: [],
      models: [{ modelId: 'gpt-5', displayName: 'GPT-5', provider: 'OpenAI' }],
    } satisfies HarnessSummary;
    const list = (useWiths: string[]) =>
      modelCatalog({
        route: 'acp',
        harnessId: 'codex',
        harnesses: [codex],
        providers: [chatGpt({ useWiths })],
      });
    expect(list(['codex', 'opencode'])).toHaveLength(1);
    expect(list(['opencode'])).toEqual([]);
  });

  test('a plan never asks for an API key', () => {
    expect(
      missingKey({
        route: 'acp',
        providerId: 'chatgpt-subscription',
        providers: [chatGpt({ hasKey: false })],
      }),
    ).toBeNull();
  });
});

describe('provider session: plan access', () => {
  let session: ProviderSession | undefined;
  afterEach(() => session?.dispose());

  test('loads after the roster, tracks a sign-in, and keeps the last state when a read fails', async () => {
    const calls: string[] = [];
    let answer: PlanAccess = plan({ signIn: 'signed_out', models: [] });
    let fail = false;
    session = createProviderSession({
      ...createNoopProviderIpc(),
      async getPlanAccess(refresh) {
        calls.push(`get:${refresh}`);
        if (fail) throw new Error('offline');
        return { access: [answer] };
      },
      async startPlanSignIn(providerId, harnessId) {
        calls.push(`start:${providerId}:${harnessId}`);
        answer = plan({ signIn: 'signing_in', models: [] });
        return { access: [answer] };
      },
    });
    await session.load();
    await Bun.sleep(0);
    expect(session.planAccess()[0]?.harnesses[0]?.signIn).toBe('signed_out');
    await session.startPlanSignIn('chatgpt-subscription', 'opencode');
    expect(session.planAccess()[0]?.harnesses[0]?.signIn).toBe('signing_in');
    answer = plan();
    await session.refreshPlanAccess();
    expect(session.planAccess()[0]?.harnesses[0]?.signIn).toBe('signed_in');
    fail = true;
    await session.refreshPlanAccess();
    expect(session.planAccess()[0]?.harnesses[0]?.signIn).toBe('signed_in');
    expect(calls).toEqual([
      'get:false',
      'start:chatgpt-subscription:opencode',
      'get:true',
      'get:true',
    ]);
  });

  test('a late answer never replaces a newer one', async () => {
    const resolvers: ((value: { access: PlanAccess[] }) => void)[] = [];
    session = createProviderSession({
      ...createNoopProviderIpc(),
      getPlanAccess: () => new Promise((resolve) => resolvers.push(resolve)),
    });
    const first = session.refreshPlanAccess();
    const second = session.refreshPlanAccess();
    resolvers[1]?.({ access: [plan()] });
    await second;
    resolvers[0]?.({ access: [plan({ signIn: 'signed_out' })] });
    await first;
    expect(session.planAccess()[0]?.harnesses[0]?.signIn).toBe('signed_in');
  });
});
