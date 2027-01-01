import { describe, expect, test } from 'bun:test';
import { type AppCommand, serializeUserTurnEnvelope } from '@usagii/shared';
import { createRoot, createSignal, flush } from 'solid-js';
import { AppCallError, type AppRpc } from '../src/lib/app-rpc';
import {
  answerCommandApproval,
  commandApproval,
  createCommandRunner,
} from '../src/lib/command-runner';
import { bindAppCustomSlashCommands } from '../src/lib/custom-slash-commands';
import {
  createOrderedDraft,
  insertMentionAt,
  type OrderedDraftState,
  toPlainPrompt,
} from '../src/lib/ordered-draft';
import { createPromptSender } from '../src/lib/prompt-sender';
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
  const calls: unknown[] = [];
  return createRoot((dispose) => {
    const [project, setProject] = createSignal<string | null>('/a');
    const [typing, setTyping] = createSignal(false);
    const unbind = bindAppCustomSlashCommands({
      registry,
      rpc,
      project,
      typingCommand: typing,
      run: (def, call) => calls.push([def.name, call.args]),
      t: (key) => key,
    });
    return {
      files,
      registry,
      calls,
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
  test('a new command shows up at once and runs with what was typed after it', async () => {
    const it = setup();
    await settle();
    expect(it.names()).toEqual(['ship', 'mine']);
    it.files.own.push(command('review', 'own', 'Review {{arguments}} closely.'));
    it.changed();
    await settle();
    const found = it.registry.resolve('/review the parser');
    void found?.entry.run?.({ text: '/review the parser', args: found.args });
    expect(it.calls).toEqual([['review', 'the parser']]);
    expect(found?.entry.acceptsArgs).toBe(true);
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

describe('running a saved command', () => {
  type Answer =
    | { state: 'done'; prompt: string }
    | { state: 'ask'; commands: string[]; origin: 'own' }
    | { state: 'running' }
    | 'never';

  function running(answers: Answer[], outcome: 'accepted' | 'rejected' = 'accepted') {
    const asked: { id: string; approved?: string[] }[] = [];
    let rendered: ((event: { id: string; prompt?: string; error?: string }) => void) | undefined;
    const rpc = {
      call: async (_method: string, params: { id: string; approved?: string[] }) => {
        asked.push(params);
        const next = answers.shift();
        if (!next) throw new AppCallError('command_denied');
        if (next === 'never') return new Promise(() => undefined);
        return next;
      },
      on: (_topic: string, listener: typeof rendered) => {
        rendered = listener;
        return () => undefined;
      },
      onReconnect: () => () => undefined,
    } as unknown as AppRpc;
    const drafts = new Map<string, OrderedDraftState>([['a', createOrderedDraft()]]);
    let open = 'a';
    const sent: string[] = [];
    const draft = () => drafts.get(open) ?? createOrderedDraft();
    const sender = createPromptSender({
      currentDraft: draft,
      currentDraftKey: () => open,
      activeThreadId: () => open,
      updateDraftForKey: (key, updater) => {
        drafts.set(key, updater(drafts.get(key) ?? createOrderedDraft()));
        return true;
      },
      sendCurrentDraft: async () => {
        sent.push(toPlainPrompt(draft()));
        return outcome;
      },
    });
    const notes: string[] = [];
    const runner = createCommandRunner({
      rpc,
      chat: () => ({}),
      project: () => '/a',
      sender,
      notify: (_tone, message) => notes.push(message),
      t: (key) => key,
    });
    return {
      asked,
      sent,
      notes,
      run: (reopen?: () => boolean) =>
        runner.run(
          { name: 'ship' },
          { args: 'now', text: '/ship now', ...(reopen ? { reopen } : {}) },
        ),
      finish: (event: { prompt?: string; error?: string }) =>
        rendered?.({ id: asked.at(-1)?.id ?? '', ...event }),
      openChat: (key: string) => {
        open = key;
      },
      draftOf: (key: string) => toPlainPrompt(drafts.get(key) ?? createOrderedDraft()),
      parts: () => draft().parts,
      type: (text: string) => drafts.set(open, createOrderedDraft(text)),
      attach: (label: string) =>
        drafts.set(
          open,
          insertMentionAt(
            draft(),
            { partIndex: draft().parts.length, start: 0, end: 0 },
            { prefix: '@', mentionKind: 'file', ref: `@file:${label}`, label },
          ),
        ),
    };
  }

  test('sends the filled-in message, with its attachments and every backslash as it is', async () => {
    const message = serializeUserTurnEnvelope({
      prompt: 'Use @file:a.ts, keep \\@b.ts and !`x`',
      pills: [{ prefix: '@', kind: 'file', ref: '@file:a.ts', label: 'a.ts' }],
    });
    const it = running([{ state: 'done', prompt: message }]);
    it.run();
    await settle();
    expect(it.sent).toEqual([message]);
  });

  test('a message that reads like a shell line or a command is only text', async () => {
    for (const prompt of ['!rm -rf build', '/compact']) {
      const it = running([{ state: 'done', prompt }]);
      it.run();
      await settle();
      expect(it.sent).toEqual([prompt]);
    }
  });

  test('asks before shell commands and sends nothing on no', async () => {
    const it = running([
      { state: 'ask', commands: ['git diff'], origin: 'own' },
      { state: 'running' },
    ]);
    it.run();
    await settle();
    expect(commandApproval()).toMatchObject({ name: 'ship', commands: ['git diff'] });
    answerCommandApproval(true);
    await settle();
    expect(it.asked[1]?.approved).toEqual(['git diff']);
    expect(it.sent).toEqual([]);
    it.finish({ prompt: 'Ship it' });
    await settle();
    expect(it.sent).toEqual(['Ship it']);

    const no = running([{ state: 'ask', commands: ['git diff'], origin: 'own' }]);
    no.run();
    await settle();
    answerCommandApproval(false);
    await settle();
    expect(no.asked).toHaveLength(1);
    expect(no.sent).toEqual([]);
    expect(no.draftOf('a')).toBe('/ship now');
  });

  test('a rejected message keeps the words typed since and what was attached', async () => {
    const it = running([{ state: 'running' }], 'rejected');
    it.attach('a.ts');
    it.run();
    await settle();
    it.type('next');
    it.attach('b.ts');
    it.finish({ prompt: 'Ship it' });
    await settle();
    const text = it.draftOf('a');
    for (const piece of ['next', 'Ship it', '@file:b.ts']) expect(text).toContain(piece);
    const ids = it.parts().map((part) => part.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('the arguments bar comes back filled in, else the command as text', async () => {
    let bar = 0;
    const filled = running([]);
    filled.run(() => {
      bar += 1;
      return true;
    });
    await settle();
    expect([bar, filled.draftOf('a')]).toEqual([1, '']);
    const text = running([]);
    text.run(() => false);
    await settle();
    expect(text.draftOf('a')).toBe('/ship now');
  });

  test('a message that is ready after the chat changed waits as a draft there', async () => {
    const it = running([{ state: 'running' }]);
    it.run();
    await settle();
    it.openChat('b');
    it.finish({ prompt: 'Ship it' });
    await settle();
    expect(it.sent).toEqual([]);
    expect(it.draftOf('a')).toBe('Ship it');
    expect(it.notes).toEqual(['slash.run.running', 'slash.run.waiting']);
  });

  test('an engine that never answers gives the command back in the end', async () => {
    const real = globalThis.setTimeout;
    const late: (() => void)[] = [];
    globalThis.setTimeout = ((run: () => void, ms?: number) => {
      if ((ms ?? 0) < 60_000) return real(run, ms);
      late.push(run);
      return real(() => undefined, 0);
    }) as typeof setTimeout;
    try {
      const it = running(['never']);
      it.run();
      await settle();
      expect(it.draftOf('a')).toBe('');
      for (const run of late) run();
      await settle();
      expect(it.draftOf('a')).toBe('/ship now');
      expect(it.notes).toEqual(['slash.run.failed']);
    } finally {
      globalThis.setTimeout = real;
    }
  });

  test('words typed while it runs stay, and a refusal says why', async () => {
    const it = running([{ state: 'running' }]);
    it.run();
    await settle();
    it.type('next thought');
    it.finish({ prompt: 'Ship it' });
    await settle();
    expect(it.sent).toEqual(['Ship it']);
    expect(it.draftOf('a')).toBe('next thought');

    const refused = running([]);
    refused.run();
    await settle();
    expect(refused.notes).toEqual(['slash.run.denied']);
    expect(refused.draftOf('a')).toBe('/ship now');
  });
});
