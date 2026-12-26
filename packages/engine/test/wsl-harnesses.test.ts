import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HarnessRegistry } from '../src/acp/registry';
import { type DistroCommands, WslHarnesses } from '../src/acp/wsl-harnesses';
import { useHarnessAccounts } from '../src/profiles/harness-accounts';

const PATH = '/home/me/.local/bin:/usr/bin:/mnt/c/Windows';
const ENGINE = '/mnt/c/Usagii/usagii-engine.exe';

afterEach(() => useHarnessAccounts('default', ''));

/** A pretend distro with `programs` (name to version). `speaks`: which of them answer over ACP. */
function setup(
  programs: Readonly<Record<string, string>>,
  options: {
    readonly speaks?: readonly string[];
    readonly projects?: (string | null)[];
    /** What a program prints for these arguments. */
    readonly answers?: Readonly<Record<string, string>>;
    readonly interop?: boolean;
  } = {},
) {
  const ran: string[] = [];
  const asked: (readonly string[])[] = [];
  const commands: DistroCommands = {
    run: async (distro, command) => {
      if (distro === 'not a distro') throw new Error('no such distro');
      ran.push([distro, ...command.filter((part) => !part.includes('\n')).slice(0, 5)].join(' '));
      if (command[0] === 'sh') {
        if (command.length === 3) return { exitCode: 0, stdout: '', stderr: '' };
        const wanted = command.slice(5);
        const found = Object.keys(programs).filter((name) => wanted.includes(name));
        const lines = found.map((name) => `${name}\t/home/me/.local/bin/${name}`);
        return {
          exitCode: 0,
          stdout: ['/home/me', options.interop === false ? '' : ENGINE, PATH, ...lines, ''].join(
            '\n',
          ),
          stderr: '',
        };
      }
      const at = command.findIndex((part, index) => index > 0 && !part.includes('='));
      const name = command[at]?.split('/').at(-1) ?? '';
      const answer = options.answers?.[[name, ...command.slice(at + 1)].join(' ')];
      if (answer !== undefined) return { exitCode: 0, stdout: answer, stderr: '' };
      return { exitCode: 0, stdout: `${name} ${programs[name]}\n`, stderr: '' };
    },
    handshake: async (_distro, command) => {
      asked.push(command);
      const program = command.find((part, index) => index > 0 && !part.includes('='));
      const name = program?.split('/').at(-1) ?? '';
      return (options.speaks ?? Object.keys(programs)).includes(name) ? { version: null } : null;
    },
  };
  const registry = new HarnessRegistry();
  let projects = options.projects ?? ['Ubuntu', null];
  const harnesses = new WslHarnesses({
    registry,
    projects: async () => projects.map((distro) => ({ distro })),
    commands,
  });
  let changes = 0;
  harnesses.onChange = () => {
    changes += 1;
  };
  return {
    registry,
    harnesses,
    ran,
    asked,
    changes: () => changes,
    setProjects: (next: (string | null)[]) => {
      projects = next;
    },
  };
}

test("starts a distro's own copy with the PATH of the user's shell", async () => {
  const { harnesses, registry } = setup({ fx: '0.0.21', goose: '1.50.0' });
  const launch = await harnesses.launch('Ubuntu', 'fx');
  expect(launch.binaryPath).toBe('/usr/bin/env');
  expect(launch.args).toEqual([`PATH=${PATH}`, '/home/me/.local/bin/fx', 'acp']);
  expect(launch.manifest.approvalEnv).toEqual({ FX_PERMISSION_MODE: 'ask' });
  // Nothing about Windows changed.
  expect(registry.getManifest('fx')?.certification.state).toBe('unavailable');
  await expect(harnesses.launch('Ubuntu', 'opencode')).rejects.toThrow();
});

test('checks a harness with the arguments and variables a chat starts it with', async () => {
  const { harnesses, asked } = setup({ 'code-acp': '0.9.2', muse: '1.5.5' });
  await harnesses.check();
  const command = (name: string) =>
    asked.find((parts) => parts.some((part) => part.endsWith(name)));
  expect(command('/code-acp')?.slice(-2)).toEqual(['/home/me/.local/bin/code-acp', 'acp']);
  expect(command('/muse')).toContain('MUSE_EXPERIMENTAL_ACP=on');
});

test('looks only in distros a project lives in, and once until asked again', async () => {
  const { harnesses, ran, changes, setProjects } = setup({ fx: '0.0.21' });
  setProjects([null]);
  await harnesses.check();
  expect(ran).toEqual([]);
  expect(harnesses.status('fx')).toEqual([]);

  setProjects(['Ubuntu', 'ubuntu', null]);
  await harnesses.check();
  const first = ran.length;
  expect(ran.every((line) => line.toLowerCase().startsWith('ubuntu '))).toBe(true);
  expect(harnesses.status('fx')).toMatchObject([
    { availability: 'available', blocker: null, verifiedVersion: '0.0.21' },
  ]);
  expect(harnesses.status('goose')).toMatchObject([
    { availability: 'unavailable', blocker: 'binary_not_found' },
  ]);
  expect(changes()).toBe(1);
  await harnesses.check();
  expect(ran.length).toBe(first);
  await harnesses.check(true);
  expect(ran.length).toBeGreaterThan(first);

  setProjects([null]);
  await harnesses.check(true);
  expect(harnesses.status('fx')).toEqual([]);
});

test('refuses an old version, and another program with the same name', async () => {
  const old = setup({ fx: '0.0.3' });
  await old.harnesses.check();
  expect(old.harnesses.status('fx')[0]?.blocker).toBe('version_unsupported');
  // There is a JSON viewer called fx too.
  const viewer = setup({ fx: '39.1.0' }, { speaks: [] });
  await viewer.harnesses.check();
  expect(viewer.harnesses.status('fx')[0]?.blocker).toBe('uncertified_build');
  await expect(viewer.harnesses.launch('Ubuntu', 'fx')).rejects.toThrow();
});

test('a distro that fails is not an error, and is tried again', async () => {
  const { harnesses } = setup({ fx: '0.0.21' }, { projects: ['not a distro'] });
  await harnesses.check();
  await harnesses.check();
  expect(harnesses.status('fx')).toEqual([]);
});

test('says whether the distro can start the engine, which its tools need', async () => {
  const able = setup({ fx: '0.0.21' });
  expect((await able.harnesses.launch('Ubuntu', 'fx')).wsl).toEqual({ engine: ENGINE });
  const unable = setup({ fx: '0.0.21' }, { interop: false });
  expect((await unable.harnesses.launch('Ubuntu', 'fx')).wsl).toEqual({ engine: null });
});

test("a plan counts only when the distro's own harness is signed in with it", async () => {
  const auth = 'opencode auth list --format json --standalone';
  const account = [{ type: 'credential', method: 'oauth' }];
  const signedIn = setup(
    { opencode: '2.3.2' },
    { answers: { [auth]: JSON.stringify([{ id: 'openai', connections: account }]) } },
  );
  const plans = await signedIn.harnesses.plans('Ubuntu');
  expect(await plans.isSignedIn('chatgpt-subscription', 'opencode')).toBe(true);
  const signedOut = setup({ opencode: '2.3.2' }, { answers: { [auth]: '[]' } });
  const none = await signedOut.harnesses.plans('Ubuntu');
  expect(await none.isSignedIn('chatgpt-subscription', 'opencode')).toBe(false);
});

test("outside Default a harness runs on the profile's own sign-in", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'usagii-wsl-'));
  try {
    useHarnessAccounts('work', dir, { USERPROFILE: dir, APPDATA: dir });
    const { harnesses, ran } = setup({ fx: '0.0.21', 'claude-agent-acp': '0.90.0' });
    const launch = await harnesses.launch('Ubuntu', 'fx');
    const place = '/home/me/.usagii/accounts/work';
    expect(launch.args).toContain(`HOME=${place}/fx/home`);
    expect(launch.args.slice(-2)).toEqual(['/home/me/.local/bin/fx', 'acp']);
    expect(harnesses.status('fx')[0]?.commandDir).toBe(`${place}/.bin`);
    // Its sign-in is checked in the same place.
    expect(ran.some((line) => line.includes(`CLAUDE_CONFIG_DIR=${place}/claude-code`))).toBe(true);
  } finally {
    useHarnessAccounts('default', '');
    rmSync(dir, { recursive: true, force: true });
  }
});
