import { expect, test } from 'bun:test';
import { delimiter, join } from 'node:path';
import { packageInstallCommand, type RunTool } from '../src/app/package-install';

const BUN = join(import.meta.dir, 'bun-bin');
const PNPM = join(import.meta.dir, 'pnpm-bin');
const PACKAGES = ['@a/adapter', '@b/cli'];

const tools =
  (answers: Record<string, string>): RunTool =>
  async (tool, args) =>
    answers[`${tool} ${args.join(' ')}`] ?? null;

const ALL = {
  'bun pm bin -g': BUN,
  'pnpm bin -g': PNPM,
  'pnpm --version': '11.21.0',
  'npm --version': '12.0.2',
};
const BOTH = [BUN, PNPM].join(delimiter);

test('uses Bun, then pnpm, then npm, and lets the named packages run their setup', async () => {
  expect(await packageInstallCommand(PACKAGES, tools(ALL), BOTH)).toBe(
    'bun add -g --trust @a/adapter @b/cli',
  );
  const noBun = { ...ALL, 'bun pm bin -g': '' };
  expect(await packageInstallCommand(PACKAGES, tools(noBun), BOTH)).toBe(
    'pnpm add -g "--allow-build=@a/adapter" "--allow-build=@b/cli" @a/adapter @b/cli',
  );
  expect(
    await packageInstallCommand(PACKAGES, tools({ ...noBun, 'pnpm --version': '9.15.0' }), BOTH),
  ).toBe('pnpm add -g @a/adapter @b/cli');
  expect(await packageInstallCommand(PACKAGES, tools({ 'npm --version': '12.0.2' }), BOTH)).toBe(
    'npm install -g "--allow-scripts=@a/adapter,@b/cli" @a/adapter @b/cli',
  );
});

test('skips a package manager whose programs would not be found, and says when there is none', async () => {
  expect(await packageInstallCommand(PACKAGES, tools(ALL), PNPM)).toStartWith('pnpm add');
  expect(await packageInstallCommand(PACKAGES, tools(ALL), '')).toStartWith('npm install');
  expect(await packageInstallCommand(PACKAGES, tools({}), BOTH)).toBeNull();
});
