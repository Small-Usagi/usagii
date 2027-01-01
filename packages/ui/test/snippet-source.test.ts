import { describe, expect, test } from 'bun:test';
import type { AppRpc } from '../src/lib/app-rpc';
import { createSkillSource } from '../src/lib/snippet-source';

function fakeRpc() {
  const calls: unknown[] = [];
  let changed = (): void => undefined;
  const rpc = {
    call: async (_method: string, input: unknown) => {
      calls.push(input);
      return { skills: [{ name: `skill-${calls.length}`, description: '' }] };
    },
    on: (_topic: string, listener: () => void) => {
      changed = listener;
      return () => undefined;
    },
  } as unknown as AppRpc;
  return { rpc, calls, change: () => changed() };
}

describe('the skills `$` lists', () => {
  test('are read once while someone types, and again after a change or in another project', async () => {
    const { rpc, calls, change } = fakeRpc();
    let project = 'C:/one';
    const skills = createSkillSource(rpc, () => ({ project }));
    expect(await skills()).toEqual(await skills());
    expect(calls).toEqual([{ chat: { project: 'C:/one' } }]);
    change();
    expect((await skills())[0]?.name).toBe('skill-2');
    project = 'C:/two';
    await skills();
    expect(calls[2]).toEqual({ chat: { project: 'C:/two' } });
  });
});
