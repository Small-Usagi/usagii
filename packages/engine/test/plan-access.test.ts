import { describe, expect, test } from 'bun:test';
import {
  BUILTIN_PROVIDERS,
  type PlanHarnessAccess,
  type ProviderRecord,
  planAccessSchema,
} from '@usagii/shared';
import type { CliCommandResult } from '../src/acp/probe';
import { probeInstalledHarnesses } from '../src/acp/probe';
import { HarnessRegistry } from '../src/acp/registry';
import {
  PlanAccessService,
  parseOpenCodeSignIn,
  parsePiSignIn,
} from '../src/providers/plan-access';

const OPENAI = { integrationId: 'openai', modelPrefix: 'openai', command: 'x' };
const ok = (stdout: unknown, exitCode = 0): CliCommandResult => ({
  exitCode,
  stdout: typeof stdout === 'string' ? stdout : JSON.stringify(stdout),
  stderr: '',
});
const connection = (method: string, extra: object = {}) => ({
  type: 'credential',
  id: 'c1',
  label: 'person@example.com',
  method,
  ...extra,
});
const openCodeList = (...connections: object[]) => [{ id: 'openai', name: 'OpenAI', connections }];

describe('sign-in status parsers', () => {
  test('OpenCode: only an account connection listed first counts as the plan', () => {
    const state = (list: unknown, exit = 0) => parseOpenCodeSignIn(ok(list, exit), OPENAI);
    expect(state(openCodeList(connection('oauth')))).toBe('signed_in');
    expect(state(openCodeList(connection('oauth'), connection('key')))).toBe('signed_in');
    expect(state(openCodeList(connection('key'), connection('oauth')))).toBe('signed_out');
    expect(state(openCodeList(connection('key')))).toBe('signed_out');
    expect(state(openCodeList(connection('oauth', { status: { status: 'needs_auth' } })))).toBe(
      'signed_out',
    );
    expect(state(openCodeList({ type: 'env', name: 'OPENAI_API_KEY' }))).toBe('signed_out');
    expect(state([])).toBe('signed_out');
    expect(state('not json')).toBe('unknown');
    expect(state({ openai: true })).toBe('unknown');
    expect(state(openCodeList(connection('oauth')), 1)).toBe('unknown');
  });

  test('OpenCode: a cloud provider counts with any saved connection', () => {
    const cloud = { ...OPENAI, anyConnection: true as const };
    const state = (list: unknown) => parseOpenCodeSignIn(ok(list), cloud);
    expect(state(openCodeList(connection('key')))).toBe('signed_in');
    expect(state(openCodeList(connection('external')))).toBe('signed_in');
    expect(state(openCodeList({ type: 'env', name: 'AZURE_API_KEY' }))).toBe('signed_out');
    expect(state(openCodeList(connection('key', { status: { status: 'needs_auth' } })))).toBe(
      'signed_out',
    );
    expect(state([])).toBe('signed_out');
  });

  test('Pi: a saved API key is not the plan', () => {
    const state = (body: unknown, exit: number) => parsePiSignIn(ok(body, exit), OPENAI);
    const ready = { status: 'ready', provider: 'openai' };
    expect(state({ ...ready, authType: 'oauth' }, 0)).toBe('signed_in');
    expect(state({ ...ready, authType: 'api_key' }, 0)).toBe('signed_out');
    expect(state({ ...ready, provider: 'other', authType: 'oauth' }, 0)).toBe('unknown');
    expect(state({ ...ready, authType: 'oauth' }, 1)).toBe('unknown');
    const notReady = { status: 'not_ready', provider: 'openai' };
    expect(state({ ...notReady, reason: 'credentials_not_configured' }, 1)).toBe('signed_out');
    expect(state({ ...notReady, reason: 'provider_not_found' }, 1)).toBe('unknown');
    expect(state({ status: 'invalid', provider: 'openai' }, 2)).toBe('unknown');
    expect(state('', 0)).toBe('unknown');
  });
});

describe('PlanAccessService', () => {
  function setup(respond: (args: readonly string[]) => CliCommandResult | null | Error) {
    const registry = new HarnessRegistry();
    for (const id of ['opencode', 'pi', 'codex']) {
      registry.setCertification(id, {
        state: 'available',
        blocker: null,
        verifiedVersion: '9.0.0',
        capabilityTestDate: '2026-12-23',
      });
    }
    let now = 1_000;
    const calls: string[] = [];
    const service = new PlanAccessService({
      registry,
      now: () => now,
      resolveCli: (candidate) => candidate,
      runCli: async (_binary, args) => {
        calls.push(args.join(' '));
        const result = respond(args);
        if (result instanceof Error) throw result;
        return result;
      },
    });
    const providers = (useWiths: string[], enabled = true): ProviderRecord[] =>
      BUILTIN_PROVIDERS.map((p) =>
        p.providerId === 'chatgpt-subscription'
          ? { ...p, enabled, useWith: useWiths[0] ?? '', useWiths }
          : p,
      );
    const read = async (
      harnessId: string,
      useWiths: string[],
      options: { refresh?: boolean; enabled?: boolean } = {},
    ): Promise<PlanHarnessAccess> => {
      const access = await service.list(providers(useWiths, options.enabled ?? true), options);
      for (const plan of access) planAccessSchema.parse(plan);
      const hit = access
        .find((plan) => plan.providerId === 'chatgpt-subscription')
        ?.harnesses.find((h) => h.harnessId === harnessId);
      if (!hit) throw new Error(`no ${harnessId}`);
      return hit;
    };
    return { service, registry, calls, read, advance: (ms: number) => (now += ms) };
  }

  const signedIn = (args: readonly string[]): CliCommandResult => {
    if (args[0] === 'models') return ok('openai/gpt-6-sol\nopenrouter/openai/gpt-6-sol\n');
    if (args[0] === '--list-models') {
      return ok(
        'provider    model      context\nopenai      gpt-6-luna 272K\nopenrouter  openai/x 1K\n',
      );
    }
    if (args[0] === 'auth' && args[1] === 'check') {
      return ok({ status: 'ready', provider: args[3], authType: 'oauth' });
    }
    return ok(openCodeList(connection('oauth')));
  };

  test('asks OpenCode once for all of its providers', async () => {
    const { service, calls, read } = setup((args) =>
      args[0] === 'models'
        ? ok('azure/my-gpt\nopenai/gpt-6-sol\n')
        : ok([{ id: 'azure', name: 'Azure', connections: [connection('key')] }]),
    );
    await read('opencode', ['codex']);
    expect(calls.filter((call) => call.startsWith('auth list'))).toHaveLength(1);
    expect(await service.isSignedIn('azure', 'opencode')).toBe(true);
    expect(await service.isSignedIn('databricks', 'opencode')).toBe(false);
    const access = await service.list(
      BUILTIN_PROVIDERS.map((p) => (p.providerId === 'azure' ? { ...p, enabled: true } : p)),
    );
    expect(access.find((plan) => plan.providerId === 'azure')?.harnesses[0]?.models).toEqual([
      { modelId: 'azure/my-gpt', displayName: 'my-gpt' },
    ]);
  });

  test('keeps one state per plan and harness pair', async () => {
    const { service } = setup((args) =>
      args[1] === 'check' ? ok({ status: 'not_ready', provider: 'openai' }, 1) : signedIn(args),
    );
    expect(await service.isSignedIn('chatgpt-subscription', 'opencode')).toBe(true);
    expect(await service.isSignedIn('chatgpt-subscription', 'pi')).toBe(false);
    // OpenCode has the ChatGPT account, not a Copilot one.
    expect(await service.isSignedIn('github-copilot', 'opencode')).toBe(false);
  });

  test('never runs a command for a pair that is not a launchable partner', async () => {
    const { service, calls } = setup(signedIn);
    for (const [plan, harness] of [
      ['claude-subscription', 'opencode'],
      ['gemini-subscription', 'pi'],
      ['chatgpt-subscription', 'hermes'],
      ['chatgpt-subscription', 'codex'],
    ] as const) {
      expect(await service.isSignedIn(plan, harness)).toBe(false);
      expect(service.startSignIn(plan, harness)).toBe(false);
    }
    expect(calls).toEqual([]);
  });

  test('a failed or timed-out check is unknown, not signed in', async () => {
    const failed = setup(() => new Error('spawn failed'));
    expect(await failed.service.isSignedIn('chatgpt-subscription', 'opencode')).toBe(false);
    const timedOut = setup(() => null);
    expect((await timedOut.read('pi', ['codex'])).signIn).toBe('unknown');
  });

  test('a launch re-checks once the last answer is stale', async () => {
    let loggedIn = true;
    const { service, calls, advance } = setup((args) => (loggedIn ? signedIn(args) : ok([])));
    expect(await service.isSignedIn('chatgpt-subscription', 'opencode')).toBe(true);
    loggedIn = false;
    expect(await service.isSignedIn('chatgpt-subscription', 'opencode')).toBe(true);
    expect(calls).toHaveLength(1);
    advance(16_000);
    expect(await service.isSignedIn('chatgpt-subscription', 'opencode')).toBe(false);
  });

  test('lists plan models only for a chosen, signed-in harness of an enabled plan', async () => {
    const { read } = setup(signedIn);
    expect((await read('opencode', ['codex', 'opencode'])).models).toEqual([
      { modelId: 'openai/gpt-6-sol', displayName: 'gpt-6-sol' },
    ]);
    expect((await read('pi', ['codex', 'pi'])).models).toEqual([
      { modelId: 'openai/gpt-6-luna', displayName: 'gpt-6-luna' },
    ]);
    const unchosen = await read('opencode', ['codex']);
    expect(unchosen).toMatchObject({ chosen: false, signIn: 'signed_in', models: [] });
    expect((await read('opencode', ['codex', 'opencode'], { enabled: false })).models).toEqual([]);
  });

  test('shows "signing in" until the harness confirms it, then stops', async () => {
    let loggedIn = false;
    const { service, read } = setup((args) => (loggedIn ? signedIn(args) : ok([])));
    expect((await read('opencode', ['codex'])).signIn).toBe('signed_out');
    expect(service.startSignIn('chatgpt-subscription', 'opencode')).toBe(true);
    expect((await read('opencode', ['codex'])).signIn).toBe('signing_in');
    // "Signing in" is only shown: it never opens the launch gate.
    expect(await service.isSignedIn('chatgpt-subscription', 'opencode')).toBe(false);
    loggedIn = true;
    expect((await read('opencode', ['codex'])).signIn).toBe('signed_in');
    loggedIn = false;
    expect((await read('opencode', ['codex'], { refresh: true })).signIn).toBe('signed_out');
  });

  test("a harness's own plan follows its status command, and OpenCode's proves none", async () => {
    const registry = new HarnessRegistry();
    const installed = ['kiro-cli', 'opencode', 'devin'];
    const probe = (kiro: 'authenticated' | 'unknown') =>
      probeInstalledHarnesses(registry, {
        resolveBinary: (_candidate, id) => (installed.includes(id) ? `C:\\bin\\${id}.exe` : null),
        runVersion: async () => '99.0.0',
        checkAuth: async (id) =>
          id === 'kiro-cli' ? kiro : id === 'opencode' ? 'authenticated' : 'unknown',
      });
    const service = new PlanAccessService({ registry, runCli: async () => null });
    const state = async (providerId: string) => {
      const list = await service.list(BUILTIN_PROVIDERS, { refresh: true });
      return list.find((plan) => plan.providerId === providerId)?.harnesses[0]?.signIn;
    };
    await probe('authenticated');
    expect(await state('kiro')).toBe('signed_in');
    expect(await state('opencode-go')).toBe('unknown');
    expect(await state('devin')).toBe('unknown');
    await probe('unknown');
    expect(await state('kiro')).toBe('unknown');
  });

  test('an abandoned sign-in times out', async () => {
    const { service, read, advance } = setup(() => ok([]));
    service.startSignIn('chatgpt-subscription', 'opencode');
    expect((await read('opencode', ['codex'])).signIn).toBe('signing_in');
    advance(11 * 60_000);
    expect((await read('opencode', ['codex'])).signIn).toBe('signed_out');
  });

  test('partners Usagii cannot run yet are locked and never chosen; missing ones not installed', async () => {
    const { read, registry } = setup(signedIn);
    expect(await read('hermes', ['codex', 'hermes'])).toMatchObject({
      locked: 'not_supported_yet',
      chosen: false,
      signIn: 'unknown',
      signInCommand: null,
    });
    registry.setCertification('pi', {
      state: 'unavailable',
      blocker: 'binary_not_found',
      verifiedVersion: null,
      capabilityTestDate: null,
    });
    expect(await read('pi', ['codex'])).toMatchObject({ installed: false, signIn: 'unknown' });
    expect(await read('codex', ['codex'])).toMatchObject({ relation: 'own', signIn: 'signed_in' });
  });

  test('never passes the account label on', async () => {
    const { service } = setup(signedIn);
    const access = await service.list(BUILTIN_PROVIDERS, { refresh: true });
    expect(JSON.stringify(access)).not.toContain('person@example.com');
  });
});
