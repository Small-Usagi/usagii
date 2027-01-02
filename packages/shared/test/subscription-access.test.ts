import { describe, expect, test } from 'bun:test';
import {
  allowedHarnessesForSubscription,
  BUILTIN_HARNESS_MANIFESTS,
  BUILTIN_PROVIDERS,
  cloudHarness,
  decodeMessage,
  isPlanPartnerModel,
  ownHarnessForSubscription,
  planAccessSchema,
  planHarnessEntries,
  planLockReason,
  planPartner,
  SUBSCRIPTION_HARNESS_ENTRIES,
  subscriptionProviderForHarness,
} from '../src/index';

describe('subscription harness allowlist', () => {
  test('lists the own harness first, then only launchable partners', () => {
    expect(allowedHarnessesForSubscription('chatgpt-subscription')).toEqual([
      'codex',
      'opencode',
      'pi',
    ]);
    expect(allowedHarnessesForSubscription('github-copilot')).toEqual(['copilot-cli', 'opencode']);
    expect(allowedHarnessesForSubscription('claude-subscription')).toEqual(['claude-code']);
    expect(allowedHarnessesForSubscription('gemini-subscription')).toEqual(['antigravity']);
    expect(allowedHarnessesForSubscription('grok-subscription')).toEqual([
      'grok-build',
      'opencode',
    ]);
    expect(allowedHarnessesForSubscription('muse-subscription')).toEqual(['muse-code']);
    expect(allowedHarnessesForSubscription('opencode-go')).toEqual(['opencode']);
    expect(allowedHarnessesForSubscription('kiro')).toEqual(['kiro-cli']);
    expect(allowedHarnessesForSubscription('devin')).toEqual(['devin']);
    expect(allowedHarnessesForSubscription('augment')).toEqual(['auggie']);
    expect(allowedHarnessesForSubscription('perch')).toEqual(['perch']);
  });

  test('fails closed for unlisted plans, harnesses and prototype keys', () => {
    for (const id of ['openai', 'nope', 'toString', '__proto__', 'constructor']) {
      expect(allowedHarnessesForSubscription(id)).toEqual([]);
      expect(planPartner(id, 'opencode')).toBeNull();
    }
    expect(planPartner('chatgpt-subscription', 'cline')).toBeNull();
    expect(planPartner('claude-subscription', 'opencode')).toBeNull();
    expect(planPartner('gemini-subscription', 'opencode')).toBeNull();
    // Allowed by OpenAI, but not launchable from Usagii yet.
    expect(planPartner('chatgpt-subscription', 'hermes')).toBeNull();
    // The own harness never takes the partner path.
    expect(planPartner('chatgpt-subscription', 'codex')).toBeNull();
    expect(planPartner(null, null)).toBeNull();
  });

  test('every entry has one own harness, a known manifest and a source for each partner', () => {
    const manifests = new Set(BUILTIN_HARNESS_MANIFESTS.map((m) => m.harnessId));
    const providers = new Set(BUILTIN_PROVIDERS.map((p) => p.providerId));
    for (const [providerId, entries] of Object.entries(SUBSCRIPTION_HARNESS_ENTRIES)) {
      expect(providers.has(providerId)).toBe(true);
      if (cloudHarness(providerId) === null) {
        expect(entries.filter((e) => e.relation === 'own')).toHaveLength(1);
        expect(entries[0]?.relation).toBe('own');
      }
      for (const entry of entries) {
        expect(manifests.has(entry.harnessId)).toBe(true);
        if (entry.relation !== 'partner') continue;
        expect(entry.sourceUrl).toMatch(/^https:\/\//);
        expect(entry.checkedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      }
    }
  });

  test('cloud providers run only in OpenCode, which signs in to them itself', () => {
    const ids = {
      'cloudflare-ai-gateway': 'cloudflare-ai-gateway',
      azure: 'azure',
      databricks: 'databricks',
      bedrock: 'amazon-bedrock',
    };
    for (const [providerId, integration] of Object.entries({ ...ids, vertex: 'google-vertex' })) {
      expect(allowedHarnessesForSubscription(providerId)).toEqual(['opencode']);
      expect(ownHarnessForSubscription(providerId)).toBeNull();
      expect(planLockReason(providerId)).toBe('single_harness');
      const cloud = cloudHarness(providerId);
      expect(cloud?.signIn.command).toBe(`opencode auth login ${integration}`);
      expect(cloud && isPlanPartnerModel(cloud.signIn, `${integration}/some.model:v1`)).toBe(true);
    }
    expect(cloudHarness('chatgpt-subscription')).toBeNull();
    expect(cloudHarness('nope')).toBeNull();
  });

  test('the reverse lookup returns only the plan that owns the harness', () => {
    expect(subscriptionProviderForHarness('codex')).toBe('chatgpt-subscription');
    expect(subscriptionProviderForHarness('opencode')).toBe('opencode-go');
    expect(subscriptionProviderForHarness('pi')).toBeNull();
    expect(ownHarnessForSubscription('github-copilot')).toBe('copilot-cli');
    expect(ownHarnessForSubscription('nope')).toBeNull();
  });

  test('partner models must belong to the plan sign-in', () => {
    const signIn = planPartner('chatgpt-subscription', 'opencode')?.signIn;
    if (!signIn) throw new Error('expected a partner');
    expect(isPlanPartnerModel(signIn, 'openai/gpt-6-sol')).toBe(true);
    expect(isPlanPartnerModel(signIn, 'openrouter/openai/gpt-6-sol')).toBe(false);
    expect(isPlanPartnerModel(signIn, 'openai/')).toBe(false);
    expect(isPlanPartnerModel(signIn, 'gpt-6-sol')).toBe(false);
  });

  test('plans without partners say why they are locked', () => {
    expect(planLockReason('claude-subscription')).toBe('vendor_own_apps_only');
    expect(planLockReason('grok-subscription')).toBeNull();
    expect(planLockReason('chatgpt-subscription')).toBeNull();
    expect(planHarnessEntries('chatgpt-subscription').map((e) => e.harnessId)).toContain('amp');
  });
});

describe('plan access frames', () => {
  const access = {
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
        sourceUrl: 'https://learn.chatgpt.com/docs/sign-in-with-chatgpt',
        checkedOn: '2026-12-23',
        signInCommand: 'opencode auth login openai',
        models: [{ modelId: 'openai/gpt-6-sol', displayName: 'gpt-6-sol' }],
      },
    ],
  };
  const frame = (type: string, payload: unknown) => ({ v: 1, id: 'm1', type, payload });

  test('round-trip through the protocol', () => {
    expect(decodeMessage(frame('provider.plan.access.get', { refresh: true })).type).toBe(
      'provider.plan.access.get',
    );
    expect(
      decodeMessage(
        frame('provider.plan.signin.start', {
          providerId: 'chatgpt-subscription',
          harnessId: 'opencode',
        }),
      ).type,
    ).toBe('provider.plan.signin.start');
    expect(decodeMessage(frame('provider.plan.access', { access: [access] })).type).toBe(
      'provider.plan.access',
    );
  });

  test('reject extra fields, so an account or token can never ride along', () => {
    const [harness] = access.harnesses;
    expect(
      planAccessSchema.safeParse({
        ...access,
        harnesses: [{ ...harness, accountLabel: 'someone' }],
      }).success,
    ).toBe(false);
  });
});
