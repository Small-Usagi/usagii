import type { JSX } from '@solidjs/web';
import { createSignal, Show } from 'solid-js';
import type { DirectoryPickerFn } from '../../../lib/file-picker';
import type { WorkspaceSession } from '../../../lib/workspace-session';
import { Button } from '../../../primitives/controls/Button';
import { Input } from '../../../primitives/controls/Input';
import { ChatDownload, Folder, GitBranch, Plus } from '../../../primitives/icon';
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuSeparator,
  GlassPopover,
} from '../../../primitives/overlay';
import { spawnToast, usePrimitiveTranslate } from '../../../primitives/shared';

export interface AddProjectPopoverProps {
  readonly open: boolean;
  readonly anchorEl: () => HTMLElement | undefined;
  readonly workspaceSession?: WorkspaceSession;
  readonly pickDirectory?: DirectoryPickerFn;
  readonly activeProjectId: string | null;
  readonly hasCreateProjectThread: boolean;
  readonly creatingProjectThread?: boolean;
  readonly onCreateWorktree: (projectId: string) => void;
  /** Adds a last row that opens the window for chats of other agents. */
  readonly onImportAgents?: () => void;
  readonly onBusyChange: (busy: boolean) => void;
  readonly onClose: () => void;
}

/** Origin-blooming popover for spawning a worktree thread or adding a local/cloned/blank project. */
export function AddProjectPopover(props: AddProjectPopoverProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [mode, setMode] = createSignal<'menu' | 'git' | 'blank' | 'local'>('menu');
  const [inputPath, setInputPath] = createSignal('');
  const [inputName, setInputName] = createSignal('');
  const [inputUrl, setInputUrl] = createSignal('');
  const [adding, setAdding] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const setBusy = (next: boolean): void => {
    setAdding(next);
    props.onBusyChange(next);
  };

  const closeReset = (): void => {
    if (adding()) return;
    setError(null);
    setMode('menu');
    props.onClose();
  };

  const handleImportLocalProject = async (): Promise<void> => {
    if (props.pickDirectory) {
      const workspace = props.workspaceSession;
      if (!workspace || adding()) return;
      props.onClose();
      setBusy(true);
      try {
        const picked = await props.pickDirectory(t('chat.threads.addProject.local'));
        if (picked && !(await workspace.importProject(picked))) {
          spawnToast('error', t('chat.threads.addProject.failed'));
        }
      } catch {
        spawnToast('error', t('chat.threads.addProject.failed'));
      } finally {
        setBusy(false);
      }
      return;
    }
    setError(null);
    setMode('local');
  };

  const submitForm = async (): Promise<void> => {
    const workspace = props.workspaceSession;
    const currentMode = mode();
    const rootPath = inputPath().trim();
    const name = inputName().trim() || undefined;
    const url = inputUrl().trim();
    if (!workspace || currentMode === 'menu' || !rootPath || adding()) return;
    if (currentMode === 'git' && !/^(?:https|ssh):\/\//.test(url)) {
      setError(t('chat.threads.addProject.invalidUrl'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const ok =
        currentMode === 'local'
          ? await workspace.importProject(rootPath)
          : await workspace.createProject(
              currentMode === 'git'
                ? { mode: 'clone', rootPath, url }
                : { mode: 'blank', rootPath, name },
            );
      if (!ok) {
        const code = workspace.errorCode();
        const keys = {
          destination_exists: 'chat.threads.addProject.destinationExists',
          destination_unavailable: 'chat.threads.addProject.destinationUnavailable',
          invalid_clone_url: 'chat.threads.addProject.invalidUrl',
          invalid_worktree: 'chat.threads.addProject.invalidPath',
        } as const;
        const key = Object.entries(keys).find(([errorCode]) => errorCode === code)?.[1];
        setError(t(key ?? 'chat.threads.addProject.failed'));
        return;
      }
      setInputPath('');
      setInputName('');
      setInputUrl('');
      setMode('menu');
      props.onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <ContextMenu
        open={props.open && mode() === 'menu'}
        onClose={closeReset}
        ariaLabel={t('chat.threads.addProject')}
        placement="down"
        align="start"
        anchorEl={props.anchorEl}
      >
        <Show when={props.hasCreateProjectThread}>
          <ContextMenuItem
            disabled={!props.activeProjectId || props.creatingProjectThread}
            icon={<GitBranch class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
            onSelect={() => {
              const projectId = props.activeProjectId;
              if (projectId) {
                props.onClose();
                props.onCreateWorktree(projectId);
              }
            }}
          >
            {t('chat.threads.newWorktree')}
          </ContextMenuItem>
          <Show when={props.workspaceSession}>
            <ContextMenuSeparator />
          </Show>
        </Show>
        <Show when={props.workspaceSession}>
          <ContextMenuItem
            icon={<Folder class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
            description={t('chat.threads.addProject.localDesc')}
            onSelect={() => {
              void handleImportLocalProject();
            }}
          >
            {t('chat.threads.addProject.local')}
          </ContextMenuItem>
          <ContextMenuItem
            icon={<GitBranch class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
            description={t('chat.threads.addProject.gitDesc')}
            onSelect={() => {
              setError(null);
              setMode('git');
            }}
          >
            {t('chat.threads.addProject.git')}
          </ContextMenuItem>
          <ContextMenuItem
            icon={<Plus class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
            description={t('chat.threads.addProject.blankDesc')}
            onSelect={() => {
              setError(null);
              setMode('blank');
            }}
          >
            {t('chat.threads.addProject.blank')}
          </ContextMenuItem>
          <Show when={props.onImportAgents}>
            {(openImport) => (
              <>
                <ContextMenuSeparator />
                <ContextMenuItem
                  icon={<ChatDownload class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
                  description={t('import.menuDesc')}
                  onSelect={() => {
                    props.onClose();
                    openImport()();
                  }}
                >
                  {t('import.menu')}
                </ContextMenuItem>
              </>
            )}
          </Show>
        </Show>
      </ContextMenu>
      <GlassPopover
        open={props.open && mode() !== 'menu'}
        onClose={closeReset}
        role="dialog"
        ariaLabel={t('chat.threads.addProject')}
        placement="down"
        align="start"
        shadow
        originBloom
        anchorEl={props.anchorEl}
        class="ura-add-project-popover p-1 flex flex-col gap-1"
      >
        <form
          aria-busy={adding() ? 'true' : 'false'}
          class="flex flex-col gap-2 p-1"
          onSubmit={(event) => {
            event.preventDefault();
            void submitForm();
          }}
        >
          <Show when={mode() === 'git'}>
            <Input
              label={t('chat.threads.addProject.git')}
              value={inputUrl()}
              onInput={setInputUrl}
              placeholder={t('chat.threads.addProject.urlPlaceholder')}
              disabled={adding()}
              required
              spellcheck={false}
            />
          </Show>
          <Show when={mode() === 'blank'}>
            <Input
              label={t('chat.threads.addProject.namePlaceholder')}
              value={inputName()}
              onInput={setInputName}
              placeholder={t('chat.threads.addProject.namePlaceholder')}
              disabled={adding()}
            />
          </Show>
          <Input
            label={t(
              mode() === 'local'
                ? 'chat.threads.addProject.pathPlaceholder'
                : 'chat.threads.addProject.destination',
            )}
            value={inputPath()}
            onInput={setInputPath}
            placeholder={t('chat.threads.addProject.pathPlaceholder')}
            disabled={adding()}
            required
          />
          <Show when={error()}>
            <p role="alert" class="m-0 text-caption text-fg-primary">
              {error()}
            </p>
          </Show>
          <div class="flex items-center justify-end gap-2">
            <Button
              size="xs"
              variant="ghost"
              disabled={adding()}
              onClick={() => {
                setError(null);
                setMode('menu');
              }}
            >
              {t('chat.threads.removalCancel')}
            </Button>
            <Button
              type="submit"
              size="xs"
              variant="primary"
              disabled={adding() || !inputPath().trim() || (mode() === 'git' && !inputUrl().trim())}
            >
              {t(adding() ? 'chat.threads.addProject.pending' : 'chat.threads.addProject.confirm')}
            </Button>
          </div>
        </form>
      </GlassPopover>
    </>
  );
}
