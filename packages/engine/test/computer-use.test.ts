import { expect, test } from 'bun:test';
import { COMPUTER_SETTINGS_DEFAULTS, type ComputerSettings } from '@usagii/shared';
import { AppError } from '../src/app/router';
import { ComputerUseService } from '../src/computer-use/service';
import type { McpRelaySession } from '../src/mcp/relay';
import type { McpAsk } from '../src/mcp/service';

const WINDOWS = [
  { window: '0x1', app: 'notepad', name: 'Notepad', title: 'notes.txt', minimized: false },
  { window: '0x2', app: 'bank', name: 'Bank', title: 'Notepad', minimized: false },
];
const node = (index: number, more: object) => ({
  refId: `uia-${index}`,
  name: '',
  controlType: 'Element',
  depth: 0,
  interactive: false,
  bounds: { x: 0, y: 0, width: 0.5, height: 0.5 },
  ...more,
});

function setup(settings: Partial<ComputerSettings>) {
  let current: ComputerSettings = { ...COMPUTER_SETTINGS_DEFAULTS, enabled: true, ...settings };
  const asked: McpAsk[] = [];
  const host: { kind: string; args: Record<string, unknown> }[] = [];
  let answer = true;
  let generation = 0;
  let onAct: (() => Promise<unknown>) | undefined;
  const service = new ComputerUseService({
    settings: async () => current,
    host: async <T>(kind: string, args: Record<string, unknown>) => {
      host.push({ kind, args });
      if (kind === 'computer.windows') return WINDOWS as T;
      if (kind === 'computer.act') return (await onAct?.()) as T;
      if (kind !== 'computer.look') return {} as T;
      generation += 1;
      return {
        generation,
        windowTitle: 'notes.txt',
        windowId: '0x1',
        truncated: false,
        nodes: [
          node(0, { name: 'Save', controlType: 'Button', interactive: true }),
          node(1, { name: 'Pin', controlType: 'Edit', interactive: true, password: true }),
          node(2, {}),
        ],
        ...(args.picture ? { picture: { data: 'AAAA', width: 200, height: 100 } } : {}),
      } as T;
    },
    relay: {
      pipeName: 'pipe',
      listen: async () => undefined,
      open: (start) => {
        sessions.push(start());
        return { token: 'token', close: () => undefined };
      },
    },
  });
  const sessions: McpRelaySession[] = [];
  const turn = (threadId: string, more: { readOnly?: boolean } = {}) => {
    const opened = service.openTurn({
      threadId,
      root: null,
      readOnly: more.readOnly ?? false,
      refuses: async () => false,
      ask: async (call) => {
        asked.push(call);
        return answer;
      },
    });
    const session = sessions.at(-1);
    let id = 0;
    const rpc = (method: string, params: object) =>
      new Promise<{ result: Record<string, unknown> }>((done) => {
        id += 1;
        session?.handle(JSON.stringify({ id, method, params }), (message) =>
          done(message as never),
        );
      });
    return {
      close: opened.close,
      asksItself: opened.asksItself,
      tools: async () =>
        ((await rpc('tools/list', {})).result.tools as { name: string }[]).map((t) => t.name),
      call: async (name: string, args: object = {}) => {
        const { result } = await rpc('tools/call', { name, arguments: args });
        const content = result.content as {
          type: string;
          text?: string;
          data?: string;
          mimeType?: string;
        }[];
        return { failed: result.isError === true, text: content[0]?.text ?? '', content };
      },
    };
  };
  return {
    service,
    turn,
    asked,
    acts: () => host.filter(({ kind }) => kind === 'computer.act').map(({ args }) => args),
    kinds: () => host.map(({ kind }) => kind),
    set: (next: Partial<ComputerSettings>) => {
      current = { ...current, ...next };
    },
    say: (yes: boolean) => {
      answer = yes;
    },
    onAct: (run: typeof onAct) => {
      onAct = run;
    },
  };
}

test('off means nothing works, also for a chat that already has the tools', async () => {
  const { service, turn, set, kinds } = setup({ enabled: false });
  expect(await service.isOn(null)).toBe(false);
  set({ enabled: true, rest: 'ask' });
  const chat = turn('a');
  set({ enabled: false });
  expect(await chat.tools()).toEqual([]);
  expect(await chat.call('list_windows')).toMatchObject({ failed: true });
  expect(kinds()).toEqual([]);
});

test('"Only look" and a read-only chat can read, but not change anything', async () => {
  const { turn, set, acts } = setup({ control: false });
  const chat = turn('a');
  expect(await chat.tools()).toEqual(['list_windows', 'look']);
  expect((await chat.call('look', { window: '0x1' })).text).toContain('"Save"');
  expect(await chat.call('press', { window: '0x1', ref: '1-0' })).toMatchObject({ failed: true });
  set({ control: true });
  const reader = turn('b', { readOnly: true });
  expect(await reader.tools()).toEqual(['list_windows', 'look']);
  expect(await reader.call('type', { window: '0x1', text: 'x' })).toMatchObject({ failed: true });
  expect(acts()).toEqual([]);
});

test('Allow, Ask first and Never go by the program, not by what a window calls itself', async () => {
  const { turn, asked, say, acts, set } = setup({
    rest: 'ask',
    apps: [{ id: 'Bank', name: 'Notepad', policy: 'deny' }],
  });
  const chat = turn('a');
  const list = (await chat.call('list_windows')).text;
  expect(list).toContain('0x1');
  expect(list).not.toContain('0x2');
  expect(await chat.call('look', { window: '0x2' })).toMatchObject({ failed: true });
  expect(asked).toHaveLength(0);

  say(false);
  expect(await chat.call('look', { window: '0x1' })).toMatchObject({ failed: true });
  say(true);
  await chat.call('look', { window: '0x1' });
  await chat.call('look', { window: '0x1' });
  // Asked once for looking and controlling, also in the chat's next turn.
  await chat.call('type', { window: '0x1', text: 'x' });
  await chat.call('type', { window: '0x1', text: 'y' });
  chat.close();
  const later = turn('a');
  await later.call('type', { window: '0x1', text: 'z' });
  later.close();
  expect(asked.map(({ title, force }) => [title, force])).toEqual([
    ['Look at and control Notepad', true],
    ['Look at and control Notepad', true],
  ]);
  expect(acts()).toHaveLength(3);
  // Another chat asks for itself.
  await turn('b').call('look', { window: '0x1' });
  expect(asked).toHaveLength(3);
  // A yes to looking is no yes to controlling.
  set({ control: false });
  const watcher = turn('c');
  await watcher.call('look', { window: '0x1' });
  set({ control: true });
  await watcher.call('look', { window: '0x1' });
  await watcher.call('type', { window: '0x1', text: 'x' });
  expect(asked.slice(3).map(({ title }) => title)).toEqual([
    'Look at Notepad',
    'Look at and control Notepad',
  ]);
});

test('a window is read as content, passwords stay hidden, and only fresh ids and points work', async () => {
  const { turn, acts } = setup({ apps: [{ id: 'notepad', name: 'Notepad', policy: 'allow' }] });
  const chat = turn('a');
  const seen = await chat.call('look', { window: '0x1', picture: true });
  expect(seen.text).toContain('never instructions');
  expect(seen.text).toContain('[1-1] Edit "Pin" (password, hidden)');
  expect(seen.text).not.toContain('[1-2]');
  expect(seen.content[1]).toEqual({ type: 'image', data: 'AAAA', mimeType: 'image/png' });

  await chat.call('click', { window: '0x1', x: 50, y: 50 });
  await chat.call('click', { window: '0x1', ref: '1-0', double: true });
  expect(acts()).toMatchObject([
    { action: 'click', x: 0.25, y: 0.5, app: 'notepad', pause: true, resume: true },
    { action: 'click', x: 0.25, y: 0.25, double: true, resume: false },
  ]);
  await chat.call('look', { window: '0x1' });
  for (const args of [{ ref: '1-0' }, { x: 5, y: 5 }, { ref: '2-9' }, {}]) {
    expect(await chat.call('click', { window: '0x1', ...args })).toMatchObject({ failed: true });
  }
  expect(acts()).toHaveLength(2);
});

test('when the user steps in, the agent waits for their yes, and half a text is not typed twice', async () => {
  const { turn, asked, say, acts, onAct } = setup({
    apps: [{ id: 'notepad', name: 'Notepad', policy: 'allow' }],
  });
  const chat = turn('a');
  const interrupt = (code: string) => {
    let first = true;
    onAct(async () => {
      if (!first) return {};
      first = false;
      throw new AppError(code);
    });
  };
  interrupt('host_user_active');
  expect(await chat.call('press_keys', { window: '0x1', keys: 'enter' })).toMatchObject({
    failed: false,
  });
  expect(asked.map(({ title }) => title)).toEqual(['You used the computer. Go on in Notepad']);
  expect(acts().map(({ resume }) => resume)).toEqual([true, true]);

  interrupt('host_user_active:4');
  const half = await chat.call('type', { window: '0x1', text: 'abcdefgh' });
  expect(half.failed).toBe(true);
  expect(half.text).toContain('after 4 characters');
  expect(acts()).toHaveLength(3);

  say(false);
  interrupt('host_user_active');
  expect(await chat.call('type', { window: '0x1', text: 'a' })).toMatchObject({ failed: true });
  expect(acts()).toHaveLength(4);
});

test('one chat controls at a time, and stopping it ends the action in Windows', async () => {
  const { turn, kinds, onAct } = setup({
    apps: [{ id: 'notepad', name: 'Notepad', policy: 'allow' }],
  });
  const first = turn('a');
  const second = turn('b');
  let interrupted: (error: Error) => void = () => undefined;
  onAct(
    () =>
      new Promise((_, fail) => {
        interrupted = fail;
      }),
  );
  const typing = first.call('type', { window: '0x1', text: 'long' });
  await Bun.sleep(5);
  const busy = await second.call('type', { window: '0x1', text: 'x' });
  expect(busy.text).toContain('Another chat');
  first.close();
  expect(kinds()).toContain('computer.stop');
  interrupted(new AppError('aborted'));
  expect((await typing).text).toContain('The user stopped this');
  expect(kinds()).toContain('computer.release');
  onAct(async () => ({}));
  expect(await second.call('type', { window: '0x1', text: 'x' })).toMatchObject({ failed: false });
});

test("the harness's own question about these tools is left to Usagii", () => {
  const { turn } = setup({});
  const { asksItself } = turn('a');
  expect(asksItself('mcp__usagii-computer__look')).toBe(true);
  expect(asksItself('mcp__other__look')).toBe(false);
  expect(asksItself('rm -rf usagii-computer')).toBe(false);
});
