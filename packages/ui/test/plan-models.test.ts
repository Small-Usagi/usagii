import { expect, test } from 'bun:test';
import type { HarnessModel, HarnessRosterEntry, ProviderRecord } from '@usagii/shared';
import { EFFORT_LEVEL_IDS, withEfforts } from '../src/components/chat/composer/effort-levels';
import { modelCatalog } from '../src/lib/model-catalog';
import type { ProviderSession } from '../src/lib/provider-session';
import {
  accountModels,
  planCommands,
  plansLeftOff,
  toAccount,
} from '../src/pages/settings/providers/provider-data';

const MODELS: HarnessModel[] = [
  {
    modelId: 'opus',
    displayName: 'Opus 5.6',
    provider: 'Anthropic',
    contextWindow: '1M',
    maxOutputTokens: 128_000,
    reasoningLevels: ['low', 'high'],
    inputModalities: ['text', 'image'],
    outputModalities: ['text'],
    toolCalls: true,
  },
  { modelId: 'old', displayName: 'Haiku 4.5', provider: 'Anthropic', reasoningLevels: [] },
  { modelId: 'new', displayName: 'New', provider: 'Anthropic' },
];

function session(options: { api: boolean; plan: boolean; signIn?: string }): ProviderSession {
  const base = { kind: 'builtin', models: [], hasKey: false, available: true };
  return {
    providers: () =>
      [
        { ...base, providerId: 'anthropic', accessMode: 'api_key', enabled: options.api },
        {
          ...base,
          providerId: 'claude-subscription',
          accessMode: 'subscription',
          enabled: options.plan,
          useWiths: ['claude-code'],
        },
      ] as unknown as ProviderRecord[],
    models: () => [],
    harnesses: () =>
      [
        {
          manifest: {
            harnessId: 'claude-code',
            certification: { state: 'available', blocker: null, verifiedVersion: '1.0.0' },
            models: MODELS,
          },
          binaryPath: 'C:\\bin\\claude-agent-acp.cmd',
        },
      ] as unknown as HarnessRosterEntry[],
    planAccess: () => [
      {
        providerId: 'claude-subscription',
        harnesses: [
          { harnessId: 'claude-code', signIn: options.signIn ?? 'signed_in', models: [] },
        ],
      },
    ],
  } as unknown as ProviderSession;
}

test('a signed-in plan left off while its vendor is on is found, a vendor that is off is not', () => {
  expect(plansLeftOff(session({ api: true, plan: false }))).toEqual(['claude-subscription']);
  expect(plansLeftOff(session({ api: true, plan: true }))).toEqual([]);
  expect(plansLeftOff(session({ api: false, plan: false }))).toEqual([]);
  expect(plansLeftOff(session({ api: true, plan: false, signIn: 'signed_out' }))).toEqual([]);
});

test('plan models show what they can do', () => {
  const live = session({ api: true, plan: true });
  const record = live.providers()[0];
  if (!record) throw new Error('missing');
  expect(accountModels(live, toAccount(record, live.providers()))[0]).toMatchObject({
    name: 'Opus 5.6',
    contextWindow: 1_000_000,
    maxOutput: 128_000,
    reasoning: ['low', 'high'],
    reads: ['text', 'image'],
    tools: true,
  });
});

test("the picker offers each model's own effort levels", () => {
  const rows = modelCatalog({
    route: 'acp',
    harnessId: 'claude-code',
    harnesses: [
      { harnessId: 'claude-code', supportsEffort: true, models: MODELS, customEndpointStyles: [] },
    ] as never,
  }).map(withEfforts);
  expect(rows.map((row) => row.efforts)).toEqual([
    ['default', 'low', 'high'],
    undefined,
    [...EFFORT_LEVEL_IDS],
  ]);
});

test('a cloud provider signs in and out of its own connection only', () => {
  const azure = { providerId: 'azure', accessMode: 'subscription' } as ProviderRecord;
  expect(planCommands(azure, false)).toMatchObject({
    connect: 'opencode auth login azure',
    disconnect: 'opencode auth logout azure',
  });
  expect(planCommands(azure, true)).toMatchObject({
    connect: 'opencode.cmd auth login azure',
    disconnect: 'opencode.cmd auth logout azure',
  });
});
