import { describe, expect, test } from 'bun:test';
import {
  BUILTIN_PROVIDER_MODELS,
  BUILTIN_PROVIDERS,
  type HarnessSummary,
  type ModelRouteRecord,
  type PlanAccess,
  type ProviderRecord,
} from '@usagii/shared';
import {
  catalogWithHarnessDefault,
  harnessTabs,
  missingKey,
  modelCatalog,
  visibleHarnessTabs,
} from '../src/lib/model-catalog';

const geminiModel = {
  modelId: 'gemini-pro',
  displayName: 'Gemini Pro',
  provider: 'Google',
  default: true,
};

const gemini = {
  harnessId: 'gemini-cli',
  displayName: 'Gemini CLI',
  availability: 'available',
  blocker: null,
  verifiedVersion: '1.0',
  enforceableReadOnly: false,
  isCustom: false,
  supportsModel: true,
  supportsEffort: false,
  customEndpointStyles: [],
  models: [geminiModel],
} satisfies HarnessSummary;

describe('composer model catalog', () => {
  test('harness models use harness-scoped local favorites', () => {
    const isLocalFavorite = (id: string, target: { harnessId?: string | null }) =>
      id === 'fake-v1' || target.harnessId === 'gemini-cli';
    // The engine's test adapter is never offered.
    expect(modelCatalog({ route: 'fake', isLocalFavorite })).toEqual([]);
    const acp = { route: 'acp', harnesses: [gemini], isLocalFavorite } as const;
    expect(modelCatalog({ ...acp, harnessId: 'gemini-cli' })).toEqual([
      { ...geminiModel, favorite: true, reasoningEffort: 'unsupported' },
    ]);
    expect(modelCatalog({ ...acp, harnessId: 'unknown' })).toEqual([]);
  });

  test('saved OpenRouter models appear only on their assigned harness tab', () => {
    const base = BUILTIN_PROVIDERS.find((p) => p.providerId === 'openrouter');
    if (!base) throw new Error('Missing OpenRouter seed');
    const models = BUILTIN_PROVIDER_MODELS;
    const unbound = { ...base, models: [{ modelId: 'acme/model' }], hasKey: true };
    // Not bound to any harness: shown nowhere (there is no direct route any more).
    expect(
      modelCatalog({ route: 'acp', harnessId: 'opencode', models, providers: [unbound] }),
    ).toEqual([]);
    const providers = [{ ...unbound, useWith: 'opencode' }];
    expect(modelCatalog({ route: 'acp', harnessId: 'opencode', providers })).toContainEqual(
      expect.objectContaining({ modelId: 'acme/model', providerId: 'openrouter' }),
    );
    expect(
      modelCatalog({ route: 'acp', harnessId: 'gemini-cli', harnesses: [gemini], providers }),
    ).toEqual([{ ...geminiModel, favorite: false, reasoningEffort: 'unsupported' }]);
  });

  test('a built-in API provider bound to a harness lists registry routes, skipping hidden and retired ones and honouring favorites', () => {
    const openai = BUILTIN_PROVIDERS.find((p) => p.providerId === 'openai');
    const seed = BUILTIN_PROVIDER_MODELS.find((m) => m.providerId === 'openai');
    if (!openai || !seed) throw new Error('Missing OpenAI seed');
    const route = (modelId: string, patch: Partial<ModelRouteRecord> = {}): ModelRouteRecord => ({
      ...seed,
      routeId: `${seed.routeId}:${modelId}` as ModelRouteRecord['routeId'],
      modelId,
      displayName: modelId,
      ...patch,
    });
    const models = [
      route('visible'),
      route('starred', { favorite: true }),
      route('hidden', { hidden: true }),
      route('retired', { retired: true }),
      route('local-star'),
      { ...route('other-provider'), providerId: 'anthropic' },
    ];
    const providers = [{ ...openai, useWith: 'opencode', hasKey: true }];
    const catalog = modelCatalog({
      route: 'acp',
      harnessId: 'opencode',
      models,
      providers,
      isLocalFavorite: (id, target) => id === 'local-star' && target.harnessId === 'opencode',
    });
    expect(catalog.map((m) => [m.modelId, m.favorite])).toEqual([
      ['visible', false],
      ['starred', true],
      ['local-star', true],
    ]);
    expect(catalog[1]).toMatchObject({
      providerId: 'openai',
      routeId: `${seed.routeId}:starred`,
    });
    // Same provider, other harness tab: nothing.
    expect(
      modelCatalog({
        route: 'acp',
        harnessId: 'gemini-cli',
        harnesses: [gemini],
        models,
        providers,
      }).filter((m) => m.providerId),
    ).toEqual([]);
    // Without a key and with no saved models, the provider is skipped entirely.
    expect(
      modelCatalog({
        route: 'acp',
        harnessId: 'opencode',
        models,
        providers: [{ ...openai, useWith: 'opencode', hasKey: false }],
      }),
    ).toEqual([]);
  });

  test("a model without a route keeps the endpoint's own context window", () => {
    const base = BUILTIN_PROVIDERS.find((p) => p.providerId === 'openrouter');
    if (!base) throw new Error('Missing OpenRouter seed');
    const copied = {
      ...base,
      models: [{ modelId: 'acme/model', contextWindow: 32_768 }],
      hasKey: true,
      useWith: 'opencode',
    };
    expect(
      modelCatalog({ route: 'acp', harnessId: 'opencode', providers: [copied] }),
    ).toContainEqual(expect.objectContaining({ modelId: 'acme/model', windowSize: 32_768 }));
  });

  test('known OpenRouter capability takes precedence over manually added endpoint models', () => {
    const base = BUILTIN_PROVIDERS.find((p) => p.providerId === 'openrouter');
    const seed = BUILTIN_PROVIDER_MODELS.find((m) => m.providerId === 'openrouter');
    if (!base || !seed) throw new Error('Missing OpenRouter seed');
    const providers = [
      {
        ...base,
        useWith: 'opencode',
        models: [{ modelId: 'acme/plain' }, { modelId: 'acme/unknown' }],
        hasKey: true,
      },
    ];
    const models: ModelRouteRecord[] = [
      {
        ...seed,
        modelId: 'acme/plain',
        capabilities: { ...seed.capabilities, reasoningEffort: 'unsupported' },
      },
      {
        ...seed,
        modelId: 'acme/unknown',
        capabilities: { ...seed.capabilities, reasoningEffort: 'unknown' },
      },
    ];
    const catalog = modelCatalog({
      route: 'acp',
      harnessId: 'opencode',
      providers,
      models,
    });
    expect(catalog.map((model) => model.reasoningEffort)).toEqual(['unsupported', 'supported']);
  });

  test('OpenRouter offers every enabled catalog route Settings lists, not only its seeds', () => {
    const base = BUILTIN_PROVIDERS.find((p) => p.providerId === 'openrouter');
    const seed = BUILTIN_PROVIDER_MODELS.find((m) => m.providerId === 'openrouter');
    if (!base || !seed) throw new Error('Missing OpenRouter seed');
    const route = (modelId: string, extra: Partial<ModelRouteRecord> = {}): ModelRouteRecord => ({
      ...seed,
      routeId: `openrouter:${modelId}`,
      modelId,
      displayName: modelId,
      ...extra,
    });
    const catalog = modelCatalog({
      route: 'acp',
      harnessId: 'opencode',
      providers: [
        { ...base, useWith: 'opencode', hasKey: true, models: [{ modelId: 'acme/plain' }] },
      ],
      models: [
        route('acme/plain'),
        route('aion-labs/aion-2.0'),
        route('aion-labs/aion-3.0'),
        route('acme/hidden', { hidden: true }),
        route('acme/retired', { retired: true }),
      ],
    });
    expect(catalog.map((m) => m.modelId)).toEqual([
      'acme/plain',
      'aion-labs/aion-2.0',
      'aion-labs/aion-3.0',
    ]);
    expect(catalog.every((m) => m.providerId === 'openrouter')).toBe(true);

    // Without a key it has no models to pick.
    const noKey = modelCatalog({
      route: 'acp',
      harnessId: 'opencode',
      providers: [
        { ...base, useWith: 'opencode', hasKey: false, models: [{ modelId: 'acme/plain' }] },
      ],
      models: [route('aion-labs/aion-2.0')],
    });
    expect(noKey).toEqual([]);
  });

  test('OpenRouter deduplicates stored models and catalog routes across slug casing', () => {
    const base = BUILTIN_PROVIDERS.find((p) => p.providerId === 'openrouter');
    const seed = BUILTIN_PROVIDER_MODELS.find((m) => m.providerId === 'openrouter');
    if (!base || !seed) throw new Error('Missing OpenRouter seed');
    const catalog = modelCatalog({
      route: 'acp',
      harnessId: 'opencode',
      providers: [
        { ...base, useWith: 'opencode', hasKey: true, models: [{ modelId: 'Acme/Plain' }] },
      ],
      models: [
        {
          ...seed,
          routeId: 'openrouter:acme/plain',
          modelId: 'acme/plain',
          displayName: 'Acme Plain',
          capabilities: { ...seed.capabilities, reasoningEffort: 'unsupported' },
        },
        {
          ...seed,
          routeId: 'openrouter:acme/extra',
          modelId: 'acme/extra',
          displayName: 'Acme Extra',
        },
      ],
    });
    expect(catalog.map((m) => m.modelId)).toEqual(['Acme/Plain', 'acme/extra']);
    expect(catalog[0]?.reasoningEffort).toBe('unsupported');
  });

  describe('custom endpoint groups', () => {
    function endpoint(overrides: Partial<ProviderRecord>): ProviderRecord {
      const base = BUILTIN_PROVIDERS[0] as ProviderRecord;
      return {
        ...base,
        providerId: 'custom:acme',
        displayName: 'Acme',
        kind: 'custom',
        compatibility: 'openai-compatible',
        accessMode: 'api_key',
        apiStyle: 'openai',
        useWith: 'opencode',
        hasKey: true,
        models: [{ modelId: 'acme-fast' }, { modelId: 'acme-big', displayName: 'Acme Big' }],
        ...overrides,
      };
    }

    test('an endpoint-only adapter offers compatible endpoint models without native defaults', () => {
      const harness: HarnessSummary = {
        ...gemini,
        availability: 'unavailable',
        blocker: 'auth_required',
        endpointOnly: true,
        customEndpointStyles: ['openai'],
      };
      const rows = catalogWithHarnessDefault({
        tab: {
          id: harness.harnessId,
          harnessId: harness.harnessId,
          name: 'Adapter',
          route: 'acp',
          available: true,
        },
        harnesses: [harness],
        models: [],
        providers: [
          endpoint({ useWith: harness.harnessId }),
          endpoint({
            providerId: 'custom:wrong',
            useWith: harness.harnessId,
            apiStyle: 'anthropic',
          }),
        ],
        defaultModelId: 'default',
        defaultLabel: 'Default',
      });
      expect(rows.map((row) => row.providerId)).toEqual(['custom:acme', 'custom:acme']);
    });

    test('a harness that takes single providers lists only their models', () => {
      const harness: HarnessSummary = {
        ...gemini,
        availability: 'unavailable',
        blocker: 'auth_required',
        endpointOnly: true,
        customEndpointStyles: [],
        customEndpointProviders: ['custom:acme'],
      };
      const rows = modelCatalog({
        route: 'acp',
        harnessId: harness.harnessId,
        harnesses: [harness],
        models: [],
        providers: [
          endpoint({ useWith: harness.harnessId }),
          endpoint({ providerId: 'custom:other', useWith: harness.harnessId }),
        ],
      });
      expect([...new Set(rows.map((row) => row.providerId))]).toEqual(['custom:acme']);
    });

    test('legacy direct endpoints are not shown on any harness tab', () => {
      const providers = [
        endpoint({ useWith: 'direct' }),
        endpoint({ providerId: 'custom:other', useWith: 'gemini-cli' }),
      ];
      expect(
        modelCatalog({
          route: 'acp',
          harnessId: 'opencode',
          models: BUILTIN_PROVIDER_MODELS,
          providers,
        }),
      ).toEqual([]);
      const onGemini = modelCatalog({
        route: 'acp',
        harnessId: 'gemini-cli',
        harnesses: [gemini],
        models: BUILTIN_PROVIDER_MODELS,
        providers,
      });
      expect(onGemini.filter((m) => m.providerId).map((m) => m.providerId)).toEqual([
        'custom:other',
        'custom:other',
      ]);
    });

    test('harness-bound endpoints appear only on that harness tab, after its built-in models', () => {
      const providers = [
        endpoint({ providerId: 'custom:g', displayName: 'Gem GW', useWith: 'gemini-cli' }),
      ];
      const onHarness = modelCatalog({
        route: 'acp',
        harnessId: 'gemini-cli',
        harnesses: [gemini],
        providers,
      });
      expect(onHarness.map((m) => m.modelId)).toEqual(['gemini-pro', 'acme-fast', 'acme-big']);
      expect(onHarness[1]).toMatchObject({
        providerId: 'custom:g',
        provider: 'Gem GW',
        reasoningEffort: 'supported',
      });
      expect(
        modelCatalog({ route: 'acp', harnessId: 'other', harnesses: [gemini], providers }),
      ).toEqual([]);
    });

    test('changing useWith moves the models to the other harness tab (A3)', () => {
      const catalogFor = (useWith: string) => ({
        opencode: modelCatalog({
          route: 'acp',
          harnessId: 'opencode',
          models: BUILTIN_PROVIDER_MODELS,
          providers: [endpoint({ useWith })],
        }).filter((m) => m.providerId),
        gemini: modelCatalog({
          route: 'acp',
          harnessId: 'gemini-cli',
          harnesses: [gemini],
          providers: [endpoint({ useWith })],
        }).filter((m) => m.providerId),
      });
      expect(catalogFor('opencode').opencode).toHaveLength(2);
      expect(catalogFor('opencode').gemini).toHaveLength(0);
      expect(catalogFor('gemini-cli').opencode).toHaveLength(0);
      expect(catalogFor('gemini-cli').gemini).toHaveLength(2);
    });

    test('an endpoint that is off or has no key adds no models, unless it is local', () => {
      const hidden = modelCatalog({
        route: 'acp',
        harnessId: 'opencode',
        models: [],
        providers: [endpoint({ enabled: false })],
      });
      expect(hidden).toEqual([]);
      const noKey = modelCatalog({
        route: 'acp',
        harnessId: 'opencode',
        models: [],
        providers: [endpoint({ hasKey: false })],
      });
      expect(noKey).toEqual([]);
      const local = modelCatalog({
        route: 'acp',
        harnessId: 'opencode',
        models: [],
        providers: [endpoint({ hasKey: false, accessMode: 'local' })],
      });
      expect(local).toHaveLength(2);
    });

    test('same model id on two endpoints stays two rows with distinct providerIds', () => {
      const rows = modelCatalog({
        route: 'acp',
        harnessId: 'opencode',
        models: [],
        providers: [
          endpoint({ providerId: 'custom:a', displayName: 'A' }),
          endpoint({ providerId: 'custom:b', displayName: 'B' }),
        ],
      }).filter((m) => m.modelId === 'acme-fast');
      expect(rows.map((m) => m.providerId)).toEqual(['custom:a', 'custom:b']);
    });
  });

  describe('the own sign-in and the API of one vendor', () => {
    const seeds = ['google', 'openrouter', 'gemini-subscription'];
    const [google, openrouter, plan] = seeds.map((id) => {
      const seed = BUILTIN_PROVIDERS.find((p) => p.providerId === id);
      if (!seed) throw new Error(`Missing seed: ${id}`);
      return seed;
    }) as [ProviderRecord, ProviderRecord, ProviderRecord];
    const bound = (provider: ProviderRecord, harnessId: string): ProviderRecord => ({
      ...provider,
      models: [{ modelId: 'gemini-pro', displayName: 'Gemini Pro' }],
      hasKey: true,
      enabled: true,
      useWith: harnessId,
      useWiths: [harnessId],
    });
    const names = (harness: HarnessSummary, providers: readonly ProviderRecord[]) =>
      modelCatalog({
        route: 'acp',
        harnessId: harness.harnessId,
        harnesses: [harness],
        providers,
      }).map((m) => [m.providerId, m.provider, m.displayName, m.fullName]);

    test('only the API rows say "(API)", and only beside the sign-in', () => {
      expect(names(gemini, [bound(google, 'gemini-cli'), bound(openrouter, 'gemini-cli')])).toEqual(
        [
          [undefined, 'Google', 'Gemini Pro', undefined],
          ['google', 'Google (API)', 'Gemini Pro', 'Gemini Pro (API)'],
          ['openrouter', openrouter.displayName, 'Gemini Pro', undefined],
        ],
      );
      expect(names({ ...gemini, models: [] }, [bound(google, 'gemini-cli')])).toEqual([
        ['google', 'Google', 'Gemini Pro', undefined],
      ]);
    });

    test('a harness that lists no models of its own is known by its plan', () => {
      const antigravity = { ...gemini, harnessId: 'antigravity', models: [] };
      const api = bound(google, 'antigravity');
      expect(names(antigravity, [api, plan])[0]?.[1]).toBe('Google (API)');
      expect(names(antigravity, [api, { ...plan, enabled: false }])[0]?.[1]).toBe('Google');
    });

    test('a plan signed in through another harness counts, once it is chosen there', () => {
      const [openai, chatgpt] = ['openai', 'chatgpt-subscription'].map((id) =>
        BUILTIN_PROVIDERS.find((p) => p.providerId === id),
      );
      if (!openai || !chatgpt) throw new Error('Missing OpenAI seeds');
      const groups = (chosen: boolean) =>
        modelCatalog({
          route: 'acp',
          harnessId: 'opencode',
          harnesses: [{ ...gemini, harnessId: 'opencode', models: [] }],
          providers: [bound(openai, 'opencode'), { ...chatgpt, enabled: true }],
          planAccess: [
            {
              providerId: 'chatgpt-subscription',
              harnesses: [
                {
                  harnessId: 'opencode',
                  relation: 'partner',
                  chosen,
                  signIn: 'signed_in',
                  locked: null,
                  models: [{ modelId: 'openai/gpt-5', displayName: 'GPT-5', provider: 'OpenAI' }],
                },
              ],
            },
          ] as unknown as readonly PlanAccess[],
        }).map((m) => m.provider);
      expect(groups(true)).toEqual([chatgpt.displayName, 'OpenAI (API)']);
      expect(groups(false)).toEqual(['OpenAI']);
    });
  });

  describe('missingKey (composer note, D6)', () => {
    const acme = (patch: Partial<ProviderRecord> = {}): ProviderRecord => ({
      ...(BUILTIN_PROVIDERS[0] as ProviderRecord),
      providerId: 'custom:acme',
      displayName: 'Acme',
      kind: 'custom',
      accessMode: 'api_key',
      hasKey: false,
      ...patch,
    });
    const openrouter = BUILTIN_PROVIDERS.find(
      (p) => p.providerId === 'openrouter',
    ) as ProviderRecord;

    test('fake and key-free harness routes never need a key', () => {
      expect(missingKey({ route: 'fake', providers: [acme()] })).toBeNull();
      expect(missingKey({ route: 'acp', providers: [acme()] })).toBeNull();
    });

    test('OpenRouter bound to an ACP harness reports missing key until saved', () => {
      expect(
        missingKey({ route: 'acp', providerId: 'openrouter', providers: [openrouter] }),
      ).toEqual({
        providerId: 'openrouter',
        label: 'OpenRouter',
      });
      expect(
        missingKey({
          route: 'acp',
          providerId: 'openrouter',
          providers: [{ ...openrouter, hasKey: true }],
        }),
      ).toBeNull();
    });

    test('a selected endpoint reports its own missing key', () => {
      expect(missingKey({ route: 'acp', providerId: 'custom:acme', providers: [acme()] })).toEqual({
        providerId: 'custom:acme',
        label: 'Acme',
      });
      expect(
        missingKey({
          route: 'acp',
          providerId: 'custom:acme',
          providers: [acme({ hasKey: true })],
        }),
      ).toBeNull();
      expect(
        missingKey({
          route: 'acp',
          providerId: 'custom:acme',
          providers: [acme({ accessMode: 'local' })],
        }),
      ).toBeNull();
      // Unknown endpoint ids are the engine's problem (not_found), not a key note.
      expect(missingKey({ route: 'acp', providerId: 'custom:gone', providers: [] })).toBeNull();
    });
  });

  test('subscription harness built-in models carry iconId without setting providerId', () => {
    const claude = {
      ...gemini,
      harnessId: 'claude-code',
      displayName: 'Claude Code',
      models: [{ modelId: 'claude-sonnet-4-6', displayName: 'Sonnet 4.6', provider: 'Anthropic' }],
    } satisfies HarnessSummary;
    const [claudeRow] = modelCatalog({
      route: 'acp',
      harnessId: 'claude-code',
      harnesses: [claude],
    });
    expect(claudeRow?.iconId).toBe('anthropic');
    expect(claudeRow?.providerId).toBeUndefined();

    const copilot = {
      ...gemini,
      harnessId: 'copilot-cli',
      displayName: 'GitHub Copilot',
      models: [{ modelId: 'gpt-5', displayName: 'GPT-5', provider: 'GitHub Copilot' }],
    } satisfies HarnessSummary;
    const [copilotRow] = modelCatalog({
      route: 'acp',
      harnessId: 'copilot-cli',
      harnesses: [copilot],
    });
    expect(copilotRow?.iconId).toBe('github-copilot');
    expect(copilotRow?.providerId).toBeUndefined();
  });

  test('lists every ACP harness, including unavailable ones (never a test or direct route)', () => {
    expect(
      harnessTabs([gemini, { ...gemini, harnessId: 'other', availability: 'unavailable' }]),
    ).toEqual([
      {
        id: 'gemini-cli',
        name: 'Gemini CLI',
        route: 'acp',
        harnessId: 'gemini-cli',
        available: true,
      },
      { id: 'other', name: 'Gemini CLI', route: 'acp', harnessId: 'other', available: false },
    ]);
  });

  test('the picker follows saved order, appends new harnesses and always keeps the in-use tab', () => {
    const tabs = harnessTabs([
      gemini,
      { ...gemini, harnessId: 'new' },
      { ...gemini, harnessId: 'blocked', availability: 'unavailable' },
      { ...gemini, harnessId: 'offline', availability: 'unavailable' },
    ]);
    const preferences = { order: ['blocked', 'gemini-cli'], hidden: ['blocked'] };
    const visible = visibleHarnessTabs(tabs, preferences, 'blocked');
    expect(visible.map(({ id, available }) => [id, available])).toEqual([
      ['blocked', false],
      ['gemini-cli', true],
      ['new', true],
    ]);
    expect(visibleHarnessTabs(tabs, preferences, 'gone').map((tab) => tab.id)).toEqual([
      'gemini-cli',
      'new',
      'gone',
    ]);
  });
});
