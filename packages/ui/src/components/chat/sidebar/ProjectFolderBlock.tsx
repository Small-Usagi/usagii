import type { JSX } from '@solidjs/web';
import { createUniqueId, Show } from 'solid-js';
import {
  ChevronRight,
  Ellipsis,
  Pencil,
  Plus,
  ProjectFolder,
  Trash2,
} from '../../../primitives/icon';
import { Collapse } from '../../../primitives/motion';
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from '../../../primitives/overlay';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { SidebarRenameInput } from './SidebarRenameInput';

export interface ProjectFolderBlockProps {
  readonly folderId: string;
  readonly projectId: string;
  readonly name: string;
  readonly empty: boolean;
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
  /** Shows the + after the menu button, when given: a new session that starts in this folder. */
  readonly onCreateThread?: () => void;
  /** Its sessions (a `LimitedThreadList`). */
  readonly children: JSX.Element;
}

/**
 * A folder of sessions inside a project in the sessions pane. Sessions dragged onto it
 * (`data-sb-folder`) join it; deleting the folder keeps its sessions in the project.
 */
export function ProjectFolderBlock(props: ProjectFolderBlockProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const bodyId = createUniqueId();
  let menuAnchorEl: HTMLButtonElement | undefined;

  return (
    <div
      class="ura-sidebar-group ura-sidebar-subfolder"
      data-flip-item
      data-sb-folder={props.folderId}
      data-sb-folder-project={props.projectId}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: right-click is a pointer shortcut to the header's ••• menu button, which keyboard users reach directly */}
      <div
        class="ura-sidebar-group-header ura-sidebar-project-header"
        data-menu-open={props.menuOpen ? 'true' : undefined}
        data-renaming={props.renaming ? 'true' : undefined}
        onContextMenu={(ev) => {
          if (props.renaming) return;
          ev.preventDefault();
          ev.stopPropagation();
          if (!props.menuOpen) props.onToggleMenu();
        }}
      >
        <button
          type="button"
          aria-label={t('chat.threads.folderSessions', { folder: props.name })}
          aria-expanded={props.open ? 'true' : 'false'}
          aria-controls={bodyId}
          data-icon-size="14"
          onClick={() => props.onToggleOpen()}
          class="ura-sidebar-group-toggle ura-icon-pressable"
        >
          <span class="ura-sidebar-swap" aria-hidden="true">
            <ProjectFolder class="ura-sidebar-swap-rest stroke-icon w-3.5 h-3.5 shrink-0" />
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
              class="ura-sidebar-group-name flex-1 min-w-0 inline-flex items-center gap-1.5 border-0 bg-transparent p-0 text-left text-caption font-label cursor-pointer"
            >
              <span class="ura-fade-end">{props.name}</span>
            </button>
          }
        >
          <SidebarRenameInput
            label={t('chat.threads.folderNameLabel')}
            value={props.renameDraft}
            onInput={props.onRenameDraftChange}
            onCommit={props.onCommitRename}
            onCancel={props.onCancelRename}
          />
        </Show>
        <div class="ura-sidebar-group-trail">
          <div class="ura-sidebar-project-actions">
            <button
              ref={menuAnchorEl}
              type="button"
              aria-label={t('chat.threads.folderMore', { folder: props.name })}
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
            <Show when={props.onCreateThread}>
              <button
                type="button"
                aria-label={t('chat.threads.newInProject', { project: props.name })}
                title={t('chat.threads.newInProject', { project: props.name })}
                data-icon-size="14"
                data-sb-nodrag
                onClick={() => props.onCreateThread?.()}
                class="ura-sidebar-group-action ura-icon-pressable"
              >
                <Plus class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
              </button>
            </Show>
          </div>
        </div>
        <ContextMenu
          open={props.menuOpen}
          onClose={() => props.onCloseMenu()}
          ariaLabel={t('chat.threads.folderMore', { folder: props.name })}
          anchorEl={() => menuAnchorEl}
        >
          <ContextMenuItem
            icon={<Pencil class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
            onSelect={() => {
              props.onCloseMenu();
              props.onStartRename();
            }}
          >
            {t('chat.threads.folderRename')}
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
            {t('chat.threads.folderDelete')}
          </ContextMenuItem>
        </ContextMenu>
      </div>
      <Collapse id={bodyId} open={props.open}>
        <div class="ura-sidebar-group-body">
          <Show
            when={!props.empty}
            fallback={<p class="ura-sidebar-empty">{t('chat.threads.noSessions')}</p>}
          >
            {props.children}
          </Show>
        </div>
      </Collapse>
    </div>
  );
}
