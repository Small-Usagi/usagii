import type { JSX } from '@solidjs/web';
import { createSignal, For } from 'solid-js';
import { ChromeIconButton } from '../../../primitives/controls/ChromeIconButton';
import {
  ArrowDown,
  ArrowUp,
  Clock,
  ClockFading,
  Folder,
  Folders,
  History,
  LayoutList,
  ListSetting,
  Pin,
} from '../../../primitives/icon';
import {
  ContextMenu,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
} from '../../../primitives/overlay';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import {
  DEFAULT_LIST_LIMIT,
  LIST_LIMITS,
  type SidebarDisplayMode,
  type SidebarListLimit,
} from './sidebar-prefs';
import type { ThreadSortMode } from './sidebar-sort';

const ICON = 'stroke-icon w-4 h-4 shrink-0';

const DISPLAY_OPTIONS = [
  { mode: 'grouped', icon: () => <Folders class={ICON} aria-hidden="true" /> },
  { mode: 'segmented', icon: () => <Folder class={ICON} aria-hidden="true" /> },
  { mode: 'date', icon: () => <Clock class={ICON} aria-hidden="true" /> },
] as const;

const SORT_OPTIONS: readonly {
  readonly mode: ThreadSortMode;
  readonly labelKey:
    | 'chat.threads.sort.newest'
    | 'chat.threads.sort.oldest'
    | 'chat.threads.sort.created'
    | 'chat.threads.sort.ascending'
    | 'chat.threads.sort.descending';
  readonly hint?: string;
  readonly icon: () => JSX.Element;
}[] = [
  {
    mode: 'newest',
    labelKey: 'chat.threads.sort.newest',
    icon: () => <Clock class={ICON} aria-hidden="true" />,
  },
  {
    mode: 'oldest',
    labelKey: 'chat.threads.sort.oldest',
    icon: () => <History class={ICON} aria-hidden="true" />,
  },
  {
    mode: 'created',
    labelKey: 'chat.threads.sort.created',
    icon: () => <ClockFading class={ICON} aria-hidden="true" />,
  },
  {
    mode: 'az',
    labelKey: 'chat.threads.sort.ascending',
    hint: 'A-Z',
    icon: () => <ArrowDown class={ICON} aria-hidden="true" />,
  },
  {
    mode: 'za',
    labelKey: 'chat.threads.sort.descending',
    hint: 'Z-A',
    icon: () => <ArrowUp class={ICON} aria-hidden="true" />,
  },
];

export interface SidebarSettingsMenuProps {
  readonly displayMode: SidebarDisplayMode;
  readonly onDisplayMode: (mode: SidebarDisplayMode) => void;
  readonly sortMode: ThreadSortMode;
  readonly onSortMode: (mode: ThreadSortMode) => void;
  readonly showPinned: boolean;
  readonly onTogglePinned: () => void;
  readonly listLimit: SidebarListLimit;
  readonly onListLimit: (limit: SidebarListLimit) => void;
}

/**
 * The sessions pane's Session settings: a toolbar button and its menu, with the display mode, the sort, whether
 * pinned sessions have their own section and how many sessions a list shows before "Show more".
 */
export function SidebarSettingsMenu(props: SidebarSettingsMenuProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [open, setOpen] = createSignal(false);
  let anchorEl: HTMLButtonElement | undefined;
  const limitLabel = (limit: SidebarListLimit): string =>
    limit === 0 ? t('chat.threads.listLimit.all') : String(limit);
  return (
    <>
      <ChromeIconButton
        ref={(el) => {
          anchorEl = el;
        }}
        variant="toolbar"
        ariaLabel={t('chat.threads.sessionSettings')}
        title={t('chat.threads.sessionSettings')}
        ariaHasPopup="menu"
        ariaExpanded={open()}
        onClick={() => setOpen((prev) => !prev)}
        icon={() => <ListSetting class={ICON} aria-hidden="true" />}
      />
      <ContextMenu
        open={open()}
        onClose={() => setOpen(false)}
        ariaLabel={t('chat.threads.sessionSettings')}
        class="is-tall"
        placement="down"
        align="end"
        anchorEl={() => anchorEl}
      >
        <ContextMenuGroup heading={t('chat.threads.displayMode')}>
          <For each={DISPLAY_OPTIONS}>
            {(option) => (
              <ContextMenuItem
                checked={props.displayMode === option.mode}
                icon={option.icon()}
                onSelect={() => props.onDisplayMode(option.mode)}
              >
                {t(`chat.threads.displayMode.${option.mode}`)}
              </ContextMenuItem>
            )}
          </For>
        </ContextMenuGroup>
        <ContextMenuSeparator />
        <ContextMenuGroup heading={t('chat.threads.sortBy')}>
          <For each={SORT_OPTIONS}>
            {(option) => (
              <ContextMenuItem
                checked={props.sortMode === option.mode}
                icon={option.icon()}
                hint={option.hint}
                onSelect={() => props.onSortMode(option.mode)}
              >
                {t(option.labelKey)}
              </ContextMenuItem>
            )}
          </For>
        </ContextMenuGroup>
        {/* What the list shows, apart from how it is grouped and sorted. */}
        <ContextMenuSeparator />
        <ContextMenuItem
          kind="checkbox"
          checked={props.showPinned}
          icon={<Pin class={ICON} aria-hidden="true" />}
          onSelect={() => props.onTogglePinned()}
        >
          {t('chat.threads.filter.pinned')}
        </ContextMenuItem>
        <ContextMenuSub
          menuOpen={open()}
          label={t('chat.threads.listLimit')}
          hint={limitLabel(props.listLimit)}
          icon={<LayoutList class={ICON} aria-hidden="true" />}
        >
          <For each={LIST_LIMITS}>
            {(limit) => (
              <ContextMenuItem
                checked={props.listLimit === limit}
                hint={
                  limit === DEFAULT_LIST_LIMIT ? t('chat.threads.listLimit.default') : undefined
                }
                onSelect={() => props.onListLimit(limit)}
              >
                {limitLabel(limit)}
              </ContextMenuItem>
            )}
          </For>
        </ContextMenuSub>
      </ContextMenu>
    </>
  );
}
