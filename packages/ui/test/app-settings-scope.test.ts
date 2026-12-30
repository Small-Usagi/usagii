import { expect, test } from 'bun:test';
import type { AppRpc } from '../src/lib/app-rpc';
import { createAppSettings } from '../src/lib/app-settings';
import { flushMacrotasks } from './helpers/timing';

test('a project keeps its settings when its folder is spelled another way', async () => {
  const rpc = {
    call: async () => ({ value: {}, projects: { 'C:\\Repo': { color: 'violet' } } }),
    on: () => () => undefined,
    onReconnect: () => () => undefined,
  } as unknown as AppRpc;
  const setting = createAppSettings(rpc).setting('project');
  await flushMacrotasks(2);
  expect(setting.value('c:/repo/').color).toBe('violet');
  expect(setting.own('c:/repo/')).toEqual({ color: 'violet' });
  // An unsaved change lands on the same project, not beside it.
  void setting.save({ icon: 'rocket' }, 'c:/repo/');
  expect(setting.own('C:\\Repo')).toEqual({ color: 'violet', icon: 'rocket' });
});
