import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import {
  BUILTIN_HARNESS_MANIFESTS,
  type CustomAcpHarness,
  type HarnessRosterEntry,
} from '@usagii/shared';
import { createSignal } from 'solid-js';
import { createI18n } from '../src/i18n/catalog';
import { type AppRpc, AppRpcContext } from '../src/lib/app-rpc';
import type { ChatSession } from '../src/lib/chat-session';
import type { ProviderSession } from '../src/lib/provider-session';
import { HarnessesPage } from '../src/pages/settings/HarnessesPage';
import { removeWithUndo } from '../src/pages/settings/harnesses/undoable-removal';
import { GlobalToastStack, PrimitiveI18nProvider } from '../src/primitives/shared';
import { fakeInstalls } from './helpers/harness-installs';
import { flushMacrotasks } from './helpers/timing';

const settle = (): Promise<void> => flushMacrotasks(2);

function rosterEntry(
  id: string,
  name: string,
  state: 'available' | 'not_installed' | 'broken',
  certification: object = {},
): HarnessRosterEntry {
  return {
    manifest: {
      harnessId: id,
      displayName: name,
      executableCandidates: {
        win32: id === 'fx' ? [] : [`${id}.exe`],
        wsl: id === 'aider' ? [] : [id],
      },
      acpArgs: ['--acp'],
      certification: {
        state,
        blocker:
          state === 'available'
            ? null
            : state === 'broken'
              ? 'uncertified_build'
              : 'binary_not_found',
        verifiedVersion: state === 'available' ? '1.2.0' : null,
        ...certification,
      },
      vendorDocsUrl: `https://example.com/${id}`,
      capabilities: { modelSelection: true, enforceableReadOnly: true },
      models: [],
      ...(id === 'aider' ? { requiresVendorLogin: true, customEndpoint: {} } : {}),
    },
    binaryPath: state !== 'not_installed' ? `C:\\bin\\${id}.exe` : null,
  } as unknown as HarnessRosterEntry;
}

function mount(
  initialHidden: readonly string[] = [],
  answers = true,
  fxInWsl = false,
  more: readonly HarnessRosterEntry[] = [],
) {
  let changes = 0;
  const engine = fakeInstalls(
    ['claude-code', 'codex', 'goose'],
    () => {
      changes += 1;
    },
    answers,
  );
  const entries = [
    rosterEntry('claude-code', 'Claude Code', 'available'),
    rosterEntry('codex', 'Codex', 'not_installed'),
    rosterEntry('hermes', 'Hermes', 'not_installed'),
    // Found on this computer, but it doesn't answer.
    rosterEntry('goose', 'Goose', 'broken'),
    rosterEntry('aider', 'Aider', 'not_installed'),
    rosterEntry('fx', 'fx', 'not_installed'),
    rosterEntry('custom:mine', 'My agent', 'available'),
    ...more,
  ];
  const [picker, setPicker] = createSignal<{ order: string[]; hidden: string[] }>({
    order: [],
    hidden: [...initialHidden],
  });
  const pickerSaves: unknown[] = [];
  const commands: string[] = [];
  const places: (string | undefined)[] = [];
  const added: CustomAcpHarness[] = [];
  const removed: string[] = [];
  const session = {
    harnesses: () => entries,
    providers: () => [],
    planAccess: () => [],
    busy: () => false,
    probeHarnesses: async () => {},
  } as unknown as ProviderSession;
  const chat = {
    harnesses: () => [
      { harnessId: 'claude-code', displayName: 'Claude Code', availability: 'available' },
      {
        harnessId: 'fx',
        displayName: 'fx',
        availability: 'unavailable',
        wsl: fxInWsl
          ? [{ distro: 'Ubuntu', availability: 'available', verifiedVersion: '0.0.21' }]
          : [],
      },
    ],
    harnessPicker: picker,
    setHarnessPicker: (next: { order: string[]; hidden: string[] }) => {
      pickerSaves.push(next);
      setPicker(next);
    },
    refreshHarnesses: async () => {},
  } as unknown as ChatSession;
  const opened: string[] = [];
  const rpc = {
    call: async (method: string, params: { url?: string }) => {
      if (method === 'updates.open') opened.push(params.url ?? '');
      return { version: '1.0.0', os: 'Windows 11', osBuild: '26300', channel: 'stable' };
    },
  } as unknown as AppRpc;
  const i18n = createI18n('en');
  const view = render(() => (
    <AppRpcContext value={rpc}>
      <PrimitiveI18nProvider i18n={i18n}>
        <HarnessesPage
          session={session}
          chat={chat}
          installs={engine.installs}
          onRunCommand={(command, distro) => {
            commands.push(command);
            places.push(distro);
          }}
          onAddCustomHarness={async (harness) => {
            added.push(harness);
          }}
          onRemoveCustomHarness={async (id) => {
            removed.push(id);
          }}
        />
        <GlobalToastStack />
      </PrimitiveI18nProvider>
    </AppRpcContext>
  ));
  return {
    view,
    opened,
    pickerSaves,
    commands,
    places,
    added,
    removed,
    engine,
    changes: () => changes,
  };
}

describe('HarnessesPage', () => {
  test('shows active and inactive harnesses and hides one from the picker', async () => {
    const page = mount();
    await settle();
    expect(page.view.container.textContent).toContain('Active');
    expect(page.view.container.textContent).toContain('Claude Code');
    fireEvent.click(
      page.view.getByRole('switch', { name: 'Show Claude Code in the model picker' }),
    );
    await settle();
    expect(page.pickerSaves).toEqual([{ order: [], hidden: ['claude-code'] }]);
  });

  test('installs in the engine with progress, cancel and errors, never in the terminal', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Browse harnesses to install' }));
    await settle();
    expect(page.view.container.textContent).toContain('Codex');
    expect(page.view.container.textContent).toContain('example.com');
    const install = page.view.getByRole('button', { name: 'Install Codex' });
    const card = install.closest('li');
    // Only the Install button starts an engine install; clicking the card opens details.
    expect(page.engine.calls).toEqual([]);
    fireEvent.click(install);
    await settle();
    expect(page.engine.calls).toEqual(['install:codex']);
    expect(page.view.getByRole('button', { name: 'Search harnesses' })).toBeTruthy();
    expect(page.view.container.textContent).toContain('About 520 MB');

    page.engine.emit('codex', {
      job: { phase: 'downloading', received: 30_000_000, total: 120_000_000 },
    });
    await settle();
    expect(page.view.container.textContent).toContain('Downloading, 30 MB of 120 MB');
    const bar = page.view.getByRole('progressbar', { name: 'Installing Codex' });
    expect(bar.getAttribute('aria-valuenow')).toBe('25');
    fireEvent.click(page.view.getByRole('button', { name: 'Cancel installing Codex' }));
    expect(page.engine.calls).toEqual(['install:codex', 'cancelInstall:codex']);

    page.engine.emit('codex', { job: { phase: 'checking', received: 0, total: null } });
    await settle();
    expect(bar.hasAttribute('aria-valuenow')).toBe(false);

    page.engine.emit('codex', { error: 'not_working' });
    await settle();
    expect(page.view.container.textContent).toContain("It didn't start after installing");
    expect(page.view.getByRole('button', { name: 'Install Codex' }).textContent).toBe('Try again');
    expect(card?.querySelector('[data-error="true"]')).toBeTruthy();
    // Still the same card, so focus and motion survive the install.
    expect(page.view.getByRole('button', { name: 'Install Codex' }).closest('li')).toBe(card);
    expect(page.changes()).toBe(0);

    page.engine.emit('codex', { installed: { version: '2.0.0', bytes: 524_000_000 } });
    await settle();
    expect(page.changes()).toBe(1);
    expect(page.view.queryByRole('button', { name: 'Install Codex' })).toBeNull();
    expect(page.commands).toEqual([]);
  });

  test('installs inside WSL by running the vendor command in a terminal there', async () => {
    const page = mount([], true, true);
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Browse harnesses to install' }));
    await settle();
    expect(page.view.container.textContent).toContain('About 520 MB');
    // Installed there, but its testers still find the guide.
    expect(page.view.getByRole('button', { name: 'Set up fx' })).toBeTruthy();
    fireEvent.click(page.view.getByRole('button', { name: 'Ubuntu' }));
    await settle();
    const text = page.view.container.textContent;
    expect(text).toContain('Inside Ubuntu');
    expect(text).not.toContain('About 520 MB');
    expect(text).toContain('Installed, version 0.0.21');
    expect(text).not.toContain('My agent');
    expect(page.view.queryByRole('button', { name: 'Install fx' })).toBeNull();
    // Usagii can't use Aider there, so it doesn't offer it.
    expect(page.view.queryByRole('button', { name: 'Install Aider' })).toBeNull();
    fireEvent.click(page.view.getByRole('button', { name: 'Install Hermes' }));
    fireEvent.click(page.view.getByRole('button', { name: 'Install Codex' }));
    fireEvent.click(page.view.getByRole('button', { name: 'Set up fx' }));
    await settle();
    expect(page.view.container.textContent).toContain('You have a project in Ubuntu.');
    fireEvent.click(page.view.getByRole('button', { name: 'Sign in to fx' }));
    expect(page.commands).toEqual([
      `"\${SHELL:-/bin/sh}" -lic 'curl -fsSL https://hermesagent.com/install.sh | bash'`,
      `"\${SHELL:-/bin/sh}" -lic 'npm install -g @agentclientprotocol/codex-acp @openai/codex'`,
      `"\${SHELL:-/bin/sh}" -lic 'fx login'`,
    ]);
    expect(page.places).toEqual(['Ubuntu', 'Ubuntu', 'Ubuntu']);
    expect(page.engine.calls).toEqual([]);
  });

  test('guides a tester without WSL, and fills in the report', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Browse harnesses to install' }));
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Set up fx' }));
    await settle();
    const text = page.view.container.textContent;
    expect(text).toContain('Run wsl --install -d Ubuntu in a Windows terminal');
    expect(text).toContain('\\\\wsl.localhost\\Ubuntu\\home\\you\\app');
    for (const name of ['Install fx', 'Sign in to fx']) {
      expect(page.view.getByRole('button', { name }).hasAttribute('disabled')).toBe(true);
    }
    fireEvent.click(page.view.getByRole('button', { name: 'Report on GitHub' }));
    await settle();
    expect(page.opened).toHaveLength(1);
    const url = new URL(page.opened[0] ?? '');
    expect(url.origin + url.pathname).toBe('https://github.com/Small-Usagi/usagii/issues/new');
    expect(url.searchParams.get('title')).toBe('fx in WSL: ');
    const body = url.searchParams.get('body') ?? '';
    expect(body).toContain('**What worked?**');
    expect(body).toContain('Usagii 1.0.0 (stable)');
    expect(body).toContain('WSL distro: none found\nfx: not found');
    expect(page.commands).toEqual([]);
  });

  describe('Kiro, which has its own installer', () => {
    const open = async (certification: object) => {
      const entry = rosterEntry('kiro-cli', 'Kiro CLI', 'not_installed', certification);
      const page = mount([], true, false, [
        { ...entry, manifest: { ...entry.manifest, minimumVersion: '3.1.0' } },
      ]);
      await settle();
      return page;
    };
    const setUp = async (page: Awaited<ReturnType<typeof open>>) => {
      fireEvent.click(page.view.getByRole('button', { name: 'Browse harnesses to install' }));
      await settle();
      fireEvent.click(page.view.getByRole('button', { name: 'Set up Kiro CLI' }));
      await settle();
    };

    test('installs and signs in with one button', async () => {
      const page = await open({});
      await setUp(page);
      const text = page.view.container.textContent;
      expect(text).toContain('Downloads about 450 MB');
      expect(text).toContain('set the chat to Full access');
      expect(text).not.toContain('GitHub');
      expect(page.view.queryByRole('button', { name: 'Sign in to Kiro CLI' })).toBeNull();
      fireEvent.click(page.view.getByRole('button', { name: 'Install Kiro CLI' }));
      expect(page.commands).toHaveLength(1);
      expect(page.commands[0]).toContain("irm 'https://cli.kiro.dev/install.ps1' | iex;");
      expect(page.commands[0]).toEndWith('; kiro-cli login"');
      expect(page.places).toEqual([undefined]);
      expect(page.engine.calls).toEqual([]);
    });

    test('offers an update when the installed version is too old', async () => {
      const page = await open({ blocker: 'version_unsupported', verifiedVersion: '2.9.0' });
      await setUp(page);
      expect(page.view.container.textContent).toContain(
        'You have version 2.9.0. Usagii needs 3.1.0 or newer.',
      );
      fireEvent.click(page.view.getByRole('button', { name: 'Update Kiro CLI' }));
      expect(page.commands[0]).toContain('install.ps1');
    });

    test('is listed as installed and signed out until the user signs in', async () => {
      const page = await open({ blocker: 'auth_required', verifiedVersion: '3.14.0' });
      expect(page.view.container.textContent).toContain('Signed out');
      fireEvent.click(page.view.getByRole('button', { name: 'Sign in to Kiro CLI' }));
      expect(page.commands[0]).not.toContain('install.ps1');
      expect(page.commands[0]).toEndWith('; kiro-cli login"');
    });
  });

  test("Step Code: Set up runs StepFun's installer, and never claims a sign-in it can't see", async () => {
    const open = async (certification: object) => {
      const page = mount([], true, false, [
        rosterEntry('step-code', 'Step Code', 'not_installed', certification),
      ]);
      await settle();
      fireEvent.click(page.view.getByRole('button', { name: 'Browse harnesses to install' }));
      await settle();
      return page;
    };
    const page = await open({});
    fireEvent.click(page.view.getByRole('button', { name: 'Set up Step Code' }));
    await settle();
    const text = page.view.container.textContent;
    expect(text).toContain('Its Windows version is a beta.');
    expect(text).not.toContain('MB');
    fireEvent.click(page.view.getByRole('button', { name: 'Install Step Code' }));
    expect(page.commands[0]).toContain(
      "irm 'https://static-openapi.stepfun.com/stepcode/install.ps1' | iex;",
    );
    expect(page.commands[0]).toEndWith('; step login"');
  });

  test('Typo: its page says what Freepi may do with a chat, before it is installed', async () => {
    const page = mount([], true, false, [rosterEntry('typo', 'Typo', 'not_installed', {})]);
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Browse harnesses to install' }));
    await settle();
    fireEvent.click(page.view.getByText('Typo'));
    await settle();
    expect(page.view.container.textContent).toContain('It may also train on them and sell them');
  });

  test("Hermes: Set up runs Hermes's installer, which opens its own setup", async () => {
    const page = mount([], true, false, [
      rosterEntry('hermes', 'Nous Hermes Agent', 'not_installed', {}),
    ]);
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Browse harnesses to install' }));
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Set up Nous Hermes Agent' }));
    await settle();
    expect(page.view.container.textContent).toContain('then opens its setup.');
    expect(page.view.container.textContent).not.toContain('beta');
    fireEvent.click(page.view.getByRole('button', { name: 'Install Nous Hermes Agent' }));
    expect(page.commands).toEqual([
      `powershell -NoProfile -Command "iex (irm 'https://hermesagent.com/install.ps1')"`,
    ]);
  });

  test('Aider: Set up uses uv when there is one, and asks for a key instead of a sign-in', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Browse harnesses to install' }));
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Set up Aider' }));
    await settle();
    expect(page.view.container.textContent).toContain('Aider has no account of its own.');
    expect(page.view.queryByRole('button', { name: 'Sign in to Aider' })).toBeNull();
    fireEvent.click(page.view.getByRole('button', { name: 'Install Aider' }));
    expect(page.commands[0]).toStartWith(
      'powershell -NoProfile -ExecutionPolicy ByPass -Command "',
    );
    expect(page.commands[0]).toEndWith(
      `if (Get-Command uv -ErrorAction SilentlyContinue) { uv tool install --force --python python3.12 --with pip aider-chat@latest } else { irm 'https://aider.chat/install.ps1' | iex }"`,
    );
  });

  test('keeps Sign in for a harness that also takes keys, and leaves it out for one that needs a key', async () => {
    const signedOut = (id: string, name: string) => {
      const entry = rosterEntry(id, name, 'broken', { blocker: 'auth_required' });
      const real = BUILTIN_HARNESS_MANIFESTS.find((m) => m.harnessId === id);
      const { requiresVendorLogin, customEndpoint } = real ?? {};
      return {
        ...entry,
        manifest: {
          ...entry.manifest,
          customEndpoint,
          ...(requiresVendorLogin ? { requiresVendorLogin } : {}),
        },
      };
    };
    const page = mount([], true, false, [
      signedOut('qwen-code', 'Qwen Code'),
      signedOut('poolside', 'Poolside'),
    ]);
    await settle();
    expect(page.view.queryByRole('button', { name: 'Sign in to Qwen Code' })).not.toBeNull();
    expect(page.view.queryByRole('button', { name: 'Sign in to Poolside' })).toBeNull();
  });

  test('has no place to pick while no project is inside WSL', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Browse harnesses to install' }));
    await settle();
    expect(page.view.queryByRole('button', { name: 'Windows' })).toBeNull();
  });

  test('says so when the engine cannot list installs, instead of counting zero', async () => {
    const page = mount([], false);
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Browse harnesses to install' }));
    await settle();
    expect(page.view.container.textContent).toContain("Can't install right now.");
    expect(page.view.container.textContent).not.toContain('0 more harnesses');
  });

  test('offers only what works in Usagii, and replaces a broken copy', async () => {
    const page = mount([], true, false, [
      rosterEntry('cursor-agent', 'Cursor', 'not_installed'),
      rosterEntry('unknown', 'Unknown', 'not_installed'),
    ]);
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Browse harnesses to install' }));
    await settle();
    expect(page.view.queryByRole('button', { name: 'Install Cursor' })).toBeNull();
    expect(page.view.container.textContent).toContain("Usagii can't install this one");
    expect(page.view.queryByRole('button', { name: 'Install Unknown' })).toBeNull();
    expect(page.view.container.textContent).toContain("Usagii can't use this one yet.");
    fireEvent.click(page.view.getByRole('button', { name: 'Install Goose' }));
    expect(page.engine.calls).toEqual(['install:goose']);
    expect(page.commands).toEqual([]);
  });

  test('a harness without a Windows version says so, and is listed once a distro has it', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Browse harnesses to install' }));
    await settle();
    expect(page.view.container.textContent).toContain('Runs only inside WSL. Needs testers.');
    page.view.unmount();

    const there = mount([], true, true);
    await settle();
    fireEvent.click(there.view.getByRole('button', { name: 'fx' }));
    await settle();
    expect(there.view.container.textContent).toContain('0.0.21');
  });

  test("updates, signs out of and removes Usagii's own copy", async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Claude Code' }));
    await settle();
    expect(page.view.container.textContent).toContain('the copy already on this computer');
    page.engine.emit('claude-code', {
      installed: { version: '1.2.0', bytes: 386_000_000 },
      update: '1.3.0',
    });
    await settle();
    expect(page.view.container.textContent).toContain('Usagii, 386 MB');
    expect(page.view.container.textContent).toContain('Version 1.3.0 is available.');
    fireEvent.click(page.view.getByRole('button', { name: 'Sign out of Claude Code' }));
    expect(page.commands).toEqual(['claude-agent-acp.cmd --cli auth logout']);
    fireEvent.click(page.view.getByRole('button', { name: 'Update Claude Code' }));
    const hold = page.view.getByRole('button', { name: 'Hold to remove Claude Code' });
    fireEvent.pointerDown(hold, { button: 0 });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    fireEvent.click(page.view.getByRole('button', { name: 'Dismiss notification' }));
    await settle();
    expect(page.engine.calls).toEqual(['install:claude-code', 'uninstall:claude-code']);
    expect(page.removed).toEqual([]);
  });

  test('signs out in the terminal, and removes only a harness the user added', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Claude Code' }));
    fireEvent.click(page.view.getByRole('button', { name: 'My agent' }));
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Sign out of Claude Code' }));
    expect(page.commands).toEqual(['claude auth logout']);
    expect(page.view.queryByRole('button', { name: 'Hold to remove Claude Code' })).toBeNull();
    const hold = page.view.getByRole('button', { name: 'Hold to remove My agent' });
    fireEvent.pointerDown(hold, { button: 0 });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    fireEvent.click(page.view.getByRole('button', { name: 'Dismiss notification' }));
    await settle();
    expect(page.removed).toEqual(['custom:mine']);
  });

  test("takes the user's own copy off the list, and Browse puts it back", async () => {
    window.localStorage.removeItem('usagii.harnesses.offList.v1');
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Remove Claude Code' }));
    await settle();
    expect(page.view.container.textContent).toContain('The program stays on your computer');
    fireEvent.click(page.view.getByRole('button', { name: 'Cancel' }));
    await settle();
    expect(page.pickerSaves).toEqual([]);

    fireEvent.click(page.view.getByRole('button', { name: 'Remove Claude Code' }));
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Take off list' }));
    await settle();
    expect(page.pickerSaves).toEqual([{ order: [], hidden: ['claude-code'] }]);
    expect(page.view.queryByRole('button', { name: 'Remove Claude Code' })).toBeNull();
    expect(page.engine.calls).toEqual([]);
    expect(page.commands).toEqual([]);
    page.view.unmount();

    // Still off the list the next time the page opens.
    const again = mount(['claude-code']);
    await settle();
    expect(again.view.queryByRole('button', { name: 'Remove Claude Code' })).toBeNull();
    fireEvent.click(again.view.getByRole('button', { name: 'Browse harnesses to install' }));
    await settle();
    expect(again.view.container.textContent).toContain('On this computer, but not in your list.');
    fireEvent.click(again.view.getByRole('button', { name: 'Add Claude Code back to the list' }));
    await settle();
    expect(again.pickerSaves).toEqual([{ order: [], hidden: [] }]);
    expect(
      again.view.queryByRole('button', { name: 'Add Claude Code back to the list' }),
    ).toBeNull();
    expect(again.engine.calls).toEqual([]);
    expect(window.localStorage.getItem('usagii.harnesses.offList.v1')).toBe('[]');
  });

  test('switching off a shown harness keeps its row, also when it is still saved as off the list', async () => {
    // What is left when only the first of the two saves of taking it off worked.
    window.localStorage.setItem('usagii.harnesses.offList.v1', '["claude-code"]');
    const page = mount();
    await settle();
    const toggle = () =>
      page.view.queryByRole('switch', { name: 'Show Claude Code in the model picker' });
    fireEvent.click(toggle() as HTMLElement);
    await settle();
    expect(page.pickerSaves).toEqual([{ order: [], hidden: ['claude-code'] }]);
    expect(toggle()).not.toBeNull();
    expect(window.localStorage.getItem('usagii.harnesses.offList.v1')).toBe('[]');
  });

  test('the bin removes a custom harness after a hold, and Undo brings it back', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Remove My agent' }));
    await settle();
    const removeMine = page.view.getByRole('button', { name: 'Hold to remove My agent' });
    // A click alone deletes nothing.
    fireEvent.pointerDown(removeMine, { button: 0 });
    fireEvent.pointerUp(removeMine, { button: 0 });
    fireEvent.click(removeMine);
    await Bun.sleep(1300);
    expect(page.removed).toEqual([]);
    expect(removeMine.isConnected).toBe(true);
    expect(page.view.container.textContent).not.toContain('My agent removed');
    fireEvent.pointerDown(removeMine, { button: 0 });
    await Bun.sleep(1500);
    // Off the page at once, but only gone for good with the toast.
    const mine = () => page.view.queryByRole('button', { name: 'Remove My agent' });
    expect(mine()).toBeNull();
    expect(page.view.container.textContent).toContain('My agent removed');
    fireEvent.click(page.view.getByRole('button', { name: 'Undo' }));
    await settle();
    expect(page.removed).toEqual([]);
    fireEvent.click(mine() as HTMLElement);
    await settle();
    fireEvent.pointerDown(page.view.getByRole('button', { name: 'Hold to remove My agent' }), {
      button: 0,
    });
    await Bun.sleep(1500);
    expect(page.removed).toEqual([]);
    fireEvent.click(page.view.getByRole('button', { name: 'Dismiss notification' }));
    await settle();
    expect(page.removed).toEqual(['custom:mine']);
  });

  test("the bin deletes Usagii's own copy after a hold", async () => {
    const page = mount();
    await settle();
    page.engine.emit('codex', { installed: { version: '2.0.0', bytes: 524_000_000 } });
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Remove Codex' }));
    await settle();
    expect(page.view.container.textContent).toContain('Deletes the copy Usagii installed');
    expect(page.engine.calls).toEqual([]);
    fireEvent.pointerDown(page.view.getByRole('button', { name: 'Hold to remove Codex' }), {
      button: 0,
    });
    await Bun.sleep(1500);
    expect(page.engine.calls).toEqual([]);
    fireEvent.click(page.view.getByRole('button', { name: 'Dismiss notification' }));
    await settle();
    expect(page.engine.calls).toEqual(['uninstall:codex']);
    expect(page.pickerSaves).toEqual([]);
  });

  test('a removal that fails brings the harness back and says so', async () => {
    const page = mount();
    removeWithUndo({
      id: 'custom:mine',
      removed: 'gone',
      undo: 'Undo',
      failed: 'not gone',
      remove: () => Promise.reject(new Error('refused')),
    });
    await settle();
    expect(page.view.queryByRole('button', { name: 'Remove My agent' })).toBeNull();
    fireEvent.click(page.view.getByRole('button', { name: 'Dismiss notification' }));
    await settle();
    expect(page.view.getByRole('button', { name: 'Remove My agent' })).toBeTruthy();
    expect(page.view.container.textContent).toContain('not gone');
    fireEvent.click(page.view.getByRole('button', { name: 'Dismiss notification' }));
    await settle();
  });

  test('adds a custom harness from its sub-page', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Set up a custom harness' }));
    await settle();
    const name = page.view.getByLabelText('Name') as HTMLInputElement;
    const command = page.view.getByLabelText('Command') as HTMLInputElement;
    const args = page.view.getByLabelText('Arguments') as HTMLInputElement;
    fireEvent.input(name, { target: { value: 'My Agent' } });
    fireEvent.input(command, { target: { value: 'my-agent.exe' } });
    fireEvent.input(args, { target: { value: '--acp --fast' } });
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Add harness' }));
    await settle();
    expect(page.added).toHaveLength(1);
    expect(page.added[0]).toMatchObject({
      harnessId: 'custom:my-agent',
      displayName: 'My Agent',
      command: 'my-agent.exe',
      args: ['--acp', '--fast'],
    });
  });
});
