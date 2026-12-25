import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HarnessInstall } from '@usagii/shared';
import { HarnessRegistry } from '../src/acp/registry';
import { type Fetch, parseAcpRegistry } from '../src/harness-install/acp-registry';
import { HarnessInstaller } from '../src/harness-install/installer';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const newRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'usagii-installer-'));
  roots.push(root);
  return root;
};

const PROGRAM = 'pretend program';
const URL_ = 'https://vendor.test/goose.exe';

function registryJson(sha256: string | undefined, version = '1.2.0', args = ['serve']) {
  return {
    agents: [
      {
        id: 'goose',
        version,
        distribution: {
          binary: {
            'windows-x86_64': { archive: URL_, cmd: './goose.exe', args, sha256 },
          },
        },
      },
      { id: 'broken' },
    ],
  };
}

function setup(
  options: {
    readonly root?: string;
    readonly sha256?: string;
    readonly version?: string;
    readonly answersTo?: string;
    readonly registryArgs?: string[];
    readonly body?: () => BodyInit;
  } = {},
) {
  const root = options.root ?? newRoot();
  const registry = new HarnessRegistry();
  const changes: HarnessInstall[] = [];
  const fetchFn: Fetch = async (url) =>
    url === URL_
      ? new Response(options.body?.() ?? PROGRAM)
      : Response.json(
          registryJson(
            options.sha256 ?? createHash('sha256').update(PROGRAM).digest('hex'),
            options.version,
            options.registryArgs,
          ),
        );
  const installer = new HarnessInstaller({
    root,
    registry,
    fetchFn,
    sources: { goose: { registryId: 'goose', bin: 'goose', approxMb: 5 } },
    handshake: async (_path, args) =>
      (args[0] ?? 'nothing') === (options.answersTo ?? 'acp') ? { version: null } : null,
  });
  installer.onChange = (install) => changes.push(install);
  const goose = (): HarnessInstall | undefined => installer.list()[0];
  return { root, registry, installer, changes, goose };
}

test('installs a checked download, uses that copy, and removes it again', async () => {
  const { root, registry, installer, changes, goose } = setup();
  const firstInstalls: string[] = [];
  installer.onFirstInstall = async (id) => void firstInstalls.push(id);
  installer.install('goose');
  await installer.settled();
  expect(goose()).toMatchObject({ installed: { version: '1.2.0' }, job: null, error: null });
  expect(changes.map((change) => change.job?.phase)).toEqual([
    'preparing',
    'downloading',
    'checking',
    undefined,
  ]);
  const command = join(root, 'bin', 'goose.cmd');
  expect(registry.installedCopy('goose')).toEqual({ binaryPath: command });
  // Relative, so the user's folder name never ends up in a file that cmd reads.
  expect(readFileSync(command, 'utf8')).toMatch(/"%~dp0\.\.\\agents\\goose\\\w+\\goose\.exe" %\*/);

  // Installing over it is an update, not a first install.
  installer.install('goose');
  await installer.settled();
  expect(firstInstalls).toEqual(['goose']);

  // The next start still knows it.
  const again = setup({ root });
  expect(again.goose()?.installed?.version).toBe('1.2.0');
  await again.installer.uninstall('goose');
  expect(again.goose()?.installed).toBeNull();
  expect(again.registry.installedCopy('goose')).toBeUndefined();
  expect(existsSync(command)).toBe(false);
  expect(readdirSync(join(root, 'agents', 'goose'))).toEqual([]);
});

test('starts it the way the registry says when the built-in arguments do not work', async () => {
  const { registry, installer } = setup({ answersTo: 'serve' });
  installer.install('goose');
  await installer.settled();
  expect(registry.getManifest('goose')?.acpArgs).toEqual(['serve']);
  expect(registry.builtInArgs('goose')).toEqual(['acp']);
});

test('never drops one of its own arguments to make it start', async () => {
  const { installer, goose } = setup({ registryArgs: [], answersTo: 'nothing' });
  installer.install('goose');
  await installer.settled();
  expect(goose()).toMatchObject({ installed: null, error: 'not_working' });
});

test('keeps the working copy when an update has a wrong checksum or does not answer', async () => {
  const first = setup();
  first.installer.install('goose');
  await first.installer.settled();
  for (const [options, error] of [
    [{ sha256: 'a'.repeat(64) }, 'download_failed'],
    [{ answersTo: 'other' }, 'not_working'],
  ] as const) {
    const next = setup({ root: first.root, version: '1.3.0', ...options });
    next.installer.install('goose');
    await next.installer.settled();
    expect(next.goose()).toMatchObject({ installed: { version: '1.2.0' }, error });
    expect(readdirSync(join(first.root, 'agents', 'goose'))).toHaveLength(1);
    expect(existsSync(join(first.root, 'bin', 'goose.cmd'))).toBe(true);
  }
});

test('cancelling leaves nothing behind and is not an error', async () => {
  const { root, installer, goose } = setup({
    body: () =>
      new ReadableStream({
        async pull(controller) {
          await Bun.sleep(5);
          controller.enqueue(new TextEncoder().encode('more'));
        },
      }),
  });
  installer.install('goose');
  await Bun.sleep(40);
  expect(goose()?.job?.phase).toBe('downloading');
  installer.cancel('goose');
  await installer.settled();
  expect(goose()).toMatchObject({ installed: null, job: null, error: null });
  expect(readdirSync(join(root, 'agents', 'goose'))).toEqual([]);
  expect(readdirSync(root).filter((name) => name.startsWith('trial-'))).toEqual([]);
});

test('says when a newer version is out', async () => {
  const first = setup();
  first.installer.install('goose');
  await first.installer.settled();
  const next = setup({ root: first.root, version: '1.3.0' });
  next.installer.list();
  await Bun.sleep(20);
  expect(next.goose()?.update).toBe('1.3.0');
});

test('reads the ACP registry, and refuses a download without a checksum', () => {
  expect(parseAcpRegistry(registryJson(undefined)).get('goose')).toEqual({
    version: '1.2.0',
    args: ['serve'],
    download: null,
  });
  expect(parseAcpRegistry(registryJson(undefined)).has('broken')).toBe(false);
  expect(parseAcpRegistry('nonsense').size).toBe(0);
});
