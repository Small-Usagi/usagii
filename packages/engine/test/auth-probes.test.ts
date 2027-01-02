import { describe, expect, test } from 'bun:test';
import { AUTH_CHECK_HARNESS_IDS } from '@usagii/shared';
import {
  checkCustomHarnessAuth,
  createCheckAuth,
  parseGenericAuthStatus,
} from '../src/acp/auth-probes';
import { probeInstalledHarnesses } from '../src/acp/probe';
import { HarnessRegistry } from '../src/acp/registry';

describe('parseGenericAuthStatus (fail-closed)', () => {
  test('accepts explicit positive JSON booleans or account strings on exit 0', () => {
    expect(parseGenericAuthStatus({ exitCode: 0, stdout: '{"loggedIn":true}', stderr: '' })).toBe(
      'authenticated',
    );
    expect(
      parseGenericAuthStatus({ exitCode: 0, stdout: '{"email":"a@example.com"}', stderr: '' }),
    ).toBe('authenticated');
  });

  test('detects explicit signed-out JSON or text even when exit code is 0', () => {
    expect(
      parseGenericAuthStatus({ exitCode: 0, stdout: 'Not logged in. Run login.', stderr: '' }),
    ).toBe('auth_required');
    expect(parseGenericAuthStatus({ exitCode: 1, stdout: '{"account":null}', stderr: '' })).toBe(
      'auth_required',
    );
  });

  test('accepts explicit signed-in text on exit 0 and fails closed on ambiguous output', () => {
    expect(
      parseGenericAuthStatus({ exitCode: 0, stdout: 'Signed in as dev@example.com', stderr: '' }),
    ).toBe('authenticated');
    expect(
      parseGenericAuthStatus({
        exitCode: 0,
        stdout: 'Not authenticated as user@example.com',
        stderr: '',
      }),
    ).toBe('auth_required');
    expect(parseGenericAuthStatus({ exitCode: 1, stdout: '{"loggedIn":true}', stderr: '' })).toBe(
      'unknown',
    );
    expect(parseGenericAuthStatus({ exitCode: 0, stdout: 'OK', stderr: '' })).toBe('unknown');
    expect(parseGenericAuthStatus({ exitCode: 0, stdout: '', stderr: '' })).toBe('unknown');
    expect(parseGenericAuthStatus(null)).toBe('unknown');
  });
});

describe('createCheckAuth built-in coverage', () => {
  test('checks perch, devin, auggie, and grok-build with official subcommands', async () => {
    const calls: string[] = [];
    const check = createCheckAuth({
      findCli: () => null,
      run: async (harnessId, _bin, args) => {
        calls.push(`${harnessId}:${args.join(' ')}`);
        if (harnessId === 'perch') {
          return { exitCode: 0, stdout: 'Signed in as alice@example.com', stderr: '' };
        }
        if (harnessId === 'devin') {
          return { exitCode: 0, stdout: 'Not signed in', stderr: '' };
        }
        if (harnessId === 'auggie') {
          return { exitCode: 0, stdout: '{"authenticated":true}', stderr: '' };
        }
        if (harnessId === 'grok-build') {
          return { exitCode: 0, stdout: 'Logged in as @alice', stderr: '' };
        }
        return null;
      },
    });
    expect(await check('perch', '/bin/perch')).toBe('authenticated');
    expect(await check('devin', '/bin/devin')).toBe('auth_required');
    expect(await check('auggie', '/bin/auggie')).toBe('authenticated');
    expect(await check('grok-build', '/bin/grok')).toBe('authenticated');
    expect(calls).toEqual([
      'perch:status',
      'devin:auth status',
      'auggie:auth status',
      'grok-build:whoami',
    ]);
    for (const id of ['perch', 'devin', 'auggie', 'grok-build']) {
      expect(AUTH_CHECK_HARNESS_IDS.has(id)).toBe(true);
    }
  });

  test('checkCustomHarnessAuth invokes configured statusArgs without a shell', async () => {
    let gotArgs: readonly string[] = [];
    const state = await checkCustomHarnessAuth(
      'custom:acme',
      '/opt/acme',
      ['auth', 'status'],
      async (_id, _bin, args) => {
        gotArgs = args;
        return { exitCode: 0, stdout: 'Status: Authenticated', stderr: '' };
      },
    );
    expect(gotArgs).toEqual(['auth', 'status']);
    expect(state).toBe('authenticated');
  });
});

describe('custom ACP harness probing fallback', () => {
  test('verifies custom:* binary via ACP initialize when --version returns no semver', async () => {
    const registry = new HarnessRegistry([]);
    registry.upsertCustomHarness({
      harnessId: 'custom:noserver',
      displayName: 'No Semver Agent',
      command: '/usr/local/bin/no-semver',
      args: ['--acp'],
      envAllowlist: [],
    });
    let checkedAcp = false;
    const [outcome] = await probeInstalledHarnesses(registry, {
      resolveBinary: (candidate) => candidate,
      runVersion: async () => 'custom-agent dev build',
      checkAcp: async () => {
        checkedAcp = true;
        return true;
      },
    });
    expect(checkedAcp).toBe(true);
    expect(outcome?.state).toBe('available');
    expect(outcome?.verifiedVersion).toBe('0.0.0');
  });
});
