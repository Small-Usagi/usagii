import type { JSX } from '@solidjs/web';
import type { ProjectSharing, ThreadListItem } from '@usagii/shared';
import { createUniqueId, For, Show } from 'solid-js';
import { DashedOutline } from '../../../primitives/display/DashedOutline';
import {
  ChevronRight,
  Ellipsis,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderRemove,
  Folders,
  GitBranch,
  Globe,
  PenLine,
  Plus,
} from '../../../primitives/icon';
import { Collapse, createFlipList } from '../../../primitives/motion';
import {
  ContextMenu,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
} from '../../../primitives/overlay';
import { usePrimitiveTranslate } from '../../../primitives/shared';

/** A group a project can move to from its menu; `null` is the top level (out of any group). */
export interface ProjectMoveTarget {
  readonly groupId: string | null;
  readonly label: string;
}

export interface ProjectThreadGroupProps {
  readonly projectId: string;
  readonly projectName: string;
  readonly showActive: boolean;
  readonly threads: readonly ThreadListItem[];
  readonly canCreateThread: boolean;
  readonly creatingProjectThread?: boolean;
  /** Whether the project's sessions show. The pane owns this so a moved project stays as it was. */
  readonly open: boolean;
  readonly onToggleOpen: () => void;
  /** The group the project sits in (null at the top level), and its place there, for dragging. */
  readonly containerGroupId: string | null;
  readonly index: number;
  /** True at the top level, where the block is one of the pane's top-level entries. */
  readonly topLevel: boolean;
  readonly menuOpen: boolean;
  readonly onToggleMenu: () => void;
  readonly onCloseMenu: () => void;
  readonly moveTargets: readonly ProjectMoveTarget[];
  readonly onMoveToGroup: (groupId: string | null) => void;
  /** Shows the destructive "Remove project" item, last in the menu, when given. */
  readonly onRemoveProject?: () => void;
  /** What all profiles have of the project; left out while there is nobody to share with. */
  readonly sharing?: ProjectSharing | undefined;
  /** Shows the "Share with all profiles" choices in the menu, when `sharing` is known. */
  readonly onShare?: (share: ProjectSharing) => void;
  /** Shows "New folder" first in the menu, when given. */
  readonly onNewFolder?: () => void;
  /** The project's folders of sessions, shown above its other sessions. */
  readonly folders?: JSX.Element;
  /** The project's unsent new sessions (`DraftRow`s), shown above its sessions. */
  readonly drafts?: JSX.Element;
  /**
   * Whether the project holds any session, draft or folder; without either it shows the dashed
   * "New session in …" row. Defaults to `threads.length > 0`.
   */
  readonly hasContent?: boolean;
  readonly onSelectProject: () => void;
  readonly onCreateThread: (worktree: boolean) => void;
  readonly renderThreadRow: (item: ThreadListItem) => JSX.Element;
}

const SHARE_CHOICES: readonly ProjectSharing[] = ['nothing', 'project', 'sessions'];

/**
 * Collapsible sidebar block for one project: header with worktree, new-session and ••• actions,
 * then its sessions. The header is a drag source (`data-sb-drag="project"`) and the block a drop
 * target for sessions; the session list animates moves with `createFlipList`.
 */
export function ProjectThreadGroup(props: ProjectThreadGroupProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const projectGroupId = createUniqueId();
  const flipRef = createFlipList();
  let menuAnchorEl: HTMLButtonElement | undefined;
  const hasContent = (): boolean => props.hasContent ?? props.threads.length > 0;
  const canShare = (): boolean => props.sharing !== undefined && props.onShare !== undefined;
  const sharedLabel = (): string =>
    t(
      props.sharing === 'sessions'
        ? 'chat.threads.projectSharedSessions'
        : 'chat.threads.projectShared',
    );
  const hasMenu = (): boolean =>
    props.moveTargets.length > 0 ||
    props.onRemoveProject !== undefined ||
    props.onNewFolder !== undefined ||
    canShare();
  const menuItem = (run: () => void) => () => {
    props.onCloseMenu();
    run();
  };

  return (
    <div
      class="ura-sidebar-group"
      data-flip-item
      data-sb-project={props.projectId}
      data-sb-container={props.containerGroupId ?? ''}
      data-sb-index={String(props.index)}
      data-sb-entry={props.topLevel ? '' : undefined}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: right-click is a pointer shortcut to the header's ••• menu button, which keyboard users reach directly */}
      <div
        class="ura-sidebar-group-header ura-sidebar-project-header"
        data-sb-head
        data-sb-drag="project"
        data-sb-id={props.projectId}
        data-sb-label={props.projectName}
        data-menu-open={props.menuOpen ? 'true' : undefined}
        onContextMenu={(ev) => {
          if (!hasMenu()) return;
          ev.preventDefault();
          if (!props.menuOpen) props.onToggleMenu();
        }}
      >
        <Show when={props.showActive}>
          <button
            type="button"
            aria-label={t('chat.threads.projectThreads', { project: props.projectName })}
            aria-expanded={props.open ? 'true' : 'false'}
            aria-controls={projectGroupId}
            data-icon-size="14"
            onClick={() => props.onToggleOpen()}
            class="ura-sidebar-group-toggle ura-icon-pressable"
          >
            <span class="ura-sidebar-swap" aria-hidden="true">
              <Folder class="ura-sidebar-swap-rest stroke-icon w-3.5 h-3.5 shrink-0" />
              <ChevronRight
                class="ura-sidebar-swap-hover ura-chevron ura-sidebar-group-chev stroke-icon w-3 h-3 shrink-0"
                data-open={props.open ? 'true' : undefined}
              />
            </span>
          </button>
        </Show>
        <button
          type="button"
          aria-expanded={props.showActive ? (props.open ? 'true' : 'false') : undefined}
          aria-controls={props.showActive ? projectGroupId : undefined}
          onClick={() => {
            props.onSelectProject();
            if (props.showActive) props.onToggleOpen();
          }}
          class="flex-1 min-w-0 inline-flex items-center gap-1.5 border-0 bg-transparent p-0 text-left text-caption font-label text-fg-primary cursor-pointer"
        >
          <Show when={!props.showActive}>
            <Folder class="stroke-icon w-3.5 h-3.5 text-fg-muted shrink-0" aria-hidden="true" />
          </Show>
          <span class="truncate">{props.projectName}</span>
          <Show when={(props.sharing ?? 'nothing') !== 'nothing'}>
            <span
              role="img"
              aria-label={sharedLabel()}
              title={sharedLabel()}
              class="inline-flex shrink-0 text-fg-muted"
            >
              <Globe class="stroke-icon w-3 h-3" aria-hidden="true" />
            </span>
          </Show>
        </button>
        <div class="ura-sidebar-group-trail">
          <div class="ura-sidebar-project-actions">
            <Show when={props.canCreateThread}>
              <button
                type="button"
                aria-label={t('chat.threads.newWorktreeInProject', {
                  project: props.projectName,
                })}
                title={t('chat.threads.newWorktree')}
                data-icon-size="14"
                data-sb-nodrag
                disabled={props.creatingProjectThread}
                onClick={() => props.onCreateThread(true)}
                class="ura-sidebar-group-action ura-icon-pressable"
              >
                <GitBranch class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={t('chat.threads.newInProject', { project: props.projectName })}
                title={t('chat.threads.newInProject', { project: props.projectName })}
                data-icon-size="14"
                data-sb-nodrag
                disabled={props.creatingProjectThread}
                onClick={() => props.onCreateThread(false)}
                class="ura-sidebar-group-action ura-icon-pressable"
              >
                <Plus class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
              </button>
            </Show>
            <Show when={hasMenu()}>
              <button
                ref={menuAnchorEl}
                type="button"
                aria-label={t('chat.threads.projectMore', { project: props.projectName })}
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
            </Show>
          </div>
        </div>
        <ContextMenu
          open={props.menuOpen}
          onClose={() => props.onCloseMenu()}
          ariaLabel={t('chat.threads.projectMore', { project: props.projectName })}
          anchorEl={() => menuAnchorEl}
        >
          <Show when={props.onNewFolder}>
            <ContextMenuItem
              icon={<FolderPlus class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
              onSelect={menuItem(() => props.onNewFolder?.())}
            >
              {t('chat.threads.newFolder')}
            </ContextMenuItem>
            <Show when={props.moveTargets.length > 0}>
              <ContextMenuSeparator />
            </Show>
          </Show>
          <Show when={props.moveTargets.length > 0}>
            <ContextMenuSub
              menuOpen={props.menuOpen}
              label={t('chat.threads.moveTo')}
              icon={<Folders class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
            >
              <For each={props.moveTargets}>
                {(target) => (
                  <ContextMenuItem
                    icon={
                      target.groupId !== null ? (
                        <Folders class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                      ) : (
                        <FolderOpen class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                      )
                    }
                    onSelect={menuItem(() => props.onMoveToGroup(target.groupId))}
                  >
                    {target.label}
                  </ContextMenuItem>
                )}
              </For>
            </ContextMenuSub>
          </Show>
          <Show when={canShare()}>
            <Show when={props.moveTargets.length > 0 || props.onNewFolder}>
              <ContextMenuSeparator />
            </Show>
            <ContextMenuGroup heading={t('chat.threads.shareProject')}>
              <For each={SHARE_CHOICES}>
                {(choice) => (
                  <ContextMenuItem
                    checked={props.sharing === choice}
                    onSelect={menuItem(() => {
                      if (props.sharing !== choice) props.onShare?.(choice);
                    })}
                  >
                    {t(`chat.threads.share.${choice}`)}
                  </ContextMenuItem>
                )}
              </For>
            </ContextMenuGroup>
          </Show>
          <Show when={props.onRemoveProject}>
            <Show when={props.moveTargets.length > 0 || props.onNewFolder || canShare()}>
              <ContextMenuSeparator />
            </Show>
            <ContextMenuItem
              danger
              icon={<FolderRemove class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
              onSelect={menuItem(() => props.onRemoveProject?.())}
            >
              {t('chat.threads.removeProject')}
            </ContextMenuItem>
          </Show>
        </ContextMenu>
      </div>
      <Collapse id={projectGroupId} open={props.showActive && props.open}>
        <div class="ura-sidebar-group-body">
          {props.folders}
          <ul class="ura-thread-list" ref={flipRef}>
            {props.drafts}
            <For each={props.threads}>{(item) => props.renderThreadRow(item)}</For>
          </ul>
          {/* An empty project offers its own first session instead of an empty gap. */}
          <Show when={!hasContent() && props.canCreateThread}>
            <button
              type="button"
              data-sidebar-new-row="true"
              data-sb-nodrag
              disabled={props.creatingProjectThread}
              onClick={() => props.onCreateThread(false)}
              class="ura-sidebar-new-row"
            >
              <DashedOutline />
              <PenLine class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span class="truncate">
                {t('chat.threads.newInProject', { project: props.projectName })}
              </span>
            </button>
          </Show>
        </div>
      </Collapse>
    </div>
  );
}
