import { describe, expect, test } from 'bun:test';
import { BUILTIN_HARNESS_MANIFESTS, type ProviderRecord } from '@usagii/shared';
import type { LaunchResolution } from '../src/acp/registry';
import {
  applySubagentEndpoint,
  resolveSubagentCandidate,
  type SubagentCandidateDeps,
} from '../src/orchestrator/subagent-endpoint';

const PROVIDER = {
  providerId: 'custom:work',
  displayName: 'Work',
  baseUrl: 'https://models.example.com/v1',
  apiStyle: 'anthropic',
  models: [{ modelId: 'work-1' }],
} as unknown as ProviderRecord;

function launchOf(harnessId: string): LaunchResolution {
  const manifest = BUILTIN_HARNESS_MANIFESTS.find((entry) => entry.harnessId === harnessId);
  if (!manifest) throw new Error(`no manifest: ${harnessId}`);
  return { manifest, args: [] } as unknown as LaunchResolution;
}

/** Resolves one role model while only the providers in `on` can be used. */
async function resolve(
  model: { harnessId: string; providerId: string; modelId?: string },
  options: { on?: readonly ProviderRecord[]; parentProviderId?: string | null } = {},
) {
  const deps: SubagentCandidateDeps = {
    parentHarnessId: 'claude-code',
    parentProviderId: options.parentProviderId ?? null,
    disabledSubscriptions: new Set(),
    isDualAuthProvider: () => false,
    isSubscriptionHarnessDisabled: () => false,
    resolvePlanPartner: async () => undefined,
    resolveEndpoint: async (_route, _harnessId, providerId) => {
      if (!providerId) return undefined;
      const found = options.on?.find((provider) => provider.providerId === providerId);
      if (!found) throw new Error('not_found');
      return found;
    },
    resolveLaunch: async (harnessId) => launchOf(harnessId),
  };
  const found = await resolveSubagentCandidate(deps, {
    modelId: 'default',
    primary: true,
    ...model,
  });
  return found.map((candidate) => candidate.endpoint?.providerId ?? 'own login');
}

describe('resolveSubagentCandidate', () => {
  test('a provider that can be used is used', async () => {
    const picked = { harnessId: 'claude-code', providerId: 'custom:work' };
    expect(await resolve(picked, { on: [PROVIDER] })).toEqual(['custom:work']);
  });

  test('a picked provider that is off or removed never becomes the own login', async () => {
    for (const model of [
      { harnessId: 'claude-code', providerId: 'custom:work' },
      { harnessId: 'claude-code', providerId: 'openrouter' },
      { harnessId: 'codex', providerId: 'openrouter', modelId: 'openrouter/auto' },
      { harnessId: 'opencode', providerId: 'anthropic', modelId: 'claude-sonnet-4-5' },
    ]) {
      expect(await resolve(model)).toEqual([]);
    }
  });

  test('a provider the harness has no model for is skipped, so the next backup is tried', async () => {
    const bare = { ...PROVIDER, models: [] };
    const goose = { harnessId: 'goose', providerId: 'custom:work' };
    expect(await resolve(goose, { on: [bare] })).toEqual([]);
    expect(await resolve({ ...goose, modelId: 'work-2' }, { on: [bare] })).toEqual(['custom:work']);
    expect(await resolve(goose, { on: [PROVIDER] })).toEqual(['custom:work']);
  });

  test("the parent's provider is not swapped for the parent's own login either", async () => {
    const inherit = { harnessId: 'inherit', providerId: 'default' };
    const parentProviderId = 'custom:work';
    expect(await resolve(inherit, { parentProviderId })).toEqual([]);
    expect(await resolve(inherit, { parentProviderId, on: [PROVIDER] })).toEqual(['custom:work']);
    expect(await resolve(inherit)).toEqual(['own login']);
  });

  test('a provider that only names the own login runs on it', async () => {
    for (const model of [
      { harnessId: 'claude-code', providerId: 'default' },
      { harnessId: 'claude-code', providerId: 'claude-code' },
      { harnessId: 'claude-code', providerId: 'anthropic' },
      { harnessId: 'claude-code', providerId: 'claude-subscription' },
      { harnessId: 'codex', providerId: 'openai' },
      { harnessId: 'antigravity', providerId: 'google' },
      { harnessId: 'gemini-cli', providerId: 'google' },
      { harnessId: 'cursor-agent', providerId: 'cursor' },
      { harnessId: 'opencode', providerId: 'anthropic', modelId: 'anthropic/claude-sonnet-4-5' },
    ]) {
      expect(await resolve(model)).toEqual(['own login']);
    }
  });
});

test('a harness that cannot take the provider is refused, not started on its own login', () => {
  const manifest = BUILTIN_HARNESS_MANIFESTS.find((entry) => !entry.customEndpoint);
  const launch = { manifest, args: [] } as unknown as LaunchResolution;
  const controls = { modelId: 'some-model', effort: null };
  expect(applySubagentEndpoint(launch, undefined, null, controls, '')).toEqual({ launch });
  expect(() => applySubagentEndpoint(launch, PROVIDER, 'key', controls, '')).toThrow();
});
