import { afterEach, describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import type { HarnessRosterEntry, OAuthAccountStatus, ProviderRecord } from '@usagii/shared';
import { BUILTIN_HARNESS_MANIFESTS, BUILTIN_PROVIDERS } from '@usagii/shared';
import { createSignal, flush } from 'solid-js';
import { bindHarnessFocusRecheck } from '../src/components/shell/harness-focus-recheck';
import { createI18n } from '../src/i18n/catalog';
import type { ProviderOAuthClient } from '../src/lib/provider-oauth';
import type { ProviderSession } from '../src/lib/provider-session';
import { DirectOAuthRow } from '../src/pages/settings/providers/DirectOAuthRow';
import { accountProblem, toAccount } from '../src/pages/settings/providers/provider-data';
import { PrimitiveI18nProvider } from '../src/primitives/shared';

let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  document.body.innerHTML = '';
});

function makeHarness(harnessId: string, installed: boolean): HarnessRosterEntry {
  const manifest = BUILTIN_HARNESS_MANIFESTS.find((m) => m.harnessId === harnessId);
  if (!manifest) throw new Error(`missing manifest ${harnessId}`);
  return {
    manifest: {
      ...manifest,
      certification: installed
        ? {
            state: 'available',
            blocker: null,
            verifiedVersion: '2.0.0',
            capabilityTestDate: '2027-01-01',
          }
        : {
            state: 'unavailable',
            blocker: 'binary_not_found',
            verifiedVersion: null,
            capabilityTestDate: null,
          },
    },
    adapterMode: 'acp',
    osSupport: ['win32'],
    binaryPath: installed ? `/bin/${harnessId}` : null,
    subscriptionLabel: 'test',
  };
}

function makePlanProvider(providerId: string): ProviderRecord {
  const base = BUILTIN_PROVIDERS.find((p) => p.providerId === providerId);
  if (!base) throw new Error(`missing provider ${providerId}`);
  return {
    ...base,
    enabled: true,
    hasKey: false,
    models: [],
  };
}

describe('DirectOAuthRow', () => {
  test('renders direct sign-in, signed-in account, and unconfirmed revoke notice', async () => {
    const [status, setStatus] = createSignal<OAuthAccountStatus>({
      providerId: 'chatgpt-subscription',
      status: 'signed_out',
      models: [],
    });
    const calls: string[] = [];
    const oauth: ProviderOAuthClient = {
      of: () => status(),
      loaded: () => true,
      load: async () => undefined,
      start: async (id, mode) => {
        calls.push(`start:${id}:${mode}`);
        setStatus({ providerId: id, status: 'signing_in', models: [] });
      },
      cancel: async (id) => {
        calls.push(`cancel:${id}`);
      },
      signOut: async (id) => {
        calls.push(`signOut:${id}`);
        const next: OAuthAccountStatus = {
          providerId: id,
          status: 'signed_out',
          remoteRevocationConfirmed: false,
          models: [],
        };
        setStatus(next);
        return next;
      },
      refreshModels: async () => undefined,
      authenticateHarness: async () => false,
      dispose: () => undefined,
    };

    const i18n = createI18n('en');
    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <DirectOAuthRow providerId="chatgpt-subscription" oauth={oauth} />
      </PrimitiveI18nProvider>
    ));
    cleanup = view.unmount;
    const host = view.container;
    flush();

    const signInBtn = host.querySelector('button');
    if (!signInBtn) throw new Error('expected sign-in button');
    fireEvent.click(signInBtn);
    await Promise.resolve();
    flush();
    expect(calls).toEqual(['start:chatgpt-subscription:new']);
    expect(host.textContent).toContain('Finish signing in in your browser');

    setStatus({
      providerId: 'chatgpt-subscription',
      status: 'signed_in',
      email: 'dev@example.com',
      models: [],
    });
    flush();
    expect(host.textContent).toContain('Signed in as dev@example.com.');

    const signOutBtn = host.querySelector('button');
    if (!signOutBtn) throw new Error('expected sign-out button');
    fireEvent.click(signOutBtn);
    await Promise.resolve();
    flush();
    expect(calls).toContain('signOut:chatgpt-subscription');
    expect(host.textContent).toContain('Remote revocation was not confirmed');
  });

  test('surfaces start errors inline and triggers onSignedIn on transition', async () => {
    const [status, setStatus] = createSignal<OAuthAccountStatus>({
      providerId: 'chatgpt-subscription',
      status: 'signed_out',
      models: [],
    });
    let signedInCalls = 0;
    const oauth: ProviderOAuthClient = {
      of: () => status(),
      loaded: () => true,
      load: async () => undefined,
      start: async () => {
        throw new Error('open_external_failed');
      },
      cancel: async () => undefined,
      signOut: async () => null,
      refreshModels: async () => undefined,
      authenticateHarness: async () => false,
      dispose: () => undefined,
    };
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <DirectOAuthRow
          providerId="chatgpt-subscription"
          oauth={oauth}
          onSignedIn={() => {
            signedInCalls += 1;
          }}
        />
      </PrimitiveI18nProvider>
    ));
    cleanup = view.unmount;
    flush();
    const btn = view.container.querySelector('button');
    if (!btn) throw new Error('expected sign-in button');
    fireEvent.click(btn);
    await Promise.resolve();
    flush();
    expect(view.container.textContent).toContain('open_external_failed');

    setStatus({ providerId: 'chatgpt-subscription', status: 'signed_in', models: [] });
    flush();
    expect(signedInCalls).toBe(1);
  });
});

describe('partner harness readiness without own CLI', () => {
  test('accountProblem returns null when grok-build is missing but opencode partner is installed', () => {
    const plan = makePlanProvider('grok-subscription');
    const account = toAccount(plan, [plan]);
    const session = {
      providers: () => [plan],
      harnesses: () => [makeHarness('grok-build', false), makeHarness('opencode', true)],
      planAccess: () => [],
      testResults: () => ({}),
    } as unknown as ProviderSession;
    const i18n = createI18n('en');
    expect(accountProblem(i18n.t, session, account)).toBeNull();
  });

  test('accountProblem still reports notInstalled when neither own nor partner is installed', () => {
    const plan = makePlanProvider('grok-subscription');
    const account = toAccount(plan, [plan]);
    const session = {
      providers: () => [plan],
      harnesses: () => [makeHarness('grok-build', false), makeHarness('opencode', false)],
      planAccess: () => [],
      testResults: () => ({}),
    } as unknown as ProviderSession;
    const i18n = createI18n('en');
    expect(accountProblem(i18n.t, session, account)).toContain("isn't installed");
  });
});

describe('bindHarnessFocusRecheck', () => {
  test('re-probes once on window focus after debounce only when enabled', async () => {
    let should = false;
    let calls = 0;
    cleanup = bindHarnessFocusRecheck({
      shouldRecheck: () => should,
      recheck: async () => {
        calls += 1;
      },
      debounceMs: 20,
    });
    window.dispatchEvent(new Event('focus'));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(calls).toBe(0);

    should = true;
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('focus'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toBe(1);
  });
});
