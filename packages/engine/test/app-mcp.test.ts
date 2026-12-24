import { describe, expect, test } from 'bun:test';
import { attachIntegrations } from '../src/app/integrations';
import { attachMcp } from '../src/app/mcp';
import { AppError, AppRouter } from '../src/app/router';
import type { findServers } from '../src/mcp/found';
import type { McpService } from '../src/mcp/service';

type FoundGroup = Awaited<ReturnType<typeof findServers>>[number];

function setup(options: {
  found?: FoundGroup[];
  taken?: string[];
  logins?: string[] | null;
  connected?: string[];
}) {
  const router = new AppRouter();
  const added: unknown[] = [];
  const connected: unknown[] = [];
  const mcp = {
    add: async (input: { name: string }) => {
      if (options.taken?.includes(input.name)) throw new AppError('name_taken');
      added.push(input);
      return 's-1';
    },
    list: async () => [
      { vendor: 'github', accounts: (options.connected ?? []).map((login) => ({ login })) },
    ],
    connectIntegration: async (input: unknown) => {
      connected.push(input);
      return { id: 'x', url: null };
    },
  } as unknown as McpService;
  attachMcp(router, mcp, async () => options.found ?? []);
  attachIntegrations(router, mcp, async () => ({
    installed: options.logins !== null,
    logins: options.logins ?? [],
  }));
  /** The reply, or the code it was refused with. */
  const ask = async (method: string, params: unknown): Promise<string> => {
    try {
      return JSON.stringify(await router.call(method as never, params as never));
    } catch (error) {
      return (error as AppError).code;
    }
  };
  return { ask, added, connected };
}

const found: FoundGroup[] = [
  {
    from: 'Codex',
    servers: [
      { name: 'taken', address: 'npx taken', variables: [] },
      {
        name: 'play',
        address: 'npx play',
        variables: [
          { name: 'TOKEN', value: 'secret-1' },
          { name: 'EMPTY', value: '' },
        ],
      },
    ],
  },
];

describe('servers of other tools', () => {
  test('are shown without the values of their variables', async () => {
    const { ask } = setup({ found });
    const reply = await ask('mcp.found', {});
    expect(reply).toContain('TOKEN');
    expect(reply).not.toContain('secret-1');
  });

  test('are copied with their values, past a name that is taken', async () => {
    const { ask, added } = setup({ found, taken: ['taken'] });
    await ask('mcp.import', {
      servers: [
        { from: 'Codex', name: 'taken' },
        { from: 'Codex', name: 'gone' },
        { from: 'Codex', name: 'play' },
      ],
    });
    expect(added).toEqual([
      {
        name: 'play',
        address: 'npx play',
        runsIn: 'windows',
        variables: [{ name: 'TOKEN', value: 'secret-1' }],
      },
    ]);
  });
});

describe('connecting GitHub', () => {
  test('uses the first login that is not here yet', async () => {
    const { ask, connected } = setup({ logins: ['usagi', 'momo'], connected: ['usagi'] });
    await ask('integrations.connect', { vendor: 'github' });
    expect(connected).toEqual([{ vendor: 'github', cli: 'momo' }]);
  });

  test('says what is missing', async () => {
    expect(
      await setup({ logins: null }).ask('integrations.connect', { vendor: 'github' }),
    ).toContain('cli_missing');
    const { ask, connected } = setup({ logins: ['usagi'], connected: ['usagi'] });
    expect(await ask('integrations.connect', { vendor: 'github' })).toContain('cli_signed_out');
    // A login the tool doesn't have is refused too.
    expect(await ask('integrations.connect', { vendor: 'github', cli: 'other' })).toContain(
      'cli_signed_out',
    );
    expect(connected).toEqual([]);
  });

  test('only GitLab can run on an own server', async () => {
    const { ask, connected } = setup({});
    expect(
      await ask('integrations.connect', { vendor: 'linear', host: 'linear.example.com' }),
    ).toContain('no_own_server');
    await ask('integrations.connect', { vendor: 'gitlab', host: 'gitlab.example.com' });
    expect(connected).toEqual([{ vendor: 'gitlab', host: 'gitlab.example.com' }]);
  });
});
