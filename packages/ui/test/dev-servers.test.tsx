import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import type { JSX } from '@solidjs/web';
import type { DevTarget } from '@usagii/shared';
import { flush } from 'solid-js';
import { SessionStatusMark } from '../src/components/chat/sidebar/SessionStatusMark';
import { DevServerButton } from '../src/features/devserver/DevServerButton';
import { DevServerCards } from '../src/features/devserver/DevServerCard';
import { DevServersDrawer } from '../src/features/devserver/DevServersDrawer';
import { DevServersContext, type DevServersHost } from '../src/features/devserver/host';
import { anchorTurnId } from '../src/features/devserver/runs';
import {
  type OpenBrowserPreviewOptions,
  useDevServerStore,
} from '../src/features/devserver/useDevServerStore';
import { createI18n } from '../src/i18n/catalog';
import { createSyncedSignal } from '../src/lib/sync-signal';
import { PrimitiveI18nProvider } from '../src/primitives';

afterEach(cleanup);

const WEB: DevTarget = {
  id: 'web',
  label: 'Vite',
  kind: 'web',
  command: 'bun run dev',
  cwd: '/repo',
  packageManager: 'bun',
  autoOpenPreview: true,
  status: 'idle',
};

const settle = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  flush();
};

/** An engine with one server per folder, and the shell around it. */
function setup(
  folders: readonly string[] | undefined = ['/repo'],
  openThread: string | null = 'chat-1',
) {
  let thread = openThread;
  const failStops = new Set<string>();
  let failLists: string | true | null = null;
  const calls: string[] = [];
  const opened: { url: string; options: OpenBrowserPreviewOptions }[] = [];
  const asked: string[] = [];
  const terminals: string[] = [];
  let failLaunch = false;
  /** What an engine call waits for before it answers. */
  const waits: { stop?: Promise<void>; launch?: Promise<void> } = {};
  const store = useDevServerStore({
    ipc: {
      listDevServers: async ({ worktreePath, distro }) => {
        calls.push(`list ${worktreePath}${distro ? ` in ${distro}` : ''}`);
        if (failLists === true || failLists === worktreePath) throw new Error('no answer');
        return { worktreePath, targets: [WEB] };
      },
      launchDevServer: async ({ worktreePath, targetId, threadId, distro }) => {
        calls.push(`launch ${worktreePath} for ${threadId}${distro ? ` in ${distro}` : ''}`);
        await waits.launch;
        if (failLaunch) throw new Error('no terminal');
        const target: DevTarget = {
          ...WEB,
          id: targetId,
          status: 'running',
          ptyId: `pty-${worktreePath}`,
          url: 'http://127.0.0.1:5173',
          startedAt: Date.now(),
          ...(threadId ? { threadId } : {}),
        };
        return { worktreePath, target };
      },
      stopDevServer: async ({ worktreePath }) => {
        calls.push(`stop ${worktreePath}`);
        await waits.stop;
        if (failStops.has(worktreePath)) throw new Error('stuck');
        return { worktreePath, target: WEB };
      },
    },
    getActiveWorktreePath: () => '/repo',
    getActiveThreadId: () => thread,
    getDistro: (path) => (path.startsWith('/home') ? 'Ubuntu' : null),
    onOpenBrowserPreview: (url, options) => opened.push({ url, options }),
    onFocusTerminal: (ptyId) => terminals.push(ptyId),
  });
  const host: DevServersHost = {
    store,
    placeOf: (path) => path.slice(1),
    offers: () => true,
    sessionTitle: () => 'Checkout page',
    openSession: (id) => calls.push(`open ${id}`),
    openDrawer: () => calls.push('drawer'),
    drawerOpen: () => true,
    folders: () => folders,
    readFolders: () => calls.push('read folders'),
    askToFix: ({ target }) => asked.push(target.errorMessage ?? ''),
    report: (work) => void work.catch(() => calls.push('failed')),
    stopAll: () => void store.stopAll(),
  };
  const show = (view: () => JSX.Element) =>
    render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <DevServersContext value={host}>{view()}</DevServersContext>
      </PrimitiveI18nProvider>
    ));
  const crash = (path = '/repo'): void => {
    store.handleEvent({
      v: 1,
      kind: 'dev_server_stopped',
      worktreePath: path,
      targetId: 'web',
      status: 'error',
      exitCode: 1,
      errorMessage: 'Port 5173 is already in use',
    });
    flush();
  };
  return {
    store,
    host,
    calls,
    opened,
    asked,
    terminals,
    show,
    crash,
    failStops,
    waits,
    failLaunches: () => {
      failLaunch = true;
    },
    failLists: (only: string | true | null = true) => {
      failLists = only;
    },
    openChat: (id: string) => {
      thread = id;
    },
  };
}

const READY = {
  v: 1,
  kind: 'dev_server_ready',
  worktreePath: '/repo',
  port: 5173,
  url: 'http://127.0.0.1:5173',
} as const;

describe('dev server store', () => {
  test('a web server opens its preview once, without focus, and not again after it was closed', () => {
    const { store, opened } = setup();
    const target: DevTarget = { ...WEB, status: 'running', detectedPort: 5173 };
    store.handleEvent({ ...READY, threadId: 'chat-1', target });
    expect(opened).toEqual([
      {
        url: 'http://127.0.0.1:5173',
        options: { preserveFocus: true, port: 5173, threadId: 'chat-1' },
      },
    ]);
    store.handleEvent({ ...READY, threadId: 'chat-1', target });
    expect(opened).toHaveLength(1);

    const closed = setup();
    closed.store.recordPreviewDismissed('chat-1', 5173);
    closed.store.handleEvent({ ...READY, threadId: 'chat-1', target });
    expect(closed.opened).toEqual([]);
  });

  test('servers of another chat, another project and desktop apps never open a preview', () => {
    const { store, opened } = setup();
    const target: DevTarget = { ...WEB, status: 'running', detectedPort: 5173 };
    store.handleEvent({ ...READY, threadId: 'chat-2', target });
    store.handleEvent({ ...READY, worktreePath: '/other', target });
    store.handleEvent({ ...READY, target: { ...target, kind: 'desktop-tauri' } });
    store.handleEvent({ ...READY, target: { ...target, suppressedRendererPort: 5173 } });
    expect(opened).toEqual([]);
  });

  test('belongs to the open chat only in the open checkout, and passes on the WSL distro', async () => {
    const { store, calls } = setup();
    await store.launch('web');
    await store.launch('web', '/home/me/site');
    expect(calls).toEqual([
      'launch /repo for chat-1',
      'launch /home/me/site for undefined in Ubuntu',
    ]);
    expect(store.servesThread('chat-1')).toBe(true);
    expect(store.servesThread('chat-2')).toBe(false);
  });

  test('a restart keeps the chat and its one card; a stop ends it', async () => {
    const { store, calls } = setup();
    await store.launch('web');
    const anchor = store.runs()[0]?.anchorAt;
    await store.restart('/repo', 'web');
    expect(calls).toEqual(['launch /repo for chat-1', 'stop /repo', 'launch /repo for chat-1']);
    expect(store.runs()).toHaveLength(1);
    expect(store.runs()[0]).toMatchObject({ anchorAt: anchor, threadId: 'chat-1' });
    expect(store.runs()[0]?.endedAt).toBeUndefined();

    await store.stop('web');
    expect(store.runs()[0]?.endedAt).toBeNumber();
    // Started anew, it gets a card of its own where the chat is now.
    await Bun.sleep(2);
    await store.launch('web');
    expect(store.runs()).toHaveLength(2);
  });

  test('a restart that fails leaves the server stopped, not starting forever', async () => {
    const { store, failLaunches } = setup();
    await store.launch('web');
    failLaunches();
    await expect(store.restart('/repo', 'web')).rejects.toThrow('no terminal');
    expect(store.find('/repo', 'web')?.status).toBe('idle');
    expect(store.runs()[0]?.endedAt).toBeNumber();
  });

  test('a restart that fails while the list cannot be read either is stopped as well', async () => {
    const { store, failLaunches, failLists } = setup();
    await store.launch('web');
    failLaunches();
    failLists();
    await expect(store.restart('/repo', 'web')).rejects.toThrow('no terminal');
    expect(store.find('/repo', 'web')?.status).toBe('idle');
    expect(store.runs()[0]?.endedAt).toBeNumber();
  });

  test('a stopped server that will not start again still ended when it did', async () => {
    const { store, failLaunches } = setup();
    await store.launch('web');
    await store.stop('web');
    const ended = store.runs()[0]?.endedAt;
    failLaunches();
    await Bun.sleep(5);
    await expect(store.restart('/repo', 'web')).rejects.toThrow('no terminal');
    expect(store.runs()[0]?.endedAt).toBe(ended);
  });

  test('an older card starts the server for its own chat', async () => {
    const { store, calls, openChat } = setup();
    await store.launch('web');
    await store.stop('web');
    openChat('chat-2');
    await Bun.sleep(2);
    await store.launch('web');
    await store.stop('web');
    calls.length = 0;
    const [first] = store.runs();
    await store.restart('/repo', 'web', first);
    expect(calls).toEqual(['launch /repo for chat-1']);
    expect(store.runs().map((run) => [run.threadId, run.endedAt === undefined])).toEqual([
      ['chat-1', true],
      ['chat-2', false],
    ]);
  });

  test('a stop during a restart keeps the server stopped', async () => {
    const { store, calls, waits } = setup();
    await store.launch('web');
    const gate = Promise.withResolvers<void>();
    waits.stop = gate.promise;
    const restarted = store.restart('/repo', 'web');
    const stopped = store.stop('web');
    gate.resolve();
    await Promise.all([restarted, stopped]);
    expect(calls).toEqual(['launch /repo for chat-1', 'stop /repo', 'stop /repo']);
    expect(store.find('/repo', 'web')?.status).toBe('idle');
    expect(store.runs()[0]?.endedAt).toBeNumber();
  });

  test('a stop while the restart already starts the server ends that one too', async () => {
    const { store, calls, waits } = setup();
    await store.launch('web');
    const gate = Promise.withResolvers<void>();
    waits.launch = gate.promise;
    const restarted = store.restart('/repo', 'web');
    await settle();
    expect(calls.at(-1)).toBe('launch /repo for chat-1');
    await store.stop('web');
    gate.resolve();
    await restarted;
    expect(calls.at(-1)).toBe('stop /repo');
    expect(store.find('/repo', 'web')?.status).toBe('idle');
    expect(store.runs()[0]?.endedAt).toBeNumber();
  });

  test('a start after that stop is left running', async () => {
    const { store, calls, waits } = setup();
    await store.launch('web');
    const gate = Promise.withResolvers<void>();
    waits.launch = gate.promise;
    const restarted = store.restart('/repo', 'web');
    await settle();
    await store.stop('web');
    const again = store.launch('web');
    gate.resolve();
    await Promise.all([restarted, again]);
    expect(calls.at(-1)).toBe('launch /repo for chat-1');
    expect(store.find('/repo', 'web')?.status).toBe('running');
  });

  test('stop all during a restart stops it, and undo starts it for its chat', async () => {
    const { store, calls, waits } = setup();
    await store.launch('web');
    const gate = Promise.withResolvers<void>();
    waits.launch = gate.promise;
    const restarted = store.restart('/repo', 'web');
    await settle();
    const { startAgain } = await store.stopAll();
    gate.resolve();
    await restarted;
    expect(store.find('/repo', 'web')?.status).toBe('idle');
    calls.length = 0;
    await startAgain?.();
    expect(calls).toEqual(['launch /repo for chat-1']);
  });

  test('stop all also stops a first start that is still on its way', async () => {
    const { store, calls, waits } = setup();
    await store.refresh('/repo');
    const gate = Promise.withResolvers<void>();
    waits.launch = gate.promise;
    const started = store.launch('web');
    await settle();
    const { startAgain, failed } = await store.stopAll();
    expect(failed).toBe(false);
    gate.resolve();
    await started;
    expect(calls.at(-1)).toBe('stop /repo');
    expect(store.find('/repo', 'web')?.status).toBe('idle');
    calls.length = 0;
    await startAgain?.();
    expect(calls).toEqual(['launch /repo for chat-1']);
    expect(store.find('/repo', 'web')?.status).toBe('running');
  });

  test('a start that failed is not one to stop', async () => {
    const { store, failLaunches } = setup();
    await store.refresh('/repo');
    failLaunches();
    await store.launch('web').catch(() => undefined);
    expect((await store.stopAll()).startAgain).toBeNull();
  });

  test('a start that overtakes a restart cleans up after both when neither works', async () => {
    const { store, waits, failLaunches } = setup();
    await store.launch('web');
    await store.stop('web');
    const ended = store.runs()[0]?.endedAt;
    const gate = Promise.withResolvers<void>();
    waits.launch = gate.promise;
    failLaunches();
    await Bun.sleep(5);
    const both = Promise.allSettled([store.restart('/repo', 'web'), store.launch('web')]);
    gate.resolve();
    expect((await both).map((one) => one.status)).toContain('rejected');
    await store.refresh('/repo');
    expect(store.find('/repo', 'web')?.status).toBe('idle');
    expect(store.runs().map((run) => run.endedAt)).toEqual([ended]);
  });

  test('stop all still offers undo when one server would not stop', async () => {
    const { store, calls, failStops } = setup();
    await store.launch('web');
    await store.launch('web', '/other');
    failStops.add('/other');
    const { startAgain, failed } = await store.stopAll();
    expect(failed).toBe(true);
    calls.length = 0;
    await startAgain?.();
    expect(calls).toEqual(['launch /repo for chat-1']);
  });

  test('stop all can be undone, for the same chats', async () => {
    const { store, calls } = setup();
    await store.launch('web');
    await store.launch('web', '/other');
    const { startAgain, failed } = await store.stopAll();
    expect(failed).toBe(false);
    expect(store.entries().every(({ target }) => target.status === 'idle')).toBe(true);
    calls.length = 0;
    await startAgain?.();
    expect(calls.toSorted()).toEqual(['launch /other for undefined', 'launch /repo for chat-1']);
    expect(store.runs()).toHaveLength(1);
    expect(store.runs()[0]?.endedAt).toBeUndefined();
  });

  test('a card follows the last message sent before the server started', () => {
    const turns = [
      { turnId: 'a', startedAt: 100 },
      { turnId: 'b', startedAt: 200 },
      { turnId: 'sending' },
    ];
    expect(anchorTurnId(150, turns)).toBe('a');
    expect(anchorTurnId(900, turns)).toBe('b');
    expect(anchorTurnId(50, turns)).toBe('a');
    expect(anchorTurnId(50, [])).toBeUndefined();
  });
});

describe('title bar button', () => {
  test('starts on the first click and opens a menu once the server is up', async () => {
    const { store, show, calls, opened, terminals } = setup();
    const view = show(() => <DevServerButton />);
    expect(view.queryByRole('button')).toBeNull();
    await store.refresh();
    flush();
    fireEvent.click(view.getByLabelText('Start dev server'));
    await settle();
    expect(calls).toContain('launch /repo for chat-1');

    const press = (name: string): void => {
      fireEvent.click(view.getByLabelText('Dev server running'));
      flush();
      fireEvent.click(view.getByText(name));
      flush();
    };
    press('Open preview');
    expect(opened[0]?.options.preserveFocus).toBe(false);
    press('Show terminal');
    expect(terminals).toEqual(['pty-/repo']);
    press('All dev servers');
    expect(calls).toContain('drawer');
    press('Stop dev server');
    await settle();
    expect(view.getByLabelText('Start dev server')).toBeTruthy();
  });

  test('after a crash it says so and offers to start again', async () => {
    const { store, show, crash, calls } = setup();
    const view = show(() => <DevServerButton />);
    await store.launch('web');
    crash();
    fireEvent.click(view.getByLabelText('Dev server crashed'));
    flush();
    expect(view.queryByText('Stop dev server')).toBeNull();
    fireEvent.click(view.getByText('Start again'));
    await settle();
    expect(calls.filter((call) => call.startsWith('launch'))).toHaveLength(2);
    expect(view.getByLabelText('Dev server running')).toBeTruthy();
  });
});

describe('chat card', () => {
  const turns = [{ turnId: 'turn-1', startedAt: 1 }];
  const card = (threadId: string) => () => (
    <DevServerCards threadId={threadId} turnId="turn-1" turns={turns} />
  );

  test('shows in its own chat only, and folds to one line once stopped', async () => {
    const { store, show } = setup();
    await store.launch('web');
    const other = show(card('chat-2'));
    expect(other.container.querySelector('.ura-dev-card')).toBeNull();
    other.unmount();

    const view = show(card('chat-1'));
    expect(view.getByText('Vite in repo')).toBeTruthy();
    expect(view.queryByText('bun run dev')).toBeNull();
    fireEvent.click(view.getByText('Stop'));
    await settle();
    expect(view.getByText('Dev server ran for less than a minute')).toBeTruthy();
    fireEvent.click(view.getByText('Start again'));
    await settle();
    expect(view.container.querySelectorAll('.ura-dev-card')).toHaveLength(1);
    expect(view.getByText('Running')).toBeTruthy();
  });

  test('a crash shows the reason and hands it to the agent', async () => {
    const { store, show, crash, asked, terminals } = setup();
    await store.launch('web');
    const view = show(card('chat-1'));
    crash();
    expect(view.getByText('Port 5173 is already in use')).toBeTruthy();
    fireEvent.click(view.getByText('Ask agent to fix'));
    expect(asked).toEqual(['Port 5173 is already in use']);
    fireEvent.click(view.getByLabelText('Show terminal'));
    expect(terminals).toEqual(['pty-/repo']);
  });
});

describe('drawer', () => {
  const names = (container: HTMLElement): string[] =>
    [...container.querySelectorAll('.ura-dev-line, .ura-dev-heading')].map(
      (el) => el.textContent ?? '',
    );

  test('lists every project once, the running ones first', async () => {
    const { show, calls } = setup(['/repo', '/other']);
    const view = show(() => <DevServersDrawer />);
    expect(view.queryByText('No dev servers found')).toBeNull();
    await settle();
    expect(names(view.container)).toEqual(['Ready to start', 'repo', 'other']);

    const start = view.getAllByLabelText('Start dev server')[1];
    if (!start) throw new Error('no start button');
    fireEvent.click(start);
    await settle();
    expect(calls).toContain('launch /other for undefined');
    expect(names(view.container)).toEqual(['other, running', 'Ready to start', 'repo']);
    expect(view.getByLabelText('Restart dev server')).toBeTruthy();
    fireEvent.click(view.getByLabelText('Stop dev server'));
    await settle();
    expect(names(view.container)).toEqual(['Ready to start', 'repo', 'other']);
  });

  test('says that there are none only once it has looked', async () => {
    const { host, show } = setup();
    const [folders, setFolders] = createSyncedSignal<readonly string[] | undefined>(undefined);
    Object.assign(host, { folders });
    const view = show(() => <DevServersDrawer />);
    await settle();
    expect(view.queryByText('No dev servers found')).toBeNull();
    setFolders([]);
    await settle();
    expect(view.getByText('No dev servers found')).toBeTruthy();
  });

  test('a list of projects that could not be read is read again when the drawer opens', async () => {
    const { host, calls, show } = setup();
    const [drawerOpen, setDrawerOpen] = createSyncedSignal(true);
    Object.assign(host, { folders: () => null, drawerOpen });
    const view = show(() => <DevServersDrawer />);
    await settle();
    expect(view.getByText('Could not look for dev servers')).toBeTruthy();
    expect(calls).toEqual(['read folders']);
    setDrawerOpen(false);
    await settle();
    expect(calls).toEqual(['read folders']);
    setDrawerOpen(true);
    await settle();
    expect(calls).toEqual(['read folders', 'read folders']);
  });

  test('a crash does not move a server up the list', async () => {
    const { store, show, crash } = setup([]);
    await store.launch('web');
    await Bun.sleep(2);
    await store.launch('web', '/other');
    const view = show(() => <DevServersDrawer />);
    crash('/other');
    await settle();
    expect(names(view.container).slice(0, 2)).toEqual(['repo, running', 'other, crashed']);
  });

  test('a failed look is not taken for having none', async () => {
    const { show, failLists } = setup();
    failLists();
    const view = show(() => <DevServersDrawer />);
    await settle();
    expect(view.queryByText('No dev servers found')).toBeNull();
    expect(view.getByText('Could not look for dev servers')).toBeTruthy();
  });

  test('a list that is missing a project says so, until it opens again and can read it', async () => {
    const { host, show, failLists } = setup(['/repo', '/other']);
    const [drawerOpen, setDrawerOpen] = createSyncedSignal(true);
    Object.assign(host, { drawerOpen });
    failLists('/other');
    const view = show(() => <DevServersDrawer />);
    await settle();
    expect(names(view.container)).toEqual(['Ready to start', 'repo']);
    expect(view.getByRole('status').textContent).toContain('Some projects could not be checked');
    failLists(null);
    setDrawerOpen(false);
    await settle();
    expect(names(view.container)).toEqual(['Ready to start', 'repo']);
    setDrawerOpen(true);
    await settle();
    expect(view.queryByRole('status')).toBeNull();
    expect(names(view.container)).toEqual(['Ready to start', 'repo', 'other']);
  });

  test('a row opens onto its session and command; a crash opens it by itself', async () => {
    const { store, show, crash, calls, asked } = setup();
    await store.launch('web');
    const view = show(() => <DevServersDrawer />);
    flush();
    const row = (): HTMLElement => view.getByRole('button', { name: /Vite/ });
    store.handleEvent({
      v: 1,
      kind: 'dev_server_detected',
      worktreePath: '/repo',
      targets: [{ ...WEB, status: 'running', threadId: 'chat-1', startedAt: Date.now() }],
    });
    flush();
    expect(row().getAttribute('aria-expanded')).toBe('false');
    crash();
    expect(row().getAttribute('aria-expanded')).toBe('true');
    expect(view.getByText('Port 5173 is already in use')).toBeTruthy();
    expect(view.getByText('bun run dev')).toBeTruthy();
    fireEvent.click(view.getByText('Checkout page'));
    expect(calls).toContain('open chat-1');
    fireEvent.click(view.getByText('Ask agent to fix'));
    expect(asked).toHaveLength(1);
    fireEvent.click(row());
    flush();
    expect(row().getAttribute('aria-expanded')).toBe('false');
  });
});

test('a session that started a running server is marked, unless it has a state of its own', async () => {
  const { store, show } = setup();
  await store.launch('web');
  const view = show(() => (
    <>
      <SessionStatusMark item={{ threadId: 'chat-1', activeTurnId: null }} status="idle" />
      <SessionStatusMark item={{ threadId: 'chat-2', activeTurnId: null }} status="idle" />
      <SessionStatusMark item={{ threadId: 'chat-1', activeTurnId: null }} status="completed" />
      <SessionStatusMark item={{ threadId: 'chat-1', activeTurnId: 'turn' }} status="running" />
    </>
  ));
  expect(view.getAllByLabelText('Dev server running')).toHaveLength(1);
  await store.stop('web');
  flush();
  expect(view.queryByLabelText('Dev server running')).toBeNull();
});
