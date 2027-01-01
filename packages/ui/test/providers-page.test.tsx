import { beforeEach, describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import {
  BUILTIN_PROVIDERS,
  type CustomProviderUpsert,
  type EndpointModel,
  type FetchModelsDiff,
  type ProviderRecord,
} from '@usagii/shared';
import { createSignal } from 'solid-js';
import { createI18n } from '../src/i18n/catalog';
import type { ProviderSession } from '../src/lib/provider-session';
import { ProvidersPage } from '../src/pages/settings/ProvidersPage';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import { IndexTabsHost } from '../src/primitives/tabs';
import { fakeInstalls } from './helpers/harness-installs';
import { flushMacrotasks } from './helpers/timing';

const settle = (): Promise<void> => flushMacrotasks(2);

const RECORD: ProviderRecord = {
  providerId: 'openrouter',
  displayName: 'OpenRouter',
  kind: 'builtin',
  compatibility: 'openai',
  baseUrl: 'https://openrouter.ai/api/v1',
  modelsEndpoint: '/models',
  accessMode: 'api_key',
  accountAlias: '',
  enabled: true,
  available: true,
  unavailableReason: null,
  updatedAt: 0,
  apiStyle: 'openai',
  useWith: 'opencode',
  useWiths: ['opencode'],
  models: [],
  hasKey: true,
};

const record = (change: Partial<ProviderRecord>): ProviderRecord => ({ ...RECORD, ...change });
const OPENAI = record({
  providerId: 'openai',
  displayName: 'OpenAI',
  baseUrl: 'https://api.openai.com',
  hasKey: false,
});

function mount(
  initial: readonly ProviderRecord[] = [RECORD],
  harnesses: readonly unknown[] = [],
  plans: readonly unknown[] = [],
) {
  const [providers, setProviders] = createSignal<ProviderRecord[]>([...initial]);
  const [diffs, setDiffs] = createSignal<Readonly<Record<string, FetchModelsDiff>>>({});
  const calls: [string, ...unknown[]][] = [];
  const patch = (id: string, change: Partial<ProviderRecord>): ProviderRecord => {
    setProviders((prev) => prev.map((p) => (p.providerId === id ? { ...p, ...change } : p)));
    return record({ ...change, providerId: id });
  };
  const session = {
    providers,
    models: () => [],
    harnesses: () => harnesses,
    planAccess: () => plans,
    busy: () => false,
    errorCode: () => null,
    lastDiff: (id: string) => diffs()[id],
    testResults: () => ({}),
    testingProviderId: () => null,
    bindingTargets: () => [
      { id: 'opencode', label: 'OpenCode' },
      { id: 'pi', label: 'Pi' },
    ],
    setProviderEnabled: async (id: string, enabled: boolean) => {
      calls.push(['setProviderEnabled', id, enabled]);
      return patch(id, { enabled });
    },
    renameProvider: async (id: string, displayName: string) => {
      calls.push(['renameProvider', id, displayName]);
      return patch(id, { displayName });
    },
    setKey: async (id: string, key: string) => {
      calls.push(['setKey', id, key]);
      patch(id, { hasKey: true });
      return true;
    },
    testProvider: async () => ({ ok: true }),
    removeKey: async (id: string) => {
      calls.push(['removeKey', id]);
      patch(id, { hasKey: false });
      return true;
    },
    setProviderBindings: async (id: string, useWiths: string[]) => {
      calls.push(['setProviderBindings', id, useWiths]);
      return patch(id, { useWiths });
    },
    setModelHidden: async () => true,
    addProviderModel: async (input: EndpointModel & { providerId: string }) => {
      calls.push(['addProviderModel', input]);
      const { providerId, ...model } = input;
      const old = providers().find((p) => p.providerId === providerId)?.models ?? [];
      return patch(providerId, {
        models: [...old.filter((m) => m.modelId !== model.modelId), model],
      });
    },
    removeProviderModel: async (id: string, modelId: string) => {
      calls.push(['removeProviderModel', id, modelId]);
      const old = providers().find((p) => p.providerId === id)?.models ?? [];
      return patch(id, { models: old.filter((m) => m.modelId !== modelId) });
    },
    fetchModels: async (providerId: string) => {
      const diff = {
        providerId,
        fetchedAt: 1,
        // models.dev can stand in for this one.
        ok: providerId === 'groq',
        errorCode: 'empty_list',
        added: [],
        changed: [],
        retired: [],
        preservedWorkingList: true,
      };
      setDiffs((prev) => ({ ...prev, [providerId]: diff }));
      return diff;
    },
    startPlanSignIn: async () => undefined,
    probeHarnesses: async () => undefined,
    refreshPlanAccess: async () => undefined,
    addCustomProvider: async (input: CustomProviderUpsert) => {
      calls.push(['addCustomProvider', input]);
      const saved = record({
        providerId: 'custom:work',
        displayName: input.displayName,
        kind: 'custom',
        baseUrl: input.baseUrl,
        apiStyle: input.apiStyle,
        models: input.models,
        hasKey: false,
      });
      setProviders((prev) => [...prev, saved]);
      return saved;
    },
    saveEndpoint: async (input: CustomProviderUpsert) => {
      calls.push(['saveEndpoint', input]);
      if (input.apiFormat === 'refused') return null;
      return patch(input.providerId ?? '', {
        apiStyle: input.apiStyle,
        apiFormat: input.apiFormat ?? 'x',
      });
    },
    deleteEndpoint: async () => undefined,
  } as unknown as ProviderSession;
  const engine = fakeInstalls(['codex', 'claude-code']);
  const i18n = createI18n('en');
  const view = render(() => (
    <PrimitiveI18nProvider i18n={i18n}>
      <IndexTabsHost
        ariaLabel="Settings"
        tabs={[{ id: 'providers', label: 'Model providers' }]}
        value="providers"
        onChange={() => {}}
      >
        <ProvidersPage
          session={session}
          installs={engine.installs}
          onRunCommand={(command) => calls.push(['run', command])}
        />
      </IndexTabsHost>
    </PrimitiveI18nProvider>
  ));
  const click = async (role: 'button' | 'switch', name: string | RegExp): Promise<void> => {
    fireEvent.click(view.getByRole(role, { name }));
    await settle();
  };
  const type = async (label: string, value: string, commit = false): Promise<void> => {
    const input = view.getByLabelText(label, { selector: 'input,textarea' });
    fireEvent.input(input, { target: { value } });
    if (commit) fireEvent.keyDown(input, { key: 'Enter' });
    await settle();
  };
  const text = () => view.container.textContent ?? '';
  return { view, calls, click, type, text, engine };
}

beforeEach(() => window.localStorage.clear());

describe('ProvidersPage', () => {
  test('a provider that is switched off moves to Inactive and says where it works', async () => {
    const page = mount([record({ models: [{ modelId: 'acme/coder' }] })]);
    await settle();
    expect(page.text()).toContain('API key \u00B7 1 model');
    expect(page.view.getByLabelText('Works in opencode')).toBeTruthy();
    expect(page.text()).not.toContain('Inactive');
    await page.click('switch', 'Use OpenRouter');
    expect(page.calls).toEqual([['setProviderEnabled', 'openrouter', false]]);
    expect(page.text()).toContain('Inactive');
  });

  test('the Add card stays while a search finds nothing', async () => {
    const page = mount();
    await settle();
    await page.type('Search providers', 'zzz');
    expect(page.text()).toContain('None of your providers match.');
    expect(page.view.getByRole('button', { name: 'Add provider' })).toBeTruthy();
  });

  test('opening a provider from the catalogue does not add it', async () => {
    const page = mount([RECORD, OPENAI]);
    await settle();
    await page.click('button', 'Add provider');
    expect(page.text()).toContain('Popular');
    await page.click('button', /^OpenAI/);
    expect(page.text()).toContain('Connect first to see its models.');
    expect(page.view.queryByRole('switch', { name: 'Use OpenAI' })).toBeNull();
    expect(window.localStorage.getItem('usagii.providers.added.v1')).toBeNull();
    await page.type('API key', 'sk-test', true);
    expect(page.calls).toContainEqual(['setKey', 'openai', 'sk-test']);
    expect(page.view.getByRole('switch', { name: 'Use OpenAI' })).toBeTruthy();
  });

  test('replacing a key keeps the old one until the new one is saved', async () => {
    const page = mount();
    await settle();
    await page.click('button', /^OpenRouter/);
    expect(page.text()).toContain('Saved. You pay for what you use.');
    await page.click('button', 'Replace API key');
    await page.click('button', 'Cancel');
    expect(page.calls).toEqual([]);
    await page.click('button', 'Replace API key');
    await page.type('API key', 'sk-new', true);
    expect(page.calls).toEqual([['setKey', 'openrouter', 'sk-new']]);
  });

  test('a nickname is saved, and the last harness stays on', async () => {
    const page = mount();
    await settle();
    await page.click('button', /^OpenRouter/);
    await page.type('Nickname', 'Work router', true);
    expect(page.calls).toEqual([['renameProvider', 'openrouter', 'Work router']]);
    await page.click('button', 'OpenCode');
    expect(page.calls).toHaveLength(1);
    await page.click('button', 'Pi');
    expect(page.calls[1]).toEqual(['setProviderBindings', 'openrouter', ['opencode', 'pi']]);
  });

  test('one switch covers the plan and the API key', async () => {
    const page = mount([
      { ...OPENAI, hasKey: true },
      record({
        providerId: 'chatgpt-subscription',
        displayName: 'OpenAI (ChatGPT)',
        accessMode: 'subscription',
        hasKey: false,
      }),
    ]);
    await settle();
    await page.click('switch', 'Use OpenAI');
    expect(page.calls).toEqual([
      ['setProviderEnabled', 'openai', false],
      ['setProviderEnabled', 'chatgpt-subscription', false],
    ]);
  });

  test('models can be added, edited and removed', async () => {
    const page = mount();
    await settle();
    await page.click('button', /^OpenRouter/);
    await page.click('button', 'Add model');
    await page.type('Model ID', 'acme/coder');
    await page.type('Context window', '200K');
    fireEvent.submit(page.view.container.querySelector('.ura-set-model-form') as HTMLFormElement);
    await settle();
    expect(page.calls[0]?.[1]).toMatchObject({
      providerId: 'openrouter',
      modelId: 'acme/coder',
      contextWindow: 200_000,
    });
    expect(page.text()).toContain('1 model');
    expect(page.text()).toContain('200K context');
    await page.click('button', 'Edit acme/coder');
    await page.click('button', 'Remove');
    expect(page.calls.at(-1)).toEqual(['removeProviderModel', 'openrouter', 'acme/coder']);
    expect(page.text()).toContain('No models yet.');
  });

  test('a plan lists no models until its harness is installed and signed in', async () => {
    const claude = (blocker: string | null) => ({
      manifest: {
        harnessId: 'claude-code',
        displayName: 'Claude Code',
        models: [{ modelId: 'opus', displayName: 'Claude Opus' }],
        certification: { state: blocker ? 'blocked' : 'available', blocker },
      },
      binaryPath: blocker === 'binary_not_found' ? null : 'claude.exe',
    });
    const vendor = [
      record({ providerId: 'anthropic', displayName: 'Anthropic', hasKey: false }),
      record({
        providerId: 'claude-subscription',
        displayName: 'Claude',
        accessMode: 'subscription',
        useWith: 'claude-code',
        useWiths: ['claude-code'],
        hasKey: false,
      }),
    ];
    for (const [blocker, listed] of [
      ['binary_not_found', false],
      ['auth_required', false],
      [null, true],
    ] as const) {
      window.localStorage.setItem('usagii.providers.added.v1', '["anthropic"]');
      const page = mount(vendor, [claude(blocker)]);
      await settle();
      await page.click('button', /^Anthropic/);
      expect(page.text().includes('Claude Opus')).toBe(listed);
      expect(page.text().includes('Connect first to see its models.')).toBe(!listed);
      page.view.unmount();
    }
  });

  test('a list of models that fails says so', async () => {
    const page = mount([RECORD]);
    await settle();
    await page.click('button', /^OpenRouter/);
    expect(page.text()).not.toContain("didn't send a list of its models");
    await page.click('button', 'Find models');
    expect(page.text()).toContain("didn't send a list of its models");
    page.view.unmount();

    const other = mount([record({ providerId: 'groq', displayName: 'Groq' })]);
    await settle();
    await other.click('button', /^Groq/);
    await other.click('button', 'Find models');
    expect(other.text()).toContain("didn't send a list of its models");
    expect(other.text()).not.toContain('Up to date');
  });

  test('a provider to add comes up under its other names', async () => {
    const page = mount([OPENAI, record({ providerId: 'groq', displayName: 'Groq' })]);
    await settle();
    await page.click('button', 'Add provider');
    for (const name of ['Chat GPT', '챗GPT']) {
      await page.type('Search providers', name);
      expect(page.view.getByRole('button', { name: /^OpenAI/ })).toBeTruthy();
      expect(page.view.queryByRole('button', { name: /^Groq/ })).toBeNull();
    }
  });

  test('More lists the local providers too, with a filter for them', async () => {
    const local = record({
      providerId: 'ollama',
      displayName: 'Ollama',
      accessMode: 'local',
      hasKey: false,
    });
    const groq = record({ providerId: 'groq', displayName: 'Groq', hasKey: false });
    const page = mount([OPENAI, groq, local]);
    await settle();
    await page.click('button', 'Add provider');
    // Local ones are not on the first page, but its Local tab finds them.
    expect(page.text()).not.toContain('On this computer');
    expect(page.view.queryByRole('button', { name: /^Ollama/ })).toBeNull();
    await page.click('button', 'Local');
    expect(page.view.getByRole('button', { name: /^Ollama/ })).toBeTruthy();
    await page.click('button', 'All');
    await page.click('button', /^More providers\s*2 more/);
    expect(page.view.getByRole('button', { name: /^Ollama/ })).toBeTruthy();
    expect(page.view.getByRole('button', { name: /^Groq/ })).toBeTruthy();
    expect(page.view.queryByRole('button', { name: /^OpenAI/ })).toBeNull();
    await page.click('button', 'Local');
    expect(page.view.getByRole('button', { name: /^Ollama/ })).toBeTruthy();
    expect(page.view.queryByRole('button', { name: /^Groq/ })).toBeNull();
  });

  test('More draws its first cards at once, the rest shortly after, and starts over on a search', async () => {
    const many = BUILTIN_PROVIDERS.filter((entry) => entry.available).slice(0, 90);
    const page = mount(many.map((entry) => ({ ...entry, hasKey: false })));
    await settle();
    await page.click('button', 'Add provider');
    const more = page.view.getByRole('button', { name: /^More providers/ });
    // The card says how many there are.
    const all = Number(/(\d+) more/.exec(more.textContent ?? '')?.[1]);
    expect(all).toBeGreaterThan(60);
    fireEvent.click(more);
    const cards = (): number =>
      page.view.container.querySelectorAll('.ura-action-grid-item').length;
    expect(cards()).toBe(24);
    await Bun.sleep(400);
    expect(cards()).toBe(all);
    await page.type('Search providers', 'no such provider');
    expect(cards()).toBe(0);
    await page.type('Search providers', '');
    // Starts over, also after a search with too few results to need a second step.
    expect(cards()).toBeLessThan(all / 2);
    await Bun.sleep(400);
    expect(cards()).toBe(all);
  });

  test('an account of a harness signs in and out through that harness', async () => {
    const devin = record({
      providerId: 'devin',
      displayName: 'Devin',
      accessMode: 'subscription',
      hasKey: false,
      useWith: 'devin',
      useWiths: ['devin'],
    });
    const harness = {
      manifest: {
        harnessId: 'devin',
        displayName: 'Devin',
        models: [],
        certification: { state: 'available', blocker: null },
      },
      binaryPath: 'devin.exe',
    };
    window.localStorage.setItem('usagii.providers.added.v1', '["devin"]');
    const page = mount([devin], [harness]);
    await settle();
    await page.click('button', /^Devin/);
    await page.click('button', 'Sign in');
    expect(page.calls.at(-1)).toEqual(['run', 'devin auth login']);
  });

  test('a cloud provider connects through OpenCode, which is told which one', async () => {
    const opencode = {
      manifest: {
        harnessId: 'opencode',
        displayName: 'OpenCode',
        models: [{ modelId: 'own/model', displayName: 'OpenCode own model' }],
        certification: { state: 'available', blocker: null },
      },
      binaryPath: 'opencode.exe',
    };
    const bedrock = record({
      providerId: 'bedrock',
      displayName: 'Amazon Bedrock',
      accessMode: 'subscription',
      enabled: false,
      hasKey: false,
    });
    const plan = (signIn: string) => ({
      providerId: 'bedrock',
      locked: 'single_harness',
      harnesses: [
        {
          harnessId: 'opencode',
          relation: 'partner',
          chosen: true,
          installed: true,
          signIn,
          models:
            signIn === 'signed_in' ? [{ modelId: 'amazon-bedrock/nova', displayName: 'nova' }] : [],
        },
      ],
    });
    window.localStorage.setItem('usagii.providers.added.v1', '["bedrock"]');
    const out = mount([bedrock], [opencode], [plan('signed_out')]);
    await settle();
    await out.click('button', /^Amazon Bedrock/);
    expect(out.text()).toContain('Through OpenCode');
    expect(out.text()).not.toContain('Subscription');
    await out.click('button', 'Sign in');
    expect(out.calls.at(-1)).toEqual(['run', 'opencode auth login amazon-bedrock']);
    out.view.unmount();

    const signedIn = mount([bedrock], [opencode], [plan('signed_in')]);
    await settle();
    await signedIn.click('button', /^Amazon Bedrock/);
    expect(signedIn.text()).toContain('nova');
    expect(signedIn.text()).not.toContain('OpenCode own model');
    expect(signedIn.text()).not.toContain('Use your plan in');
    await signedIn.click('button', 'Sign out');
    expect(signedIn.calls.at(-1)).toEqual(['run', 'opencode auth logout amazon-bedrock']);
  });

  test('a custom endpoint is checked and can be added without naming its models', async () => {
    const page = mount();
    await settle();
    await page.click('button', 'Add provider');
    await page.click('button', 'Custom endpoint');
    await page.type('Nickname', 'openrouter');
    await page.type('Address', 'http://example.com');
    await page.click('button', 'Add endpoint');
    expect(page.text()).toContain('Another provider has this nickname.');
    expect(page.text()).toContain('Use https, or http for localhost only.');
    expect(page.calls).toEqual([]);
    await page.type('Nickname', 'Work gateway');
    await page.type('Address', 'https://gateway.example.com/v1');
    await page.type('Model list path', '/models');
    await page.click('button', 'Add endpoint');
    expect(page.calls[0]?.[1]).toMatchObject({
      displayName: 'Work gateway',
      baseUrl: 'https://gateway.example.com/v1',
      apiStyle: 'openai',
      models: [],
      modelsEndpoint: '/models',
    });
    expect(page.view.getByRole('switch', { name: 'Use Work gateway' })).toBeTruthy();
  });

  test('an unusual API format is added by name', async () => {
    const page = mount();
    await settle();
    await page.click('button', 'Add provider');
    await page.click('button', 'Custom endpoint');
    await page.type('Nickname', 'Work gateway');
    await page.type('Address', 'https://gateway.example.com/v1beta');
    fireEvent.click(page.view.getByRole('combobox', { name: 'API format' }));
    await settle();
    expect(page.view.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'OpenAI Chat CompletionsSelected',
      'OpenAI Responses',
      'Anthropic Messages',
      'Custom',
    ]);
    fireEvent.click(page.view.getByRole('option', { name: 'Custom' }));
    await settle();
    await page.type('Format name', 'Google Gemini');
    await page.click('button', 'Add endpoint');
    expect(page.text()).toContain('Use small letters, numbers and dashes.');
    expect(page.calls).toEqual([]);
    await page.type('Format name', 'google-generative-ai');
    await page.click('button', 'Add endpoint');
    expect(page.calls[0]?.[1]).toMatchObject({
      apiStyle: 'custom',
      apiFormat: 'google-generative-ai',
    });
  });

  test('a format name that could not be saved stays, to try again', async () => {
    const page = mount([
      record({ providerId: 'custom:work', displayName: 'Work gateway', kind: 'custom' }),
    ]);
    await settle();
    await page.click('button', /^Work gateway/);
    const format = () => page.view.getByRole('combobox', { name: 'API format' });
    fireEvent.click(format());
    await settle();
    fireEvent.click(page.view.getByRole('option', { name: 'Custom' }));
    await settle();
    expect(page.calls).toEqual([]);
    await page.type('Format name', 'refused', true);
    expect(page.calls).toHaveLength(1);
    expect(format().textContent).toContain('Custom');
    const field = page.view.getByLabelText('Format name', { selector: 'input' });
    expect((field as HTMLInputElement).value).toBe('refused');
    await page.type('Format name', 'google-generative-ai', true);
    expect(page.calls[1]?.[1]).toMatchObject({
      apiStyle: 'custom',
      apiFormat: 'google-generative-ai',
    });
    expect(format().textContent).toContain('Custom');
  });

  test('duplicating keeps everything but the key', async () => {
    const page = mount();
    await settle();
    await page.click('button', /^OpenRouter/);
    await page.click('button', 'Duplicate OpenRouter');
    await page.click('button', 'Add endpoint');
    expect(page.calls).toHaveLength(1);
    expect(page.calls[0]?.[1]).toMatchObject({
      baseUrl: 'https://openrouter.ai/api/v1',
      useWiths: ['opencode'],
    });
  });
});
