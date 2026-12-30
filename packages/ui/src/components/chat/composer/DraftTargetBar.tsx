import type { JSX } from '@solidjs/web';
import { createSignal, For, Show } from 'solid-js';
import type { ChatSession } from '../../../lib/chat-session';
import type { DraftTarget } from '../../../lib/draft-target';
import type { DirectoryPickerFn } from '../../../lib/file-picker';
import { focusField } from '../../../lib/focus-field';
import type { WorkspaceSession } from '../../../lib/workspace-session';
import { Button } from '../../../primitives/controls/Button';
import {
  AiChat,
  ChevronDown,
  FolderPlus,
  GitBranch,
  GitWorktree,
  Laptop,
  Plus,
} from '../../../primitives/icon';
import { ContextMenu, ContextMenuGroup, ContextMenuItem } from '../../../primitives/overlay';
import { UNIVERSAL_BARE_INPUT_CLASS, usePrimitiveTranslate } from '../../../primitives/shared';
import { ProjectMark } from '../ProjectMark';
import { AddProjectPopover } from '../sidebar/AddProjectPopover';

export interface DraftTargetBarProps {
  readonly session: ChatSession;
  readonly workspaceSession: WorkspaceSession;
  readonly target: DraftTarget;
  readonly pickDirectory?: DirectoryPickerFn;
  readonly onImportAgents?: () => void;
  /** Reports a failed action (a branch that could not be created). */
  readonly onError?: (message: string) => void;
}

const CHIP_ICON = 'stroke-icon w-3.5 h-3.5 shrink-0';

/**
 * The row under the composer on a blank new-session draft: where its first turn will run.
 * `[Project ▾] | [Branch ▾] | [Local / New worktree]`; Workspace (no project) hides the last two.
 * - Picking a project carries the typed draft over (`retargetNewSession`) and moves the side panels
 *   (Git, explorer, Inspector) to that project's folder; New project… reuses the sidebar's flow.
 * - The branch menu lists the project's branches (current marked); New branch… names one inline
 *   (Enter creates it and switches the project folder to it, Escape cancels).
 * - The picks are applied when the first message is sent (see `AppShell` `onNewSessionThreadCreated`).
 */
export function DraftTargetBar(props: DraftTargetBarProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [menu, setMenu] = createSignal<'project' | 'branch' | null>(null);
  const [addOpen, setAddOpen] = createSignal(false);
  const [addingProject, setAddingProject] = createSignal(false);
  const [naming, setNaming] = createSignal(false);
  const [branchDraft, setBranchDraft] = createSignal('');
  let projectEl: HTMLButtonElement | undefined;
  let branchEl: HTMLButtonElement | undefined;
  let projectIdsBeforeAdd = new Set<string>();

  const projectId = (): string | null => props.session.newSessionProjectId?.() ?? null;
  const project = () =>
    props.workspaceSession.projects().find((p) => p.projectId === projectId()) ?? null;
  const currentBranch = (): string | null => props.workspaceSession.gitStatus()?.branch ?? null;
  const shownBranch = (): string | null => props.target.branch() ?? currentBranch();
  const branches = (): readonly string[] => {
    const list = props.workspaceSession.branches();
    const current = currentBranch();
    return current && !list.includes(current) ? [current, ...list] : list;
  };

  const pickProject = (id: string | null): void => {
    setMenu(null);
    props.session.retargetNewSession?.(id);
    if (id === null) return;
    const rec = props.workspaceSession.projects().find((p) => p.projectId === id);
    const following =
      props.workspaceSession.activeProjectId() === id &&
      props.workspaceSession.activeWorktreePath() === rec?.rootPath;
    if (rec && !following) void props.workspaceSession.selectProject(id, rec.rootPath);
  };

  const openBranchMenu = (): void => {
    void props.workspaceSession.loadBranches();
    setMenu((prev) => (prev === 'branch' ? null : 'branch'));
  };

  const pickBranch = (branch: string): void => {
    setMenu(null);
    props.target.setBranch(branch === currentBranch() ? null : branch);
  };

  const finishNaming = async (commit: boolean): Promise<void> => {
    const name = branchDraft().trim();
    setNaming(false);
    setBranchDraft('');
    if (!commit || !name) return;
    // git switch -c: the project folder moves to the new branch, so it becomes the current one.
    if (await props.workspaceSession.createBranch(name)) {
      props.target.setBranch(null);
      void props.workspaceSession.loadBranches();
    } else {
      props.onError?.(t('chat.draftTarget.branchFailed'));
    }
  };

  const openAddProject = (): void => {
    setMenu(null);
    projectIdsBeforeAdd = new Set(props.workspaceSession.projects().map((p) => p.projectId));
    setAddOpen(true);
  };

  const closeAddProject = (): void => {
    setAddOpen(false);
    // A project the flow just added becomes the draft's project.
    const added = props.workspaceSession
      .projects()
      .find((p) => !projectIdsBeforeAdd.has(p.projectId));
    if (added) pickProject(added.projectId);
  };

  return (
    <div class="ura-draft-target" role="toolbar" aria-label={t('chat.draftTarget.label')}>
      <Button
        ref={(el) => {
          projectEl = el;
        }}
        variant="ghost"
        size="xs"
        class="ura-draft-target-chip"
        ariaHasPopup="menu"
        ariaExpanded={menu() === 'project'}
        disabled={addingProject()}
        onClick={() => setMenu((prev) => (prev === 'project' ? null : 'project'))}
        leadingIcon={
          projectId() === null ? (
            <AiChat class={CHIP_ICON} aria-hidden="true" />
          ) : (
            <ProjectMark root={project()?.rootPath} class="w-3.5 h-3.5" />
          )
        }
        trailingIcon={<ChevronDown class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />}
      >
        <span class="truncate">{project()?.name ?? t('chat.threads.chatGroup')}</span>
      </Button>
      <ContextMenu
        open={menu() === 'project'}
        onClose={() => setMenu(null)}
        ariaLabel={t('chat.draftTarget.project')}
        placement="up"
        align="start"
        anchorEl={() => projectEl}
        footer={
          <ContextMenuItem
            icon={<FolderPlus class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
            onSelect={openAddProject}
          >
            {t('chat.draftTarget.newProject')}
          </ContextMenuItem>
        }
      >
        <ContextMenuGroup heading={t('chat.draftTarget.project')}>
          <ContextMenuItem
            kind="radio"
            checked={projectId() === null}
            icon={<AiChat class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
            hint={t('chat.draftTarget.workspaceHint')}
            onSelect={() => pickProject(null)}
          >
            {t('chat.threads.chatGroup')}
          </ContextMenuItem>
          <For each={props.workspaceSession.projects()}>
            {(rec) => (
              <ContextMenuItem
                kind="radio"
                checked={projectId() === rec.projectId}
                icon={<ProjectMark root={rec.rootPath} class="w-4 h-4" />}
                onSelect={() => pickProject(rec.projectId)}
              >
                {rec.name}
              </ContextMenuItem>
            )}
          </For>
        </ContextMenuGroup>
      </ContextMenu>
      <AddProjectPopover
        open={addOpen()}
        anchorEl={() => projectEl}
        workspaceSession={props.workspaceSession}
        pickDirectory={props.pickDirectory}
        activeProjectId={projectId()}
        hasCreateProjectThread={false}
        onCreateWorktree={() => {}}
        onImportAgents={props.onImportAgents}
        onBusyChange={setAddingProject}
        onClose={closeAddProject}
      />

      <Show when={projectId() !== null}>
        <span class="ura-draft-target-sep" aria-hidden="true" />
        <Show
          when={!naming()}
          fallback={
            <span class="ura-draft-target-field">
              <Plus class={CHIP_ICON} aria-hidden="true" />
              <input
                type="text"
                ref={focusField}
                aria-label={t('chat.draftTarget.newBranchPlaceholder')}
                placeholder={t('chat.draftTarget.newBranchPlaceholder')}
                value={branchDraft()}
                onInput={(ev) => setBranchDraft(ev.currentTarget.value)}
                onBlur={() => void finishNaming(false)}
                onKeyDown={(ev) => {
                  if (ev.isComposing) return;
                  if (ev.key === 'Enter') {
                    ev.preventDefault();
                    void finishNaming(true);
                  } else if (ev.key === 'Escape') {
                    ev.preventDefault();
                    void finishNaming(false);
                  }
                }}
                class={`${UNIVERSAL_BARE_INPUT_CLASS} font-code`}
              />
            </span>
          }
        >
          <Button
            ref={(el) => {
              branchEl = el;
            }}
            variant="ghost"
            size="xs"
            class="ura-draft-target-chip"
            ariaHasPopup="menu"
            ariaExpanded={menu() === 'branch'}
            onClick={openBranchMenu}
            leadingIcon={<GitBranch class={CHIP_ICON} aria-hidden="true" />}
            trailingIcon={<ChevronDown class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />}
          >
            <span class="truncate font-code">{shownBranch() ?? t('chat.draftTarget.branch')}</span>
          </Button>
        </Show>
        <ContextMenu
          open={menu() === 'branch'}
          onClose={() => setMenu(null)}
          ariaLabel={t('chat.draftTarget.branch')}
          placement="up"
          align="start"
          anchorEl={() => branchEl}
          footer={
            <ContextMenuItem
              icon={<Plus class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
              onSelect={() => {
                setMenu(null);
                setNaming(true);
              }}
            >
              {t('chat.draftTarget.newBranch')}
            </ContextMenuItem>
          }
        >
          <ContextMenuGroup heading={t('chat.draftTarget.branch')}>
            <For each={branches()}>
              {(branch) => (
                <ContextMenuItem
                  kind="radio"
                  checked={shownBranch() === branch}
                  icon={<GitBranch class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
                  hint={branch === currentBranch() ? t('chat.draftTarget.current') : undefined}
                  onSelect={() => pickBranch(branch)}
                >
                  {branch}
                </ContextMenuItem>
              )}
            </For>
          </ContextMenuGroup>
        </ContextMenu>

        <span class="ura-draft-target-sep" aria-hidden="true" />
        <Button
          variant="ghost"
          size="xs"
          class="ura-draft-target-chip"
          dataTooltip={t('chat.draftTarget.modeHint')}
          ariaPressed={props.target.mode() === 'worktree'}
          onClick={() =>
            props.target.setMode(props.target.mode() === 'worktree' ? 'local' : 'worktree')
          }
          leadingIcon={
            props.target.mode() === 'worktree' ? (
              <GitWorktree class={CHIP_ICON} aria-hidden="true" />
            ) : (
              <Laptop class={CHIP_ICON} aria-hidden="true" />
            )
          }
        >
          {props.target.mode() === 'worktree'
            ? t('chat.draftTarget.worktree')
            : t('chat.draftTarget.local')}
        </Button>
      </Show>
    </div>
  );
}
