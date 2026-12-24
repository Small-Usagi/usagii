import './setup-dom';
import { describe, expect, test } from 'bun:test';
import { fireEvent, render, within } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import { PrimitiveI18nProvider } from '../src/components/primitives/shared';
import {
  CommandPalette,
  type CommandPalettePayload,
} from '../src/features/command-palette/CommandPalette';
import { ComposerTriggerPopover } from '../src/features/composer/ComposerTriggerPopover';
import { createI18n } from '../src/i18n/catalog';
import {
  type CommandController,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandRoot,
  fuzzyScore,
} from '../src/primitives/command';
import { ModalHost } from '../src/primitives/modal/ModalHost';
import { isModalOverlayActive } from '../src/primitives/modal/modal-overlay-bridge';
import type { MentionCandidate } from '../src/registries/mentionRegistry';
import { createModalRegistry } from '../src/registries/modalRegistry';

describe('Command primitives (<CommandRoot />, <CommandList />, fuzzyScore)', () => {
  test('fuzzyScore ranks exact > prefix > substring > subsequence and rejects non-matches', () => {
    const exact = fuzzyScore('Toggle Theme', 'toggle theme');
    const prefix = fuzzyScore('Toggle Theme', 'toggle');
    const substr = fuzzyScore('Toggle Theme', 'theme');
    const subseq = fuzzyScore('Toggle Theme', 'tthm');
    const none = fuzzyScore('Toggle Theme', 'xyz');

    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(substr);
    expect(substr).toBeGreaterThan(subseq);
    expect(subseq).toBeGreaterThan(0);
    expect(none).toBe(0);
    expect(fuzzyScore('Open Settings', 'prefs', ['preferences'])).toBeGreaterThan(0);
  });

  test('filters grouped items, hides empty groups, shows empty state, and selects with ArrowUp/ArrowDown/Enter', () => {
    const picked: string[] = [];
    const view = render(() => (
      <CommandRoot label="Test commands">
        <CommandInput placeholder="Filter..." />
        <CommandList>
          <CommandEmpty>Nothing found</CommandEmpty>
          <CommandGroup heading="Panes">
            <CommandItem
              id="split-browser"
              value="Split Right: Browser"
              shortcut="Ctrl+B"
              onSelect={() => picked.push('split-browser')}
            >
              <span>Split Right: Browser</span>
            </CommandItem>
            <CommandItem
              id="toggle-term"
              value="Toggle Terminal"
              shortcut="Ctrl+`"
              onSelect={() => picked.push('toggle-term')}
            >
              <span>Toggle Terminal</span>
            </CommandItem>
          </CommandGroup>
          <CommandGroup heading="Threads">
            <CommandItem
              id="new-thread"
              value="New Thread"
              shortcut="Ctrl+N"
              onSelect={() => picked.push('new-thread')}
            >
              <span>New Thread</span>
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </CommandRoot>
    ));
    flush();

    const input = view.getByPlaceholderText('Filter...');
    expect(view.getByText('Panes')).toBeTruthy();
    expect(view.getByText('Threads')).toBeTruthy();
    expect(view.getByText('Ctrl+B')).toBeTruthy();

    // Navigate down from first item (split-browser) to second (toggle-term) and press Enter.
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    flush();
    expect(
      view.getByRole('option', { name: /Toggle Terminal/ }).getAttribute('aria-selected'),
    ).toBe('true');
    fireEvent.keyDown(input, { key: 'Enter' });
    flush();
    expect(picked).toEqual(['toggle-term']);

    // Filter down to "New Thread": Panes group hides, Threads stays visible.
    fireEvent.input(input, { target: { value: 'new thr' } });
    flush();
    const groups = view.container.querySelectorAll('[data-command-group="true"]');
    expect((groups[0] as HTMLElement).hidden).toBe(true);
    expect((groups[1] as HTMLElement).hidden).toBe(false);

    // Filter to non-matching query: empty state renders.
    fireEvent.input(input, { target: { value: 'zzzz-no-match' } });
    flush();
    expect(view.getByText('Nothing found')).toBeTruthy();
  });
});

describe('Global Ctrl+K Command Palette via <ModalHost />', () => {
  test('Ctrl+K opens command-palette through ModalHost, triggers setModalOverlayActive(true), and disables panes beside the chat at 2', () => {
    const actions: string[] = [];
    const overlayStates: boolean[] = [];
    const [open, setOpen] = createSignal(false);
    const [rightPaneCount, setRightPaneCount] = createSignal(2);

    const payload = (): CommandPalettePayload => ({
      rightPaneCount: rightPaneCount(),
      maxRightPanes: 2,
      splitPanes: [
        { id: 'preview', label: 'Browser' },
        { id: 'terminal', label: 'Terminal' },
      ],
      onSplitRight: (paneId) => actions.push(`split:${paneId}`),
      onToggleBottomTerminal: () => actions.push('toggle-terminal'),
      onOpenSettings: () => actions.push('open-settings'),
      onToggleTheme: () => actions.push('toggle-theme'),
      onNewThread: () => actions.push('new-thread'),
      onCompactContext: () => actions.push('compact'),
      onVerify: () => actions.push('verify'),
      threads: [{ threadId: 't-1', title: 'Fix auth token refresh' }],
      onSelectThread: (id) => actions.push(`thread:${id}`),
      projects: [{ projectId: 'p-1', name: 'usagii', rootPath: 'C:\\code\\usagii' }],
      onSelectProject: (id) => actions.push(`project:${id}`),
    });

    const registry = createModalRegistry([
      {
        id: 'command-palette',
        title: 'Command Palette',
        size: 'palette',
        dismissible: true,
        component: (modalProps) => (
          <CommandPalette
            modalId={modalProps.modalId}
            onClose={modalProps.onClose}
            payload={payload()}
          />
        ),
      },
    ]);

    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen((v) => !v);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    try {
      const entry = { instanceId: 'command-palette', modalId: 'command-palette' } as const;
      render(() => (
        <ModalHost
          stack={open() ? [entry] : []}
          registry={registry}
          onClose={() => setOpen(false)}
          onModalOverlayActiveChange={(active) => overlayStates.push(active)}
        />
      ));
      flush();

      expect(isModalOverlayActive()).toBe(false);

      // Press Ctrl+K to open the palette through ModalHost.
      fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
      flush();

      expect(open()).toBe(true);
      expect(isModalOverlayActive()).toBe(true);
      expect(overlayStates).toContain(true);

      const dialog = document.body.querySelector('[role="dialog"]') as HTMLElement;
      expect(dialog).toBeTruthy();
      expect(dialog.getAttribute('data-size')).toBe('palette');

      // Groups run Actions, View, Open beside the chat; every row has an icon well.
      expect(within(dialog).getByText('Actions')).toBeTruthy();
      expect(within(dialog).getByText('Open beside the chat')).toBeTruthy();
      const rows = Array.from(dialog.querySelectorAll('[role="option"]'));
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row.querySelector('.ura-palette-icon svg'))).toBe(true);

      // Panes beside the chat are auto-disabled at MAX_RIGHT_PANES = 2, and say why.
      const splitBrowser = within(dialog).getByRole('option', { name: /^Browser/ });
      expect(splitBrowser.getAttribute('aria-disabled')).toBe('true');
      expect(splitBrowser.textContent).toContain('2 panes open');
      fireEvent.pointerDown(splitBrowser);
      flush();
      expect(actions).toEqual([]);
      expect(open()).toBe(true);

      // Filter to recent thread and press Enter to jump & close.
      const searchInput = within(dialog).getByRole('combobox');
      fireEvent.input(searchInput, { target: { value: 'auth token' } });
      flush();
      fireEvent.keyDown(searchInput, { key: 'Enter' });
      flush();

      expect(actions).toEqual(['thread:t-1']);
      expect(open()).toBe(false);

      // Reopen with 1 right pane: Split Right is enabled.
      setRightPaneCount(1);
      fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
      flush();
      const reopened = document.body.querySelector('[role="dialog"]') as HTMLElement;
      // Searching the action phrase still finds every pane row.
      fireEvent.input(within(reopened).getByRole('combobox'), { target: { value: 'split right' } });
      flush();
      expect(within(reopened).getByRole('option', { name: /^Terminal/ })).toBeTruthy();
      const enabledSplit = within(reopened).getByRole('option', { name: /^Browser/ });
      expect(enabledSplit.getAttribute('aria-disabled')).toBeNull();
      expect(enabledSplit.textContent).toContain('Split right');
      fireEvent.pointerDown(enabledSplit);
      flush();
      expect(actions).toEqual(['thread:t-1', 'split:preview']);
    } finally {
      document.removeEventListener('keydown', onKeyDown);
      setOpen(false);
      flush();
    }
  });

  test('complete English action phrases still match when another locale is selected', () => {
    const i18n = createI18n('ja');
    const payload: CommandPalettePayload = {
      rightPaneCount: 0,
      splitPanes: [],
      onSplitRight: () => {},
      onToggleBottomTerminal: () => {},
      onOpenSettings: () => {},
      onToggleTheme: () => {},
      onNewThread: () => {},
      onNewWorktreeThread: () => {},
      onSwitchHarnessModel: () => {},
      onCompactContext: () => {},
      threads: [],
      onSelectThread: () => {},
      projects: [],
      onSelectProject: () => {},
    };

    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <CommandPalette modalId="command-palette" onClose={() => {}} payload={payload} />
      </PrimitiveI18nProvider>
    ));
    flush();

    const input = view.getByRole('combobox');
    const cases: readonly [string, string][] = [
      ['new thread', 'thread:new'],
      ['new worktree thread', 'thread:new-worktree'],
      ['switch harness or model', 'harness:switch'],
      ['compact context', 'thread:compact'],
      ['toggle bottom terminal', 'nav:toggle-terminal'],
      ['toggle theme', 'nav:toggle-theme'],
      ['open settings', 'nav:open-settings'],
    ];

    for (const [query, itemId] of cases) {
      fireEvent.input(input, { target: { value: query } });
      flush();
      expect(view.container.querySelector(`[data-command-item="${itemId}"]`)).toBeTruthy();
    }
  });
});

describe('Composer trigger popover keyboard delegation via <CommandList />', () => {
  test('delegates ArrowDown, Enter, Tab and Esc from an external input without stealing focus', () => {
    const candidates: readonly MentionCandidate[] = [
      {
        id: 'c1',
        prefix: '@',
        kind: 'agent',
        ref: '@explore',
        label: 'Explore',
        detail: 'Read-only search',
      },
      {
        id: 'c2',
        prefix: '@',
        kind: 'agent',
        ref: '@implement',
        label: 'Implement',
        detail: 'Write code',
      },
    ];
    const [open, setOpen] = createSignal(true);
    const [activeIndex, setActiveIndex] = createSignal(0);
    const picked: string[] = [];
    let anchor: HTMLDivElement | undefined;
    let externalInput: HTMLInputElement | undefined;
    let ctrl: CommandController | undefined;

    const view = render(() => (
      <div ref={anchor}>
        <input
          ref={externalInput}
          aria-label="Composer input"
          value="@"
          onKeyDown={(ev) => {
            if (!open()) return;
            if (ev.key === 'ArrowDown') {
              ev.preventDefault();
              setActiveIndex((i) => (i + 1) % candidates.length);
            } else if (ev.key === 'ArrowUp') {
              ev.preventDefault();
              setActiveIndex((i) => (i - 1 + candidates.length) % candidates.length);
            } else if (ev.key === 'Enter' || ev.key === 'Tab') {
              ev.preventDefault();
              const target = candidates[activeIndex()];
              if (target) picked.push(target.ref);
            } else if (ev.key === 'Escape') {
              ev.preventDefault();
              setOpen(false);
            }
            ctrl?.handleKeyDown(ev);
          }}
        />
        <ComposerTriggerPopover
          open={open()}
          prefix="@"
          candidates={candidates}
          activeIndex={activeIndex()}
          anchorEl={() => anchor}
          onHover={setActiveIndex}
          onPick={(c) => picked.push(c.ref)}
          onClose={() => setOpen(false)}
        />
      </div>
    ));
    flush();

    const input = view.getByLabelText('Composer input') as HTMLInputElement;
    input.focus();
    expect(document.activeElement).toBe(input);

    // ArrowDown moves highlight to @implement without stealing focus.
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    flush();
    expect(document.activeElement).toBe(input);
    const implementRow = document.body.querySelector('[data-command-item="c2"]');
    expect(implementRow?.getAttribute('aria-selected')).toBe('true');

    // Tab picks @implement while keeping focus on the composer input.
    fireEvent.keyDown(input, { key: 'Tab' });
    flush();
    expect(picked).toEqual(['@implement']);
    expect(document.activeElement).toBe(input);

    // Esc closes the popover without clearing the input's text.
    fireEvent.keyDown(input, { key: 'Escape' });
    flush();
    expect(open()).toBe(false);
    expect(input.value).toBe('@');
  });
});
