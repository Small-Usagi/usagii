import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import {
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandRoot,
} from '../../primitives/command';
import { createFormatForDisplay, useOptionalAppHotkeys } from '../../primitives/hotkeys';
import { appHotkeys, type UsagiiHotkeyId } from '../../registries/appHotkeys';
import type { ModalComponentProps } from '../../registries/modalRegistry';

/** Quick-jump thread summary sourced from SQLite thread metadata. */
export interface CommandPaletteThreadItem {
  readonly threadId: string;
  readonly title: string;
  readonly updatedLabel?: string;
}

/** Quick-jump project summary sourced from workspace catalog. */
export interface CommandPaletteProjectItem {
  readonly projectId: string;
  readonly name: string;
  readonly rootPath: string;
}

/** Right-split pane entry surfaced in Navigation & Panes. */
export interface CommandPaletteSplitPaneOption {
  readonly id: string;
  readonly label: string;
  readonly keywords?: readonly string[];
}

/** Payload passed to the `command-palette` modal via `<ModalHost />`. */
export interface CommandPalettePayload {
  /** Current number of open right split panes; Split Right actions disable at `maxRightPanes` (2). */
  readonly rightPaneCount: number;
  readonly maxRightPanes?: number;
  readonly splitPanes: readonly CommandPaletteSplitPaneOption[];
  readonly onSplitRight: (paneId: string) => void;
  readonly onToggleBottomTerminal: () => void;
  readonly onOpenSettings: () => void;
  readonly onToggleTheme: () => void;
  readonly onNewThread: () => void;
  readonly onNewWorktreeThread?: () => void;
  readonly onSwitchHarnessModel?: () => void;
  readonly onCompactContext?: () => void;
  readonly onVerify?: () => void;
  readonly threads: readonly CommandPaletteThreadItem[];
  readonly onSelectThread: (threadId: string) => void;
  readonly projects: readonly CommandPaletteProjectItem[];
  readonly onSelectProject: (projectId: string) => void;
}

/**
 * @primitive CommandPalette (feature view registered as `command-palette` in `ModalRegistry`)
 * @invariants
 * - Mounted strictly inside `<ModalHost />` / `<ModalShell size="palette" />` so opening automatically
 *   signals `setModalOverlayActive(true)` for WebView2 snapshot/hide coordination.
 * - Reuses `<CommandRoot />`, `<CommandInput />`, `<CommandList />`, `<CommandGroup />`,
 *   `<CommandItem />`, and `<CommandEmpty />` with zero custom modal chrome, backdrops, or scrollbars.
 * - Auto-disables all `Split Right` entries when `rightPaneCount >= maxRightPanes` (2).
 * @consumers `ModalRegistry` (`'command-palette'`), `AppShell.tsx` (`Ctrl+K` / `Cmd+K`), `command-palette.test.tsx`
 */
export function CommandPalette(props: ModalComponentProps<CommandPalettePayload>): JSX.Element {
  const maxRight = (): number => props.payload.maxRightPanes ?? 2;
  const splitDisabled = (): boolean => props.payload.rightPaneCount >= maxRight();
  const effectiveHotkeys = useOptionalAppHotkeys();
  const formatForDisplay = createFormatForDisplay();

  const shortcutFor = (id: UsagiiHotkeyId): string | undefined => {
    const entry = effectiveHotkeys()?.[id] ?? appHotkeys[id];
    if (!entry || entry.hotkey === null) return undefined;
    return formatForDisplay(entry.hotkey);
  };

  const runAndClose = (fn: (() => void) | undefined): void => {
    props.onClose();
    fn?.();
  };

  return (
    <CommandRoot label="Command Palette" onEscape={props.onClose}>
      <CommandInput autoFocus placeholder="Search commands, panes, threads, projects..." />
      <CommandList ariaLabel="Command Palette">
        <CommandEmpty>No matching commands.</CommandEmpty>

        <CommandGroup heading="Navigation & Panes">
          <For each={props.payload.splitPanes}>
            {(pane) => (
              <CommandItem
                id={`split:${pane.id}`}
                value={`Split Right: ${pane.label}`}
                keywords={['split', 'pane', 'right', pane.id, ...(pane.keywords ?? [])]}
                disabled={splitDisabled()}
                onSelect={() => runAndClose(() => props.payload.onSplitRight(pane.id))}
              >
                <span class="truncate">{`Split Right: ${pane.label}`}</span>
                <Show when={splitDisabled()}>
                  <span class="text-caption text-fg-muted">Max 2 panes</span>
                </Show>
              </CommandItem>
            )}
          </For>
          <CommandItem
            id="nav:toggle-terminal"
            value="Toggle Bottom Terminal"
            keywords={['terminal', 'drawer', 'shell', 'console']}
            shortcut={shortcutFor('layout.toggleTerminal')}
            onSelect={() => runAndClose(props.payload.onToggleBottomTerminal)}
          >
            <span class="truncate">Toggle Bottom Terminal</span>
          </CommandItem>
          <CommandItem
            id="nav:open-settings"
            value="Open Settings Hub"
            keywords={['settings', 'preferences', 'providers', 'appearance']}
            shortcut={shortcutFor('settings.open')}
            onSelect={() => runAndClose(props.payload.onOpenSettings)}
          >
            <span class="truncate">Open Settings Hub</span>
          </CommandItem>
          <CommandItem
            id="nav:toggle-theme"
            value="Toggle Theme"
            keywords={['theme', 'dark', 'light', 'appearance']}
            onSelect={() => runAndClose(props.payload.onToggleTheme)}
          >
            <span class="truncate">Toggle Theme</span>
          </CommandItem>
        </CommandGroup>

        <CommandGroup heading="Thread & Harness Actions">
          <CommandItem
            id="thread:new"
            value="New Thread"
            keywords={['new', 'chat', 'session', 'thread']}
            shortcut={shortcutFor('thread.new')}
            onSelect={() => runAndClose(props.payload.onNewThread)}
          >
            <span class="truncate">New Thread</span>
          </CommandItem>
          <Show when={props.payload.onNewWorktreeThread}>
            <CommandItem
              id="thread:new-worktree"
              value="New Worktree Thread"
              keywords={['worktree', 'git', 'branch', 'isolated']}
              onSelect={() => runAndClose(props.payload.onNewWorktreeThread)}
            >
              <span class="truncate">New Worktree Thread</span>
            </CommandItem>
          </Show>
          <Show when={props.payload.onSwitchHarnessModel}>
            <CommandItem
              id="harness:switch"
              value="Switch Harness / Model"
              keywords={['harness', 'model', 'provider', 'claude', 'codex']}
              onSelect={() => runAndClose(props.payload.onSwitchHarnessModel)}
            >
              <span class="truncate">Switch Harness / Model</span>
            </CommandItem>
          </Show>
          <Show when={props.payload.onCompactContext}>
            <CommandItem
              id="thread:compact"
              value="Compact Context (/compact)"
              keywords={['/compact', 'compact', 'summarize', 'context']}
              shortcut="/compact"
              onSelect={() => runAndClose(props.payload.onCompactContext)}
            >
              <span class="truncate">Compact Context</span>
            </CommandItem>
          </Show>
          <Show when={props.payload.onVerify}>
            <CommandItem
              id="thread:verify"
              value="Verify (/verify)"
              keywords={['/verify', 'verify', 'test', 'check']}
              shortcut="/verify"
              onSelect={() => runAndClose(props.payload.onVerify)}
            >
              <span class="truncate">Verify</span>
            </CommandItem>
          </Show>
        </CommandGroup>

        <Show when={props.payload.threads.length > 0}>
          <CommandGroup heading="Recent Threads">
            <For each={props.payload.threads}>
              {(thread) => (
                <CommandItem
                  id={`thread:${thread.threadId}`}
                  value={thread.title}
                  keywords={['thread', 'session', thread.threadId]}
                  onSelect={() => runAndClose(() => props.payload.onSelectThread(thread.threadId))}
                >
                  <span class="truncate">{thread.title}</span>
                  <Show when={thread.updatedLabel}>
                    {(label) => <span class="text-caption text-fg-muted shrink-0">{label()}</span>}
                  </Show>
                </CommandItem>
              )}
            </For>
          </CommandGroup>
        </Show>

        <Show when={props.payload.projects.length > 0}>
          <CommandGroup heading="Projects">
            <For each={props.payload.projects}>
              {(project) => (
                <CommandItem
                  id={`project:${project.projectId}`}
                  value={project.name}
                  keywords={['project', 'workspace', project.rootPath]}
                  onSelect={() =>
                    runAndClose(() => props.payload.onSelectProject(project.projectId))
                  }
                >
                  <span class="truncate">{project.name}</span>
                  <span class="text-caption text-fg-muted truncate">{project.rootPath}</span>
                </CommandItem>
              )}
            </For>
          </CommandGroup>
        </Show>
      </CommandList>
      <div class="ura-command-palette-footer" aria-hidden="true">
        <span>↑↓ Navigate</span>
        <span>↵ Run</span>
        <span>Esc Close</span>
      </div>
    </CommandRoot>
  );
}
