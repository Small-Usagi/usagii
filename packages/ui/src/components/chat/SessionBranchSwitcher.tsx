import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, For, Show } from 'solid-js';
import { focusField } from '../../lib/focus-field';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { ChevronDown, GitBranch, Plus } from '../../primitives/icon';
import { ContextMenu, ContextMenuGroup, ContextMenuItem } from '../../primitives/overlay';
import {
  spawnToast,
  UNIVERSAL_BARE_INPUT_CLASS,
  usePrimitiveTranslate,
} from '../../primitives/shared';

const MENU_ICON = 'stroke-icon w-4 h-4 shrink-0';

/**
 * Branch name in the session heading: opens the branch menu, where another branch is checked out or
 * a new one is named. It acts on the workspace's active checkout, so mount it only while that is the
 * open chat's own.
 */
export function SessionBranchSwitcher(props: {
  readonly workspaceSession?: WorkspaceSession;
  /** The open chat; another one closes the menu and drops a half-typed branch name. */
  readonly threadId: string | null;
  /** The checked-out branch, or the short commit of a detached checkout. */
  readonly label: string;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [branchMenuOpen, setBranchMenuOpen] = createSignal(false);
  const [namingBranch, setNamingBranch] = createSignal(false);
  const [branchDraft, setBranchDraft] = createSignal('');
  let branchBtnEl: HTMLButtonElement | undefined;

  createEffect(
    () => props.threadId,
    () => {
      setBranchMenuOpen(false);
      setNamingBranch(false);
      setBranchDraft('');
    },
  );

  const currentBranch = (): string | null => props.workspaceSession?.gitStatus()?.branch ?? null;

  const branches = (): readonly string[] => {
    const list = props.workspaceSession?.branches() ?? [];
    const current = currentBranch();
    return current && !list.includes(current) ? [current, ...list] : list;
  };

  const openBranchMenu = (): void => {
    if (!props.workspaceSession) return;
    void props.workspaceSession.loadBranches();
    setBranchMenuOpen((prev) => !prev);
  };

  const handleBranchCheckout = (branch: string): void => {
    setBranchMenuOpen(false);
    if (!props.workspaceSession || branch === currentBranch()) return;
    void props.workspaceSession.checkoutBranch(branch).then((ok) => {
      if (ok) {
        spawnToast('info', t('git.toast.switchedBranch', { branch }));
      } else {
        spawnToast('error', t('chat.draftTarget.checkoutFailed', { branch }));
      }
    });
  };

  const finishNamingBranch = async (commit: boolean): Promise<void> => {
    if (!namingBranch()) return;
    const name = branchDraft().trim();
    setNamingBranch(false);
    setBranchDraft('');
    if (!commit || !name || !props.workspaceSession) return;
    if (await props.workspaceSession.createBranch(name)) {
      spawnToast('info', t('git.toast.createdBranch', { branch: name }));
    } else {
      spawnToast('error', t('chat.draftTarget.branchFailed'));
    }
  };

  return (
    <>
      <div class="ura-session-heading-branch-wrap">
        <Show
          when={!namingBranch()}
          fallback={
            <span class="ura-session-heading-branch-field">
              <Plus class="stroke-icon w-3 h-3 shrink-0 text-fg-muted" aria-hidden="true" />
              <input
                type="text"
                ref={focusField}
                data-session-new-branch-input="true"
                aria-label={t('chat.draftTarget.newBranchPlaceholder')}
                placeholder={t('chat.draftTarget.newBranchPlaceholder')}
                value={branchDraft()}
                onInput={(ev) => setBranchDraft(ev.currentTarget.value)}
                onBlur={() => void finishNamingBranch(false)}
                onKeyDown={(ev) => {
                  if (ev.isComposing) return;
                  if (ev.key === 'Enter') {
                    ev.preventDefault();
                    void finishNamingBranch(true);
                  } else if (ev.key === 'Escape') {
                    ev.preventDefault();
                    void finishNamingBranch(false);
                  }
                }}
                class={UNIVERSAL_BARE_INPUT_CLASS}
              />
            </span>
          }
        >
          <button
            ref={(el) => {
              branchBtnEl = el;
            }}
            type="button"
            data-session-branch-btn="true"
            aria-label={t('git.branch.switch')}
            aria-haspopup="menu"
            aria-expanded={branchMenuOpen() ? 'true' : 'false'}
            data-tooltip={t('git.branch.switch')}
            onClick={openBranchMenu}
            class="ura-session-heading-branch-btn"
          >
            <span class="truncate">{props.label}</span>
            <ChevronDown
              class="stroke-icon w-3 h-3 shrink-0 ura-session-heading-branch-chevron"
              aria-hidden="true"
            />
          </button>
        </Show>
      </div>

      <ContextMenu
        open={branchMenuOpen()}
        onClose={() => setBranchMenuOpen(false)}
        ariaLabel={t('git.branch.switch')}
        placement="down"
        align="start"
        anchorEl={() => branchBtnEl}
        footer={
          <ContextMenuItem
            icon={<Plus class={MENU_ICON} aria-hidden="true" />}
            onSelect={() => {
              setBranchMenuOpen(false);
              setNamingBranch(true);
            }}
          >
            {t('chat.draftTarget.newBranch')}
          </ContextMenuItem>
        }
      >
        <ContextMenuGroup heading={t('git.branch.switch')}>
          <For each={branches()}>
            {(branch) => (
              <ContextMenuItem
                kind="radio"
                checked={branch === currentBranch()}
                icon={<GitBranch class={MENU_ICON} aria-hidden="true" />}
                hint={branch === currentBranch() ? t('chat.draftTarget.current') : undefined}
                onSelect={() => handleBranchCheckout(branch)}
              >
                {branch}
              </ContextMenuItem>
            )}
          </For>
        </ContextMenuGroup>
      </ContextMenu>
    </>
  );
}
