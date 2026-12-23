import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import type { CustomAcpHarness, HarnessRosterEntry } from '@usagii/shared';
import { createSignal } from 'solid-js';
import { PrimitiveI18nProvider } from '../src/components/primitives/shared';
import { createI18n } from '../src/i18n/catalog';
import type { ChatSession } from '../src/lib/chat-session';
import type { ProviderSession } from '../src/lib/provider-session';
import { HarnessesPage } from '../src/pages/settings/HarnessesPage';
import { flushMacrotasks } from './helpers/timing';

const settle = (): Promise<void> => flushMacrotasks(2);

function rosterEntry(
  id: string,
  name: string,
  state: 'available' | 'not_installed',
): HarnessRosterEntry {
  return {
    manifest: {
      harnessId: id,
      displayName: name,
      executableCandidates: { win32: [`${id}.exe`] },
      acpArgs: ['--acp'],
      certification: {
        state,
        blocker: state === 'not_installed' ? 'binary_not_found' : null,
        verifiedVersion: state === 'available' ? '1.2.0' : null,
      },
      vendorDocsUrl: `https://example.com/${id}`,
      capabilities: { modelSelection: true, enforceableReadOnly: true },
      models: [],
    },
    binaryPath: state === 'available' ? `C:\\bin\\${id}.exe` : null,
  } as unknown as HarnessRosterEntry;
}

function mount(initialHidden: readonly string[] = []) {
  const entries = [
    rosterEntry('claude-code', 'Claude Code', 'available'),
    rosterEntry('codex', 'Codex', 'not_installed'),
  ];
  const [picker, setPicker] = createSignal<{ order: string[]; hidden: string[] }>({
    order: [],
    hidden: [...initialHidden],
  });
  const pickerSaves: unknown[] = [];
  const commands: string[] = [];
  const added: CustomAcpHarness[] = [];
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
    ],
    harnessPicker: picker,
    setHarnessPicker: (next: { order: string[]; hidden: string[] }) => {
      pickerSaves.push(next);
      setPicker(next);
    },
    refreshHarnesses: async () => {},
  } as unknown as ChatSession;
  const i18n = createI18n('en');
  const view = render(() => (
    <PrimitiveI18nProvider i18n={i18n}>
      <HarnessesPage
        session={session}
        chat={chat}
        onRunCommand={(command) => commands.push(command)}
        onAddCustomHarness={async (harness) => {
          added.push(harness);
        }}
      />
    </PrimitiveI18nProvider>
  ));
  return { view, pickerSaves, commands, added };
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

  test('browses uninstalled harnesses, runs install, and adds a custom harness', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Browse harnesses to install' }));
    await settle();
    expect(page.view.container.textContent).toContain('Codex');
    const install = page.view.getByRole('button', { name: 'Install Codex' });
    fireEvent.click(install);
    await settle();
    expect(page.commands[0]).toContain('npm install -g @agentclientprotocol/codex-acp');
    expect(page.view.container.textContent).toContain('Search harnesses');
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
