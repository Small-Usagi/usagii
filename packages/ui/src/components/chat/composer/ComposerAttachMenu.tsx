import type { JSX } from '@solidjs/web';
import type { GithubKind, ThreadListItem } from '@usagii/shared';
import { createSignal, createUniqueId, For, Show } from 'solid-js';
import {
  CirclePlus,
  File,
  FileText,
  FolderTree,
  GitPullRequest,
  IssueDot,
  MessageSquare,
  Sparkles,
} from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { ComposerPopover } from './ComposerPopover';

/** What each trigger offers, by the words of its own menu. */
const TRIGGERS = [
  { prefix: '@', icon: FolderTree, label: 'composer.trigger.group.context' },
  { prefix: '$', icon: Sparkles, label: 'composer.trigger.group.skills' },
  { prefix: '#', icon: FileText, label: 'composer.trigger.group.snippets' },
] as const;

export interface ComposerAttachMenuProps {
  readonly otherSessions: readonly ThreadListItem[];
  readonly hasGitRepo: boolean;
  readonly activeRepoBranch: string;
  readonly onAttachFileClick: () => void | Promise<void>;
  readonly onAttachSession: (item: ThreadListItem) => void;
  /** Types `@`, `$` or `#` at the caret and opens what it lists. Left out where the box has no such menus. */
  readonly onInsertTrigger?: (prefix: '@' | '$' | '#') => void;
  /** Opens the window for pull requests and issues, with that kind first. */
  readonly onAttachGithub: (first: GithubKind) => void;
}

/**
 * Leading `+` composer menu for attaching files, referencing sessions, or linking PRs.
 *
 * @feature ComposerAttachMenu (composer toolbar menu)
 * @invariants
 * - One `+` pill (`.ura-cmp-pill`, `aria-haspopup="menu"`) opens a `<ComposerPopover role="menu" />`
 *   (portaled, `placement="up"`, `align="start"`) with two sections: Context (Attach file, Session
 *   with an inline sub-list of up to 6 other sessions, and one row each for `@` context and agents, `$` skills
 *   and `#` snippets) and Git (Pull Request on the active branch, Git Issue).
 * - Disabled rows use `aria-disabled="true"` plus a hint (`No other sessions`, `No repo`) and never act
 *   on click.
 * - Keyboard: opening focuses the first enabled row (ArrowUp on the trigger: the last);
 *   ArrowDown / ArrowUp move through enabled rows and wrap, Home / End jump to the ends, and
 *   Escape (or choosing a row) closes and returns focus to the `+` trigger. Rows are
 *   `tabindex="-1"`, as in `IconPillMenu`.
 * - Attach file only calls `onAttachFileClick`; `<Composer />` decides what a file becomes: a picked
 *   png / jpeg / webp / gif is an image part (as a paste makes) when its bytes can be read (the hidden
 *   `<input type="file">`, or `pickFile.readBytes` with the native picker: in the Tauri app the
 *   shell's `read_picked_file`, which reads only images its own `pick_attachment_file` dialog
 *   returned, once, up to 16 MiB), anything else a `file:` reference.
 * - The trigger rows type the prefix at the caret, so the composer's own menu opens; this menu does not query
 *   `MentionProviderRegistry` / `SlashCommandRegistry`.
 * @consumers `<Composer />` toolbar, `packages/ui/test/composer-triggers.test.tsx`,
 *   `packages/ui/test/chat-workspace.test.tsx`, `packages/ui/test/composer-responsive.test.tsx`
 */
export function ComposerAttachMenu(props: ComposerAttachMenuProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [open, setOpen] = createSignal(false);
  const [sessionListOpen, setSessionListOpen] = createSignal(false);
  const menuId = createUniqueId();
  let anchor: HTMLButtonElement | undefined;
  // Which row takes focus when the menu opens: the last for ArrowUp on the trigger, else the first.
  let initial: 'first' | 'last' = 'first';

  const closeAll = (): void => {
    setOpen(false);
    setSessionListOpen(false);
  };
  /** Closes after a row acted and puts focus back on the `+` trigger. */
  const closeToTrigger = (): void => {
    closeAll();
    anchor?.focus();
  };

  /** The rows keyboard focus moves through: every enabled menu item, in DOM order. */
  const enabledRows = (surface: HTMLElement): HTMLButtonElement[] =>
    Array.from(
      surface.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([aria-disabled="true"])'),
    );

  const moveFocus = (event: KeyboardEvent & { currentTarget: HTMLButtonElement }): void => {
    const surface = event.currentTarget.closest<HTMLElement>('[role="menu"]');
    if (!surface) return;
    const rows = enabledRows(surface);
    if (rows.length === 0) return;
    const index = rows.indexOf(event.currentTarget);
    const last = rows.length - 1;
    let next: number;
    switch (event.key) {
      case 'ArrowDown':
        next = index < 0 ? 0 : (index + 1) % rows.length;
        break;
      case 'ArrowUp':
        next = index > 0 ? index - 1 : last;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = last;
        break;
      default:
        return;
    }
    event.preventDefault();
    rows[next]?.focus();
  };

  return (
    <div class="ura-chat-composer-attach ura-cmp-anchor">
      <button
        ref={anchor}
        type="button"
        class="ura-cmp-pill ura-icon-pressable"
        aria-label={t('chat.composer.attachMenu')}
        title={t('chat.composer.attachMenu')}
        aria-haspopup="menu"
        aria-expanded={open() ? 'true' : 'false'}
        aria-controls={open() ? menuId : undefined}
        onClick={() => {
          initial = 'first';
          const next = !open();
          setOpen(next);
          if (!next) setSessionListOpen(false);
        }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          initial = event.key === 'ArrowUp' ? 'last' : 'first';
          if (open()) {
            const surface = anchor?.ownerDocument.getElementById(menuId);
            if (!surface) return;
            const rows = enabledRows(surface);
            (initial === 'last' ? rows.at(-1) : rows[0])?.focus();
          } else {
            setOpen(true);
          }
        }}
      >
        <CirclePlus class="ura-cmp-trigger-icon" aria-hidden="true" />
      </button>
      <ComposerPopover
        id={menuId}
        role="menu"
        label={t('chat.composer.attachMenu')}
        class="ura-cmp-menu"
        open={open()}
        onClose={closeAll}
        align="start"
        anchor={() => anchor}
        focusFirst={(surface) => {
          const rows = enabledRows(surface);
          (initial === 'last' ? rows.at(-1) : rows[0])?.focus();
        }}
      >
        <div class="ura-cmp-section" aria-hidden="true">
          {t('chat.composer.addSection.context')}
        </div>
        <button
          type="button"
          role="menuitem"
          tabindex={-1}
          class="ura-cmp-option ura-cmp-row-in"
          style={{ '--i': 0 }}
          onKeyDown={moveFocus}
          onClick={() => {
            closeToTrigger();
            void props.onAttachFileClick();
          }}
        >
          <File class="ura-cmp-option-icon" aria-hidden="true" />
          <span class="ura-cmp-option-label">{t('chat.composer.attachFile')}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          tabindex={-1}
          class="ura-cmp-option ura-cmp-row-in"
          style={{ '--i': 1 }}
          onKeyDown={moveFocus}
          aria-disabled={props.otherSessions.length === 0 ? 'true' : undefined}
          onClick={() => {
            if (props.otherSessions.length === 0) return;
            setSessionListOpen((prev) => !prev);
          }}
        >
          <MessageSquare class="ura-cmp-option-icon" aria-hidden="true" />
          <span class="ura-cmp-option-label">{t('chat.composer.attachSession')}</span>
          <Show when={props.otherSessions.length === 0}>
            <span class="ura-cmp-option-hint">{t('chat.composer.noOtherSessions')}</span>
          </Show>
        </button>
        <Show when={sessionListOpen() && props.otherSessions.length > 0}>
          <div class="ura-cmp-session-sublist">
            <For each={props.otherSessions.slice(0, 6)}>
              {(item) => (
                <button
                  type="button"
                  role="menuitem"
                  tabindex={-1}
                  class="ura-cmp-option ura-cmp-option-sub"
                  onKeyDown={moveFocus}
                  onClick={() => {
                    props.onAttachSession(item);
                    closeToTrigger();
                  }}
                >
                  <MessageSquare class="ura-cmp-option-icon" aria-hidden="true" />
                  <span class="ura-cmp-option-label truncate">{item.title}</span>
                </button>
              )}
            </For>
          </div>
        </Show>

        <For each={props.onInsertTrigger ? TRIGGERS : []}>
          {(row, index) => (
            <button
              type="button"
              role="menuitem"
              tabindex={-1}
              class="ura-cmp-option ura-cmp-row-in"
              style={{ '--i': 2 + index() }}
              onKeyDown={moveFocus}
              onClick={() => {
                closeAll();
                props.onInsertTrigger?.(row.prefix);
              }}
            >
              <row.icon class="ura-cmp-option-icon" aria-hidden="true" />
              <span class="ura-cmp-option-label">{t(row.label)}</span>
              <span class="ura-cmp-option-hint">{row.prefix}</span>
            </button>
          )}
        </For>

        <div class="ura-cmp-section ura-cmp-section-gap" aria-hidden="true">
          {t('chat.composer.addSection.git')}
        </div>
        <button
          type="button"
          role="menuitem"
          tabindex={-1}
          class="ura-cmp-option ura-cmp-row-in"
          style={{ '--i': 5 }}
          onKeyDown={moveFocus}
          aria-disabled={!props.hasGitRepo ? 'true' : undefined}
          onClick={() => {
            if (!props.hasGitRepo) return;
            closeToTrigger();
            props.onAttachGithub('pr');
          }}
        >
          <GitPullRequest class="ura-cmp-option-icon" aria-hidden="true" />
          <span class="ura-cmp-option-label">{t('chat.composer.attachPr')}</span>
          <span class="ura-cmp-option-hint">
            {props.hasGitRepo ? props.activeRepoBranch : t('chat.composer.noRepo')}
          </span>
        </button>
        <button
          type="button"
          role="menuitem"
          tabindex={-1}
          class="ura-cmp-option ura-cmp-row-in"
          style={{ '--i': 6 }}
          onKeyDown={moveFocus}
          aria-disabled={!props.hasGitRepo ? 'true' : undefined}
          onClick={() => {
            if (!props.hasGitRepo) return;
            closeToTrigger();
            props.onAttachGithub('issue');
          }}
        >
          <IssueDot class="ura-cmp-option-icon" aria-hidden="true" />
          <span class="ura-cmp-option-label">{t('chat.composer.attachIssue')}</span>
          <Show when={!props.hasGitRepo}>
            <span class="ura-cmp-option-hint">{t('chat.composer.noRepo')}</span>
          </Show>
        </button>
      </ComposerPopover>
    </div>
  );
}
