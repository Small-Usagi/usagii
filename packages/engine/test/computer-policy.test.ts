import { expect, test } from 'bun:test';
import {
  COMPUTER_SETTINGS_DEFAULTS,
  type ComputerAppRule,
  type StoredAppSetting,
} from '@usagii/shared';
import { computerAppPolicy, pinComputerRule } from '../src/computer-use/policy';

const HERE = { app: 'notepad', path: 'c:\\windows\\notepad.exe' };
const rule = (policy: ComputerAppRule['policy'], path?: string): ComputerAppRule => ({
  id: 'Notepad',
  name: 'Notepad',
  policy,
  ...(path ? { path } : {}),
});

test('Never is for the name, Always allow for the one program', () => {
  const policy = (apps: ComputerAppRule[], rest: 'ask' | 'deny' = 'ask') =>
    computerAppPolicy({ ...COMPUTER_SETTINGS_DEFAULTS, rest, apps }, HERE);
  expect(policy([])).toMatchObject({ policy: 'ask', lookAlike: false });
  expect(policy([rule('deny', 'c:\\other\\notepad.exe')]).policy).toBe('deny');
  expect(policy([rule('allow', HERE.path)])).toMatchObject({ policy: 'allow', unpinned: false });
  expect(policy([rule('allow', 'C:\\Windows\\Notepad.exe')])).toMatchObject({
    policy: 'allow',
    unpinned: false,
  });
  expect(policy([rule('allow')])).toMatchObject({ policy: 'allow', unpinned: true });
  const elsewhere = [rule('allow', 'c:\\other\\notepad.exe')];
  expect(policy(elsewhere)).toMatchObject({ policy: 'ask', lookAlike: true });
  expect(policy(elsewhere, 'deny').policy).toBe('deny');
  expect(policy([rule('ask')], 'deny').policy).toBe('ask');
  expect(policy([...elsewhere, rule('deny')]).policy).toBe('deny');
});

test('an old rule gets its path where it is kept, in the app or in the project', async () => {
  const pin = async (stored: StoredAppSetting, project: string | null) => {
    const written: [unknown, unknown][] = [];
    await pinComputerRule(
      {
        stored: async () => stored,
        get: async (_, own) =>
          ({
            ...COMPUTER_SETTINGS_DEFAULTS,
            ...(own ? stored.projects[own] : stored.value),
          }) as never,
        patch: async (_, patch, own) => {
          written.push([patch, own]);
          return stored;
        },
      },
      project,
      HERE,
    );
    return written;
  };
  const old = { apps: [rule('ask'), rule('allow')] };
  const pinned = { apps: [rule('ask'), rule('allow', HERE.path)] };
  expect(await pin({ value: old, projects: {} }, null)).toEqual([[pinned, null]]);
  expect(await pin({ value: old, projects: {} }, '/repo')).toEqual([[pinned, null]]);
  expect(await pin({ value: {}, projects: { '/repo': old } }, '/repo')).toEqual([
    [pinned, '/repo'],
  ]);
  expect(await pin({ value: pinned, projects: {} }, null)).toEqual([]);
});
