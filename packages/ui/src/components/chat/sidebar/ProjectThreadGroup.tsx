import type { JSX } from '@solidjs/web';
import { type ProjectSharing, SUBAGENT_COLOR_IDS, type SubagentColorId } from '@usagii/shared';
import { createUniqueId, For, Show } from 'solid-js';
import type { ProjectColors } from '../../../lib/project-colors';
import {
  Archive,
  ChevronRight,
  Copy,
  Ellipsis,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderRemove,
  Folders,
  GitBranch,
  Globe,
  MarkDone,
  Pencil,
  Plus,
} from '../../../primitives/icon';
import { Collapse } from '../../../primitives/motion';
import {
  ContextMenu,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSwatches,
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
  /** Colors the project's icon, and shows the color choices in the menu, when given. */
  readonly colors?: ProjectColors | undefined;
  readonly showActive: boolean;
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
  /** Shows "Edit project" in the menu, when given: opens the project's settings. */
  readonly onEdit?: () => void;
  /** Shows "Open in Explorer" in the menu, when given. */
  readonly onReveal?: () => void;
  /** Shows "Copy path" in the menu, when given. */
  readonly onCopyPath?: () => void;
  /** Shows "Mark all sessions as done" in the menu, when given; off while there is none to mark. */
  readonly onMarkAllDone?: () => void;
  readonly canMarkAllDone?: boolean;
  /** Shows "Archive all sessions" in the menu, when given; off while there is none to archive. */
  readonly onArchiveAll?: () => void;
  readonly canArchiveAll?: boolean;
  /** The project's folders of sessions, shown above its other sessions. */
  readonly folders?: JSX.Element;
  /** Whether the project holds any session, draft or folder; without either it shows a quiet "No sessions yet" line that starts one, instead of the "New session in …" row. */
  readonly hasContent: boolean;
  readonly onSelectProject: () => void;
  readonly onCreateThread: (worktree: boolean) => void;
  /** The project's sessions that are in no folder (a `LimitedThreadList`). */
  readonly children: JSX.Element;
}

const SHARE_CHOICES: readonly ProjectSharing[] = ['nothing', 'project', 'sessions'];

/**
 * Collapsible sidebar block for one project: header with ••• actions,
 * then its sessions. The header is a drag source (`data-sb-drag="project"`) and the block a drop
 * target for sessions.
 */
export function ProjectThreadGroup(props: ProjectThreadGroupProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const projectGroupId = createUniqueId();
  let menuAnchorEl: HTMLButtonElement | undefined;
  const canShare = (): boolean => props.sharing !== undefined && props.onShare !== undefined;
  const sharedLabel = (): string =>
    t(
      props.sharing === 'sessions'
        ? 'chat.threads.projectSharedSessions'
        : 'chat.threads.projectShared',
    );
  const hasFolderActions = (): boolean =>
    Boolean(
      props.onNewFolder || props.onEdit || props.onReveal || props.onCopyPath || props.colors,
    );
  const hasBulkActions = (): boolean => Boolean(props.onMarkAllDone || props.onArchiveAll);
  const hasMenu = (): boolean =>
    props.moveTargets.length > 0 ||
    props.onRemoveProject !== undefined ||
    hasFolderActions() ||
    hasBulkActions() ||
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
              <span
                class="ura-sidebar-swap-rest inline-flex ura-role-tint ura-role-ink"
                data-role-color={props.colors?.of(props.projectId) ?? undefined}
              >
                <Folder class="stroke-icon w-3.5 h-3.5 shrink-0" />
              </span>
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
          class="ura-sidebar-group-name flex-1 min-w-0 inline-flex items-center gap-1.5 border-0 bg-transparent p-0 text-left text-caption font-heading cursor-pointer"
        >
          <Show when={!props.showActive}>
            <Folder class="stroke-icon w-3.5 h-3.5 text-fg-muted shrink-0" aria-hidden="true" />
          </Show>
          <span class="ura-fade-end">{props.projectName}</span>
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
          </div>
        </div>
        <ContextMenu
          class="is-tall"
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
          </Show>
          <Show when={props.onEdit}>
            <ContextMenuItem
              icon={<Pencil class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
              onSelect={menuItem(() => props.onEdit?.())}
            >
              {t('chat.threads.editProject')}
            </ContextMenuItem>
          </Show>
          <Show when={props.onReveal}>
            <ContextMenuItem
              icon={<FolderOpen class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
              onSelect={menuItem(() => props.onReveal?.())}
            >
              {t('chat.threads.openInExplorer')}
            </ContextMenuItem>
          </Show>
          <Show when={props.onCopyPath}>
            <ContextMenuItem
              icon={<Copy class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
              onSelect={menuItem(() => props.onCopyPath?.())}
            >
              {t('chat.threads.copyPath')}
            </ContextMenuItem>
          </Show>
          <Show when={props.colors}>
            {(colors) => (
              <ContextMenuSwatches
                heading={t('projectPage.color.label')}
                options={SUBAGENT_COLOR_IDS.map((id) => ({ id, label: t(`profiles.color.${id}`) }))}
                value={colors().of(props.projectId)}
                onSelect={(id) => colors().set(props.projectId, id as SubagentColorId)}
              />
            )}
          </Show>
          <Show when={props.moveTargets.length > 0}>
            <Show when={hasFolderActions()}>
              <ContextMenuSeparator />
            </Show>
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
          <Show when={hasBulkActions()}>
            <Show when={props.moveTargets.length > 0 || hasFolderActions()}>
              <ContextMenuSeparator />
            </Show>
            <Show when={props.onMarkAllDone}>
              <ContextMenuItem
                disabled={!props.canMarkAllDone}
                icon={<MarkDone class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
                onSelect={menuItem(() => props.onMarkAllDone?.())}
              >
                {t('chat.threads.markAllDone')}
              </ContextMenuItem>
            </Show>
            <Show when={props.onArchiveAll}>
              <ContextMenuItem
                disabled={!props.canArchiveAll}
                icon={<Archive class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
                onSelect={menuItem(() => props.onArchiveAll?.())}
              >
                {t('chat.threads.archiveAll')}
              </ContextMenuItem>
            </Show>
          </Show>
          <Show when={canShare()}>
            <Show when={props.moveTargets.length > 0 || hasFolderActions() || hasBulkActions()}>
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
            <Show
              when={
                props.moveTargets.length > 0 || hasFolderActions() || hasBulkActions() || canShare()
              }
            >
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
          {props.children}
          {/* An empty project says so, and a click on that line starts its first session. */}
          <Show when={!props.hasContent && props.canCreateThread}>
            <button
              type="button"
              data-sidebar-new-row="true"
              data-sb-nodrag
              disabled={props.creatingProjectThread}
              onClick={() => props.onCreateThread(false)}
              title={t('chat.threads.newInProject', { project: props.projectName })}
              class="ura-sidebar-empty"
            >
              {t('chat.threads.noSessions')}
            </button>
          </Show>
        </div>
      </Collapse>
    </div>
  );
}
