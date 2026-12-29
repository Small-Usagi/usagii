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
import {
  Columns2,
  GitWorktree,
  Hand,
  ListChecks,
  ListCollapse,
  MessageSquare,
  ProjectFolder,
  Settings,
  Sparkles,
  SquarePen,
  SquareTerminal,
  Sun,
} from '../../primitives/icon';
import { usePrimitiveTranslate } from '../../primitives/shared';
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

/** Right-split pane entry surfaced under Open beside the chat. */
export interface CommandPaletteSplitPaneOption {
  readonly id: string;
  readonly label: string;
  readonly keywords?: readonly string[];
}

/** Payload passed to the `command-palette` modal via `<ModalHost />`. */
export interface CommandPalettePayload {
  /** Current number of open right split panes; split entries disable at `maxRightPanes` (2). */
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
  /** Stops every running agent, like the stop shortcut of computer use. */
  readonly onStopAll?: () => void;
  readonly threads: readonly CommandPaletteThreadItem[];
  readonly onSelectThread: (threadId: string) => void;
  readonly projects: readonly CommandPaletteProjectItem[];
  readonly onSelectProject: (projectId: string) => void;
}

/** One palette row: an icon well, a label with an optional muted detail, and an optional end note. */
function PaletteRow(props: {
  readonly icon: JSX.Element;
  readonly label: string;
  readonly detail?: string;
  readonly meta?: string;
}): JSX.Element {
  return (
    <>
      <span class="ura-palette-icon" aria-hidden="true">
        {props.icon}
      </span>
      <span class="ura-palette-text">
        <span class="ura-palette-label">{props.label}</span>
        <Show when={props.detail}>
          {(detail) => <span class="ura-palette-detail">{detail()}</span>}
        </Show>
      </span>
      <Show when={props.meta}>{(meta) => <span class="ura-palette-meta">{meta()}</span>}</Show>
    </>
  );
}

const ICON = 'stroke-icon w-3.5 h-3.5 shrink-0';

/**
 * @feature CommandPalette (feature view registered as `command-palette` in `ModalRegistry`)
 * @invariants
 * - Mounted strictly inside `<ModalHost />` / `<ModalShell size="palette" />` so opening automatically
 *   signals `setModalOverlayActive(true)` for WebView2 snapshot/hide coordination.
 * - Reuses `<CommandRoot />`, `<CommandInput />`, `<CommandList />`, `<CommandGroup />`,
 *   `<CommandItem />`, and `<CommandEmpty />` with zero custom modal chrome, backdrops, or scrollbars.
 * - Every row is an icon well, a label, an optional muted detail and an optional end note
 *   (`.ura-palette-*`); groups run Actions, View, Open beside the chat, Recent sessions, Projects.
 * - All text comes from the i18n catalog (`palette.*`).
 * - Auto-disables every pane under Open beside the chat when `rightPaneCount >= maxRightPanes` (2).
 * @consumers `ModalRegistry` (`'command-palette'`), `AppShell.tsx` (`Ctrl+K` / `Cmd+K`), `command-palette.test.tsx`
 */
export function CommandPalette(props: ModalComponentProps<CommandPalettePayload>): JSX.Element {
  const t = usePrimitiveTranslate();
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
    <div class="ura-palette">
      <CommandRoot label={t('palette.label')} onEscape={props.onClose}>
        <CommandInput autoFocus placeholder={t('palette.placeholder')} />
        <CommandList ariaLabel={t('palette.label')}>
          <CommandEmpty>{t('palette.empty')}</CommandEmpty>

          <CommandGroup heading={t('palette.group.actions')}>
            <CommandItem
              id="thread:new"
              value={t('palette.newThread')}
              keywords={['new thread', 'new', 'chat', 'session', 'thread']}
              shortcut={shortcutFor('thread.new')}
              onSelect={() => runAndClose(props.payload.onNewThread)}
            >
              <PaletteRow icon={<SquarePen class={ICON} />} label={t('palette.newThread')} />
            </CommandItem>
            <Show when={props.payload.onNewWorktreeThread}>
              <CommandItem
                id="thread:new-worktree"
                value={t('palette.newWorktreeThread')}
                keywords={['new worktree thread', 'worktree', 'git', 'branch', 'isolated']}
                onSelect={() => runAndClose(props.payload.onNewWorktreeThread)}
              >
                <PaletteRow
                  icon={<GitWorktree class={ICON} />}
                  label={t('palette.newWorktreeThread')}
                  detail={t('palette.newWorktreeThreadDetail')}
                />
              </CommandItem>
            </Show>
            <Show when={props.payload.onSwitchHarnessModel}>
              <CommandItem
                id="harness:switch"
                value={t('palette.switchModel')}
                keywords={[
                  'switch harness or model',
                  'switch harness / model',
                  'harness',
                  'model',
                  'provider',
                  'claude',
                  'codex',
                ]}
                onSelect={() => runAndClose(props.payload.onSwitchHarnessModel)}
              >
                <PaletteRow icon={<Sparkles class={ICON} />} label={t('palette.switchModel')} />
              </CommandItem>
            </Show>
            <Show when={props.payload.onCompactContext}>
              <CommandItem
                id="thread:compact"
                value={t('palette.compact')}
                keywords={['compact context', '/compact', 'compact', 'summarize', 'context']}
                shortcut="/compact"
                onSelect={() => runAndClose(props.payload.onCompactContext)}
              >
                <PaletteRow
                  icon={<ListCollapse class={ICON} />}
                  label={t('palette.compact')}
                  detail={t('palette.compactDetail')}
                />
              </CommandItem>
            </Show>
            <Show when={props.payload.onVerify}>
              <CommandItem
                id="thread:verify"
                value={t('palette.verify')}
                keywords={['/verify', 'verify', 'test', 'check']}
                shortcut="/verify"
                onSelect={() => runAndClose(props.payload.onVerify)}
              >
                <PaletteRow icon={<ListChecks class={ICON} />} label={t('palette.verify')} />
              </CommandItem>
            </Show>
            <Show when={props.payload.onStopAll}>
              <CommandItem
                id="agents:stop-all"
                value={t('computer.stop.keys.label')}
                keywords={['stop everything', 'stop', 'abort', 'computer use', 'agents']}
                shortcut={shortcutFor('computer.abort')}
                onSelect={() => runAndClose(props.payload.onStopAll)}
              >
                <PaletteRow
                  icon={<Hand class={ICON} />}
                  label={t('computer.stop.keys.label')}
                  detail={t('palette.stopAllDetail')}
                />
              </CommandItem>
            </Show>
          </CommandGroup>

          <CommandGroup heading={t('palette.group.view')}>
            <CommandItem
              id="nav:toggle-terminal"
              value={t('palette.toggleTerminal')}
              keywords={[
                'toggle terminal',
                'toggle bottom terminal',
                'terminal',
                'drawer',
                'shell',
                'console',
                'bottom',
              ]}
              shortcut={shortcutFor('layout.toggleTerminal')}
              onSelect={() => runAndClose(props.payload.onToggleBottomTerminal)}
            >
              <PaletteRow
                icon={<SquareTerminal class={ICON} />}
                label={t('palette.toggleTerminal')}
              />
            </CommandItem>
            <CommandItem
              id="nav:toggle-theme"
              value={t('palette.toggleTheme')}
              keywords={[
                'switch light or dark',
                'toggle theme',
                'theme',
                'dark',
                'light',
                'appearance',
              ]}
              onSelect={() => runAndClose(props.payload.onToggleTheme)}
            >
              <PaletteRow icon={<Sun class={ICON} />} label={t('palette.toggleTheme')} />
            </CommandItem>
            <CommandItem
              id="nav:open-settings"
              value={t('palette.openSettings')}
              keywords={[
                'open settings hub',
                'open settings',
                'settings',
                'preferences',
                'providers',
                'appearance',
                'hub',
              ]}
              shortcut={shortcutFor('settings.open')}
              onSelect={() => runAndClose(props.payload.onOpenSettings)}
            >
              <PaletteRow icon={<Settings class={ICON} />} label={t('palette.openSettings')} />
            </CommandItem>
          </CommandGroup>

          <Show when={props.payload.splitPanes.length > 0}>
            <CommandGroup heading={t('palette.group.panes')}>
              <For each={props.payload.splitPanes}>
                {(pane) => (
                  <CommandItem
                    id={`split:${pane.id}`}
                    value={pane.label}
                    keywords={[
                      `${t('palette.splitRight')} ${pane.label}`,
                      `split right ${pane.label}`,
                      'pane',
                      'beside',
                      pane.id,
                      ...(pane.keywords ?? []),
                    ]}
                    disabled={splitDisabled()}
                    onSelect={() => runAndClose(() => props.payload.onSplitRight(pane.id))}
                  >
                    <PaletteRow
                      icon={<Columns2 class={ICON} />}
                      label={pane.label}
                      meta={
                        splitDisabled()
                          ? t('palette.paneLimit', { count: maxRight() })
                          : t('palette.splitRight')
                      }
                    />
                  </CommandItem>
                )}
              </For>
            </CommandGroup>
          </Show>

          <Show when={props.payload.threads.length > 0}>
            <CommandGroup heading={t('palette.group.threads')}>
              <For each={props.payload.threads}>
                {(thread) => (
                  <CommandItem
                    id={`thread:${thread.threadId}`}
                    value={thread.title}
                    keywords={['thread', 'session', thread.threadId]}
                    onSelect={() =>
                      runAndClose(() => props.payload.onSelectThread(thread.threadId))
                    }
                  >
                    <PaletteRow
                      icon={<MessageSquare class={ICON} />}
                      label={thread.title}
                      meta={thread.updatedLabel}
                    />
                  </CommandItem>
                )}
              </For>
            </CommandGroup>
          </Show>

          <Show when={props.payload.projects.length > 0}>
            <CommandGroup heading={t('palette.group.projects')}>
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
                    <PaletteRow
                      icon={<ProjectFolder class={ICON} />}
                      label={project.name}
                      detail={project.rootPath}
                    />
                  </CommandItem>
                )}
              </For>
            </CommandGroup>
          </Show>
        </CommandList>
        <div class="ura-palette-footer" aria-hidden="true">
          <span class="ura-palette-hint">
            <kbd class="ura-command-kbd">↑</kbd>
            <kbd class="ura-command-kbd">↓</kbd>
            {t('palette.hint.navigate')}
          </span>
          <span class="ura-palette-hint">
            <kbd class="ura-command-kbd">↵</kbd>
            {t('palette.hint.run')}
          </span>
          <span class="ura-palette-hint">
            <kbd class="ura-command-kbd">Esc</kbd>
            {t('palette.hint.close')}
          </span>
        </div>
      </CommandRoot>
    </div>
  );
}
