import { describe, expect, test } from 'bun:test';
import type { AppCommand } from '@usagii/shared';
import { createRoot, createSignal, flush } from 'solid-js';
import type { AppRpc } from '../src/lib/app-rpc';
import { bindAppCustomSlashCommands } from '../src/lib/custom-slash-commands';
import { createSlashCommandRegistry } from '../src/registries/slashCommandRegistry';

const command = (name: string, origin: AppCommand['origin'], template = 'Go.'): AppCommand => ({
  name,
  source: 'custom',
  template,
  origin,
});
const settle = async (): Promise<void> => {
  flush();
  await Bun.sleep(0);
  flush();
};

function setup() {
  const files: { own: AppCommand[]; repos: Record<string, AppCommand[]>; fail: boolean } = {
    own: [command('mine', 'own')],
    repos: { '/a': [command('ship', 'project')], '/b': [] },
    fail: false,
  };
  const listeners = new Map<string, () => void>();
  const rpc = {
    call: async (_method: string, params: { readonly project?: string }) => {
      if (files.fail) throw new Error('engine is away');
      return { commands: [...(files.repos[params.project ?? ''] ?? []), ...files.own] };
    },
    on: (topic: string, listener: () => void) => {
      listeners.set(topic, listener);
      return () => listeners.delete(topic);
    },
    onReconnect: () => () => undefined,
  } as unknown as AppRpc;
  const registry = createSlashCommandRegistry();
  const sent: string[] = [];
  return createRoot((dispose) => {
    const [project, setProject] = createSignal<string | null>('/a');
    const [typing, setTyping] = createSignal(false);
    const unbind = bindAppCustomSlashCommands({
      registry,
      rpc,
      project,
      typingCommand: typing,
      sendPrompt: (prompt) => sent.push(prompt),
      t: (key) => key,
    });
    return {
      files,
      registry,
      sent,
      setProject,
      setTyping,
      names: () => registry.list().map((entry) => entry.command),
      changed: () => listeners.get('commands.changed')?.(),
      dispose: () => {
        unbind();
        dispose();
      },
    };
  });
}

describe('saved commands in the slash menu', () => {
  test('a new command shows up at once and sends its prompt with the arguments', async () => {
    const it = setup();
    await settle();
    expect(it.names()).toEqual(['ship', 'mine']);
    it.files.own.push(command('review', 'own', 'Review $ARGUMENTS closely.'));
    it.changed();
    await settle();
    const found = it.registry.resolve('/review the parser');
    void found?.entry.run?.({ text: '/review the parser', args: found.args });
    expect(it.sent).toEqual(['Review the parser closely.']);
    it.dispose();
    expect(it.names()).toEqual([]);
  });

  test('repo commands leave with their project, even when the next list fails', async () => {
    const it = setup();
    await settle();
    it.setProject('/b');
    await settle();
    expect(it.names()).toEqual(['mine']);
    it.setProject('/a');
    await settle();
    expect(it.names()).toEqual(['ship', 'mine']);
    it.files.fail = true;
    it.setProject('/b');
    await settle();
    expect(it.names()).toEqual([]);
    it.dispose();
  });

  test('typing a slash picks up repo files that changed, and leaves an unchanged list alone', async () => {
    const it = setup();
    await settle();
    const before = it.registry.list()[0];
    it.setTyping(true);
    await settle();
    expect(it.registry.list()[0]).toBe(before as NonNullable<typeof before>);
    it.setTyping(false);
    await settle();
    it.files.repos['/a'] = [command('deploy', 'project')];
    it.setTyping(true);
    await settle();
    expect(it.names()).toEqual(['deploy', 'mine']);
    it.dispose();
  });
});
