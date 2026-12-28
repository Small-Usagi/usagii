import type { JSX } from '@solidjs/web';
import type { GitWorktreeInfo } from '@usagii/shared';
import { createMemo, createSignal, For, Show } from 'solid-js';
import { Input } from '../primitives';
import { CommandGroup, CommandItem, CommandPopover } from '../primitives/command';
import { ActionRow } from '../primitives/controls/ActionRow';
import { IconButton } from '../primitives/controls/IconButton';
import { Check, GitBranch, GitWorktree, Plus } from '../primitives/icon';
import { usePrimitiveTranslate } from '../primitives/shared';

export interface GitBranchPickerProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly anchorEl: () => HTMLElement | undefined;
  readonly current: string;
  /** Last used first; the current branch when nothing was switched yet. */
  readonly recent: readonly string[];
  readonly branches: readonly string[];
  /** Every checkout of the repo. Git allows a branch in one folder only, so another folder's branch opens that folder. */
  readonly worktrees: readonly GitWorktreeInfo[];
  readonly activePath: string | null;
  readonly onCheckout: (branch: string) => void;
  readonly onOpenWorktree: (path: string) => void;
  readonly onCreate: (branch: string) => void;
}

const samePath = (a: string, b: string) => {
  const flat = (path: string) =>
    path
      .replace(/[\\/]+/g, '/')
      .replace(/\/$/, '')
      .toLowerCase();
  return flat(a) === flat(b);
};
const folderOf = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/** Switches the branch, opens a branch's other folder, or makes a new branch. */
export function GitBranchPicker(props: GitBranchPickerProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const elsewhere = createMemo(() =>
    props.worktrees.filter(
      (tree) =>
        !(props.activePath !== null && samePath(tree.path, props.activePath)) &&
        tree.branch !== props.current,
    ),
  );
  const away = createMemo(() => new Set(elsewhere().map((tree) => tree.branch)));
  const recent = createMemo(() => props.recent.filter((branch) => !away().has(branch)));
  const local = createMemo(() =>
    props.branches.filter((branch) => !away().has(branch) && !recent().includes(branch)),
  );
  const row = (branch: string) => (
    <CommandItem
      id={`branch:${branch}`}
      value={branch}
      checked={branch === props.current}
      onSelect={() => props.onCheckout(branch)}
    >
      <GitBranch class="stroke-icon w-3.5 h-3.5 text-fg-muted shrink-0" aria-hidden="true" />
      <span class="flex-1 min-w-0 truncate" title={branch}>
        {branch}
      </span>
      <Show when={branch === props.current}>
        <Check class="stroke-icon w-3.5 h-3.5 text-accent-fg shrink-0" aria-hidden="true" />
      </Show>
    </CommandItem>
  );

  return (
    <CommandPopover
      open={props.open}
      onClose={props.onClose}
      anchorEl={props.anchorEl}
      align="start"
      label={t('git.branch.switch')}
      searchLabel={t('git.branch.searchLabel')}
      placeholder={t('git.branch.searchPlaceholder')}
      emptyText={t('git.branch.none')}
      footer={<NewBranch onCreate={props.onCreate} />}
    >
      <Show when={recent().length > 0}>
        <CommandGroup heading={t('git.branch.recent')}>
          <For each={recent()}>{row}</For>
        </CommandGroup>
      </Show>
      <Show when={elsewhere().length > 0}>
        <CommandGroup heading={t('git.branch.elsewhere')}>
          <For each={elsewhere()}>
            {(tree) => {
              const label = () => tree.branch || folderOf(tree.path);
              return (
                <CommandItem
                  id={`worktree:${tree.path}`}
                  value={label()}
                  keywords={[tree.path]}
                  onSelect={() => props.onOpenWorktree(tree.path)}
                >
                  <GitWorktree
                    class="stroke-icon w-3.5 h-3.5 text-fg-muted shrink-0"
                    aria-hidden="true"
                  />
                  <span class="flex-1 min-w-0 truncate" title={tree.path}>
                    {label()}
                  </span>
                </CommandItem>
              );
            }}
          </For>
        </CommandGroup>
      </Show>
      <Show when={local().length > 0}>
        <CommandGroup heading={t('git.branch.local')}>
          <For each={local()}>{row}</For>
        </CommandGroup>
      </Show>
    </CommandPopover>
  );
}

function NewBranch(props: { readonly onCreate: (branch: string) => void }): JSX.Element {
  const t = usePrimitiveTranslate();
  const [naming, setNaming] = createSignal(false);
  const [name, setName] = createSignal('');
  const create = () => {
    const trimmed = name().trim();
    if (!trimmed) return;
    setNaming(false);
    setName('');
    props.onCreate(trimmed);
  };
  return (
    <Show
      when={naming()}
      fallback={
        <ActionRow onClick={() => setNaming(true)}>
          <Plus class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          {t('git.branch.new')}
        </ActionRow>
      }
    >
      <form
        class="flex items-center gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          create();
        }}
      >
        <div class="flex-1 min-w-0">
          <Input
            id="git-new-branch-input"
            label={t('git.branch.newNameLabel')}
            hideLabel
            value={name()}
            placeholder="feat/my-branch"
            onInput={setName}
            inputRef={(el) => queueMicrotask(() => el.focus())}
          />
        </div>
        <IconButton
          ariaLabel={t('git.branch.create')}
          size="sm"
          variant="primary"
          disabled={!name().trim()}
          icon={<Check class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
          onClick={create}
        />
      </form>
    </Show>
  );
}
