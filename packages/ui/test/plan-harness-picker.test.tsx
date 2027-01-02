import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor, within } from '@solidjs/testing-library';
import {
  BUILTIN_HARNESS_MANIFESTS,
  BUILTIN_PROVIDERS,
  type PlanAccess,
  type PlanHarnessAccess,
  type ProviderRecord,
  planHarnessEntries,
  planLockReason,
} from '@usagii/shared';
import { createI18n } from '../src/i18n/catalog';
import { createNoopProviderIpc } from '../src/lib/noop-ipc';
import { createProviderSession, type ProviderSession } from '../src/lib/provider-session';
import { ProvidersPanel } from '../src/pages/ProvidersPanel';
import { PrimitiveI18nProvider } from '../src/primitives/shared';

const CHATGPT = 'chatgpt-subscription';
const MODELS = [{ modelId: 'openai/gpt-6-sol', displayName: 'gpt-6-sol' }];

let session: ProviderSession | undefined;
afterEach(() => {
  cleanup();
  session?.dispose();
  session = undefined;
});

interface SetupOptions {
  readonly providerId?: string;
  readonly record?: Partial<ProviderRecord>;
  readonly states?: Readonly<Record<string, Partial<PlanHarnessAccess>>>;
  readonly codexInstalled?: boolean;
  readonly failBindings?: boolean;
}

async function setup(options: SetupOptions = {}) {
  const providerId = options.providerId ?? CHATGPT;
  const states: Record<string, Partial<PlanHarnessAccess>> = { ...options.states };
  const log: string[] = [];
  let providers = BUILTIN_PROVIDERS.map((p) =>
    p.providerId === providerId ? { ...p, ...options.record } : p,
  );
  const access = (): PlanAccess[] => {
    const record = providers.find((p) => p.providerId === providerId);
    return [
      {
        providerId,
        locked: planLockReason(providerId),
        harnesses: planHarnessEntries(providerId).map((entry) => {
          const chosen = record?.useWiths?.includes(entry.harnessId) ?? false;
          const signIn = states[entry.harnessId]?.signIn ?? 'signed_out';
          return {
            harnessId: entry.harnessId,
            relation: entry.relation,
            installed: true,
            locked: entry.relation === 'own' || entry.signIn ? null : 'not_supported_yet',
            sourceUrl: entry.sourceUrl,
            checkedOn: entry.checkedOn,
            signInCommand: entry.signIn?.command ?? null,
            models:
              entry.relation === 'partner' && chosen && record?.enabled && signIn === 'signed_in'
                ? MODELS
                : [],
            ...states[entry.harnessId],
            chosen,
            signIn,
          };
        }),
      },
    ];
  };
  const codexInstalled = options.codexInstalled ?? true;
  session = createProviderSession({
    ...createNoopProviderIpc(),
    async getProviderRoster() {
      return {
        providers,
        models: [],
        harnesses: BUILTIN_HARNESS_MANIFESTS.map((manifest) => ({
          manifest: {
            ...manifest,
            certification: {
              state: codexInstalled ? ('available' as const) : ('unavailable' as const),
              blocker: codexInstalled ? null : ('binary_not_found' as const),
              verifiedVersion: codexInstalled ? '1.0.0' : null,
              capabilityTestDate: null,
            },
          },
          adapterMode: 'acp' as const,
          osSupport: ['win32' as const],
          binaryPath: null,
          subscriptionLabel: 'plan',
        })),
      };
    },
    async setProviderBindings(id, useWiths) {
      log.push(`bind:${useWiths.join('+')}`);
      if (options.failBindings) throw new Error('offline');
      providers = providers.map((p) =>
        p.providerId === id
          ? { ...p, useWith: useWiths[0] ?? p.useWith, useWiths: [...useWiths] }
          : p,
      );
      const saved = providers.find((p) => p.providerId === id);
      if (!saved) throw new Error('unknown_provider');
      return saved;
    },
    async getPlanAccess(refresh) {
      if (refresh) log.push('refresh');
      return { access: access() };
    },
    async startPlanSignIn(id, harnessId) {
      log.push(`start:${id}:${harnessId}`);
      states[harnessId] = { ...states[harnessId], signIn: 'signing_in' };
      return { access: access() };
    },
  });
  const current = session;
  await current.load();
  await waitFor(() => expect(current.planAccess()).toHaveLength(1));
  log.length = 0;
  const view = render(() => (
    <PrimitiveI18nProvider i18n={createI18n('en')}>
      <ProvidersPanel
        session={current}
        locale="en"
        initialProviderId={providerId}
        onRunCommand={(command) => log.push(`run:${command}`)}
      />
    </PrimitiveI18nProvider>
  ));
  const group = () => within(view.getByRole('group', { name: 'Use your plan in' }));
  return { view, group, log, states, session: current };
}

describe('Use your plan in', () => {
  test('offers the allowed harnesses and names the ones Usagii cannot run yet', async () => {
    const { view, group } = await setup();
    const names = group()
      .getAllByRole('button')
      .map((b) => b.querySelector('.ura-harness-select-label')?.textContent);
    expect(names).toEqual(['OpenAI Codex', 'OpenCode', expect.stringContaining('Pi')]);
    expect(group().getByRole('button', { name: /Codex/ }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(
      group()
        .getByRole('button', { name: /OpenCode/ })
        .getAttribute('aria-pressed'),
    ).toBe('false');
    expect(view.getByText(/but Usagii cannot run it there yet/).textContent).toMatch(/Hermes/);
  });

  test('a signed-out harness is saved first, then its sign-in opens in the terminal', async () => {
    const { view, group, log, session: live, states } = await setup();
    fireEvent.click(group().getByRole('button', { name: /OpenCode/ }));
    await waitFor(() => expect(log.at(-1)).toBe('run:opencode auth login openai'));
    expect(log).toEqual([
      'bind:codex+opencode',
      `start:${CHATGPT}:opencode`,
      'run:opencode auth login openai',
    ]);
    const card = group().getByRole('button', { name: /OpenCode/ });
    expect(card.getAttribute('aria-busy')).toBe('true');
    expect(view.getByText('Finish signing in to OpenCode in the terminal.')).toBeTruthy();
    // Saved right away, so there is nothing to save or lose when Settings closes.
    expect(view.container.querySelector('.ura-sticky-save-bar')).toBeNull();

    // A later answer updates the same button: it keeps focus while the sign-in is being polled.
    card.focus();
    states.opencode = { signIn: 'signed_in' };
    await live.refreshPlanAccess();
    await waitFor(() => expect(card.textContent).toContain('Signed in'));
    expect(card.isConnected).toBe(true);
    expect(document.activeElement).toBe(card);
    expect(view.queryByText(/Finish signing in/)).toBeNull();
  });

  test('a signed-in harness is given the plan without another sign-in, and can lose it again', async () => {
    const { group, log } = await setup({ states: { opencode: { signIn: 'signed_in' } } });
    const card = () => group().getByRole('button', { name: /OpenCode/ });
    fireEvent.click(card());
    await waitFor(() => expect(card().getAttribute('aria-pressed')).toBe('true'));
    await waitFor(() => expect(card().getAttribute('aria-busy')).toBeNull());
    fireEvent.click(card());
    await waitFor(() => expect(card().getAttribute('aria-pressed')).toBe('false'));
    expect(log).toEqual(['bind:codex+opencode', 'bind:codex']);
  });

  test('the last harness cannot be turned off', async () => {
    const { group, log } = await setup();
    const codex = group().getByRole('button', { name: /Codex/ });
    expect(codex.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(codex);
    await Bun.sleep(0);
    expect(log).toEqual([]);
  });

  test('a harness that is not installed offers its install command and is not chosen', async () => {
    const { group, log } = await setup({ states: { pi: { installed: false, signIn: 'unknown' } } });
    const card = group().getByRole('button', { name: /^Install .*Pi/ });
    expect(card.getAttribute('aria-pressed')).toBeNull();
    fireEvent.click(card);
    expect(log).toEqual(['run:npm install -g @spacering/pi-acp @earendil-works/pi-coding-agent']);
  });

  test('a chosen harness says what is missing and how to fix it', async () => {
    const both = { enabled: true, useWiths: ['codex', 'opencode'] };
    const signedOut = await setup({ record: both });
    fireEvent.click(signedOut.view.getByRole('button', { name: 'Sign In' }));
    await waitFor(() => expect(signedOut.log.at(-1)).toBe('run:opencode auth login openai'));
    cleanup();
    signedOut.session.dispose();

    const unknown = await setup({ record: both, states: { opencode: { signIn: 'unknown' } } });
    const note = unknown.view.getByText('Could not check the sign-in for OpenCode.');
    fireEvent.click(within(note.parentElement as HTMLElement).getByRole('button'));
    expect(unknown.log).toEqual(['refresh']);
    cleanup();
    unknown.session.dispose();

    const empty = await setup({
      record: both,
      states: { opencode: { signIn: 'signed_in', models: [] } },
    });
    expect(empty.view.getByText(/lists no models for this plan/)).toBeTruthy();
  });

  test('a failed save keeps the old choice and does not start a sign-in', async () => {
    const { view, group, log } = await setup({ failBindings: true });
    fireEvent.click(group().getByRole('button', { name: /OpenCode/ }));
    await view.findByRole('alert');
    expect(log).toEqual(['bind:codex+opencode']);
    expect(
      group()
        .getByRole('button', { name: /OpenCode/ })
        .getAttribute('aria-pressed'),
    ).toBe('false');
  });

  test('a plan with one harness is locked, with the reason', async () => {
    const claude = await setup({ providerId: 'claude-subscription' });
    expect(claude.group().queryAllByRole('button')).toEqual([]);
    expect(claude.view.getByText(/This plan only runs in Claude Code/)).toBeTruthy();
    cleanup();
    claude.session.dispose();
    const gemini = await setup({ providerId: 'gemini-subscription' });
    expect(gemini.group().queryAllByRole('button')).toEqual([]);
    expect(gemini.view.getByText(/Usagii only runs this plan in/)).toBeTruthy();
  });

  test('a plan can be enabled through a signed-in partner when its own CLI is missing', async () => {
    const record = { enabled: false, useWiths: ['codex', 'opencode'] };
    const missing = await setup({ record, codexInstalled: false });
    expect(missing.view.queryByText(/Resolve this before enabling/)).toBeTruthy();
    cleanup();
    missing.session.dispose();
    const ready = await setup({
      record,
      codexInstalled: false,
      states: { opencode: { signIn: 'signed_in' } },
    });
    expect(ready.view.queryByText(/Resolve this before enabling/)).toBeNull();
  });
});
