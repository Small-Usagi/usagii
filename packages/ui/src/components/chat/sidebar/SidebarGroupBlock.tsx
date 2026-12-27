import type { JSX } from '@solidjs/web';
import { createUniqueId, Show } from 'solid-js';
import { focusField } from '../../../lib/focus-field';
import { isIMECompositionEvent } from '../../../lib/ime';
import { DashedOutline } from '../../../primitives/display/DashedOutline';
import { ChevronRight, Ellipsis, Folders, Pencil, Trash2 } from '../../../primitives/icon';
import { Collapse, createFlipList } from '../../../primitives/motion';
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from '../../../primitives/overlay';
import { UNIVERSAL_BARE_INPUT_CLASS, usePrimitiveTranslate } from '../../../primitives/shared';

export interface SidebarGroupBlockProps {
  readonly groupId: string;
  readonly name: string;
  /** Its place among the pane's top-level blocks, for dragging. */
  readonly index: number;
  /** False leaves the group out of drag and drop (the By date view). */
  readonly draggable?: boolean;
  readonly projectCount: number;
  readonly open: boolean;
  readonly onToggleOpen: () => void;
  readonly renaming: boolean;
  readonly renameDraft: string;
  readonly onStartRename: () => void;
  readonly onRenameDraftChange: (value: string) => void;
  readonly onCommitRename: () => void;
  readonly onCancelRename: () => void;
  readonly menuOpen: boolean;
  readonly onToggleMenu: () => void;
  readonly onCloseMenu: () => void;
  readonly onDelete: () => void;
  /** The group's project blocks. */
  readonly children: JSX.Element;
}

/**
 * A user-made group of projects in the sessions pane: a collapsible block whose header can be
 * dragged among the top-level blocks (`data-sb-drag="group"`) and whose body takes dropped
 * projects. Deleting the group keeps its projects; they return to the top level in its place.
 */
export function SidebarGroupBlock(props: SidebarGroupBlockProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const bodyId = createUniqueId();
  const flipRef = createFlipList();
  let menuAnchorEl: HTMLButtonElement | undefined;

  return (
    <div
      class="ura-sidebar-group ura-sidebar-folder"
      data-flip-item
      data-sb-group={props.groupId}
      data-sb-count={String(props.projectCount)}
      data-sb-index={String(props.index)}
      data-sb-entry={props.draggable === false ? undefined : ''}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: right-click is a pointer shortcut to the header's ••• menu button, which keyboard users reach directly */}
      <div
        class="ura-sidebar-group-header ura-sidebar-project-header"
        data-sb-head
        data-sb-drag={props.renaming || props.draggable === false ? undefined : 'group'}
        data-sb-id={props.groupId}
        data-sb-label={props.name}
        data-menu-open={props.menuOpen ? 'true' : undefined}
        onContextMenu={(ev) => {
          if (props.renaming) return;
          ev.preventDefault();
          if (!props.menuOpen) props.onToggleMenu();
        }}
      >
        <button
          type="button"
          aria-label={t('chat.threads.groupProjects', { group: props.name })}
          aria-expanded={props.open ? 'true' : 'false'}
          aria-controls={bodyId}
          data-icon-size="14"
          onClick={() => props.onToggleOpen()}
          class="ura-sidebar-group-toggle ura-icon-pressable"
        >
          <span class="ura-sidebar-swap" aria-hidden="true">
            <Folders class="ura-sidebar-swap-rest stroke-icon w-3.5 h-3.5 shrink-0" />
            <ChevronRight
              class="ura-sidebar-swap-hover ura-chevron ura-sidebar-group-chev stroke-icon w-3 h-3 shrink-0"
              data-open={props.open ? 'true' : undefined}
            />
          </span>
        </button>
        <Show
          when={props.renaming}
          fallback={
            <button
              type="button"
              onClick={() => props.onToggleOpen()}
              onDblClick={() => props.onStartRename()}
              tabindex={-1}
              class="flex-1 min-w-0 inline-flex items-center gap-1.5 border-0 bg-transparent p-0 text-left text-caption font-heading text-fg-primary cursor-pointer"
            >
              <span class="truncate">{props.name}</span>
            </button>
          }
        >
          <span class="flex-1 min-w-0 inline-flex items-center gap-1.5">
            <input
              type="text"
              value={props.renameDraft}
              aria-label={t('chat.threads.groupNameLabel')}
              ref={focusField}
              onInput={(ev) => props.onRenameDraftChange(ev.currentTarget.value)}
              onBlur={() => props.onCommitRename()}
              onKeyDown={(ev) => {
                ev.stopPropagation();
                // Enter or Escape that confirms or cancels an IME candidate is not a rename action.
                if (isIMECompositionEvent(ev)) return;
                if (ev.key === 'Enter') {
                  ev.preventDefault();
                  props.onCommitRename();
                } else if (ev.key === 'Escape') {
                  ev.preventDefault();
                  props.onCancelRename();
                }
              }}
              class={`${UNIVERSAL_BARE_INPUT_CLASS} w-full text-caption text-fg-primary font-heading`}
            />
          </span>
        </Show>
        <div class="ura-sidebar-group-trail">
          <div class="ura-sidebar-project-actions">
            <button
              ref={menuAnchorEl}
              type="button"
              aria-label={t('chat.threads.groupMore', { group: props.name })}
              aria-haspopup="menu"
              aria-expanded={props.menuOpen ? 'true' : 'false'}
              data-icon-size="14"
              data-sb-nodrag
              onClick={(ev) => {
                ev.stopPropagation();
                props.onToggleMenu();
              }}
              class="ura-sidebar-group-action ura-icon-pressable"
            >
              <Ellipsis class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
            </button>
          </div>
        </div>
        <ContextMenu
          open={props.menuOpen}
          onClose={() => props.onCloseMenu()}
          ariaLabel={t('chat.threads.groupMore', { group: props.name })}
          anchorEl={() => menuAnchorEl}
        >
          <ContextMenuItem
            icon={<Pencil class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
            onSelect={() => {
              props.onCloseMenu();
              props.onStartRename();
            }}
          >
            {t('chat.threads.groupRename')}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            danger
            icon={<Trash2 class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
            onSelect={() => {
              props.onCloseMenu();
              props.onDelete();
            }}
          >
            {t('chat.threads.groupDelete')}
          </ContextMenuItem>
        </ContextMenu>
      </div>
      <Collapse id={bodyId} open={props.open}>
        <div class="ura-sidebar-group-body">
          <div class="ura-sidebar-folder-list" ref={flipRef}>
            {props.children}
          </div>
          <Show when={props.projectCount === 0 && props.draggable !== false}>
            <p class="ura-sidebar-folder-empty">
              <DashedOutline />
              {t('chat.threads.groupEmpty')}
            </p>
          </Show>
        </div>
      </Collapse>
    </div>
  );
}
