import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import type { CustomProviderUpsert, ProviderRecord } from '@usagii/shared';
import { createSignal } from 'solid-js';
import { PrimitiveI18nProvider } from '../src/components/primitives/shared';
import { createI18n } from '../src/i18n/catalog';
import type { ProviderSession } from '../src/lib/provider-session';
import { ProvidersPage } from '../src/pages/settings/ProvidersPage';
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

function mount() {
  const [providers, setProviders] = createSignal<ProviderRecord[]>([RECORD]);
  const calls: Array<{ readonly method: string; readonly args: unknown[] }> = [];
  const session = {
    providers,
    models: () => [],
    harnesses: () => [],
    planAccess: () => [],
    busy: () => false,
    errorCode: () => null,
    setProviderEnabled: async (id: string, enabled: boolean) => {
      calls.push({ method: 'setProviderEnabled', args: [id, enabled] });
      setProviders((prev) => prev.map((p) => (p.providerId === id ? { ...p, enabled } : p)));
      return { ...RECORD, enabled };
    },
    setKey: async (id: string, key: string) => {
      calls.push({ method: 'setKey', args: [id, key] });
      setProviders((prev) => prev.map((p) => (p.providerId === id ? { ...p, hasKey: true } : p)));
      return true;
    },
    testProvider: async () => ({ ok: true }),
    removeKey: async (id: string) => {
      calls.push({ method: 'removeKey', args: [id] });
      return true;
    },
    setProviderBindings: async () => RECORD,
    setModelHidden: async () => true,
    addProviderModel: async () => RECORD,
    fetchModels: async () => null,
    startPlanSignIn: async () => undefined,
    probeHarnesses: async () => undefined,
    refreshPlanAccess: async () => undefined,
    addCustomProvider: async (input: CustomProviderUpsert) => {
      calls.push({ method: 'addCustomProvider', args: [input] });
      const record: ProviderRecord = {
        ...RECORD,
        providerId: 'custom:work',
        displayName: input.displayName,
        kind: 'custom',
        baseUrl: input.baseUrl,
        apiStyle: input.apiStyle,
        models: input.models,
      };
      setProviders((prev) => [...prev, record]);
      return record;
    },
    deleteEndpoint: async () => undefined,
  } as unknown as ProviderSession;
  const i18n = createI18n('en');
  const view = render(() => (
    <PrimitiveI18nProvider i18n={i18n}>
      <ProvidersPage session={session} />
    </PrimitiveI18nProvider>
  ));
  return { view, calls, providers };
}

describe('ProvidersPage', () => {
  test('lists connected providers, switches one off and opens its details', async () => {
    const page = mount();
    await settle();
    expect(page.view.container.textContent).toContain('OpenRouter');
    expect(page.view.container.textContent).toContain('API key');
    fireEvent.click(page.view.getByRole('switch', { name: 'Use OpenRouter' }));
    await settle();
    expect(page.calls).toContainEqual({
      method: 'setProviderEnabled',
      args: ['openrouter', false],
    });
    fireEvent.click(page.view.getByRole('button', { name: /OpenRouter/ }));
    await settle();
    expect(page.view.container.textContent).toContain('Connection');
    expect(page.view.container.textContent).toContain('Models');
    expect(page.view.container.textContent).toContain('Saved. You pay for what you use.');
  });

  test('browses the catalogue and adds a custom endpoint with models', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Add provider' }));
    await settle();
    expect(page.view.container.textContent).toContain('Popular');
    expect(page.view.container.textContent).toContain('Anthropic');
    fireEvent.click(page.view.getByRole('button', { name: 'Custom endpoint' }));
    await settle();
    fireEvent.input(page.view.getByLabelText('Nickname'), { target: { value: 'Work gateway' } });
    fireEvent.input(page.view.getByLabelText('Address'), {
      target: { value: 'https://gateway.example.com/v1' },
    });
    fireEvent.input(page.view.getByLabelText('Models'), {
      target: { value: 'company-coder, company-large' },
    });
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Add endpoint' }));
    await settle();
    const added = page.calls.find((call) => call.method === 'addCustomProvider');
    expect(added).toBeTruthy();
    expect(added?.args[0]).toMatchObject({
      displayName: 'Work gateway',
      baseUrl: 'https://gateway.example.com/v1',
      apiStyle: 'openai',
      models: [{ modelId: 'company-coder' }, { modelId: 'company-large' }],
    });
    expect(page.view.container.textContent).toContain('Work gateway');
  });
});
