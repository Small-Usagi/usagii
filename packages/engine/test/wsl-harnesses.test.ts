import { expect, test } from 'bun:test';
import { HarnessRegistry } from '../src/acp/registry';
import { type DistroCommands, WslHarnesses } from '../src/acp/wsl-harnesses';

const PATH = '/home/me/.local/bin:/usr/bin:/mnt/c/Windows';

/** A pretend distro with `programs` (name to version). `speaks`: which of them answer over ACP. */
function setup(
  programs: Readonly<Record<string, string>>,
  options: { readonly speaks?: readonly string[]; readonly projects?: (string | null)[] } = {},
) {
  const ran: string[] = [];
  const commands: DistroCommands = {
    run: async (distro, command) => {
      if (distro === 'not a distro') throw new Error('no such distro');
      ran.push([distro, ...command.filter((part) => !part.includes('\n')).slice(0, 5)].join(' '));
      if (command[0] === 'sh') {
        const wanted = command.slice(4);
        const found = Object.keys(programs).filter((name) => wanted.includes(name));
        const lines = found.map((name) => `${name}\t/home/me/.local/bin/${name}`);
        return { exitCode: 0, stdout: [PATH, ...lines, ''].join('\n'), stderr: '' };
      }
      const name = command[2]?.split('/').at(-1) ?? '';
      return { exitCode: 0, stdout: `${name} ${programs[name]}\n`, stderr: '' };
    },
    handshake: async (_distro, command) => {
      const name = command[2]?.split('/').at(-1) ?? '';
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
