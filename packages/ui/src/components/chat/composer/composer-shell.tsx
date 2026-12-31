import type { JSX } from '@solidjs/web';
import { TERMINAL_PROFILE_IDS } from '@usagii/shared';
import { type Accessor, createEffect, createMemo, Show } from 'solid-js';
import {
  draftShellCommand,
  type ShellRefusal,
  shellRefusal,
} from '../../../features/composer/shell-draft';
import { type OrderedDraftState, removePart } from '../../../lib/ordered-draft';
import { type ShellTarget, shellTarget } from '../../../lib/shell-line';
import { InlineAlert } from '../../../primitives/controls';
import { Button } from '../../../primitives/controls/Button';
import { Terminal } from '../../../primitives/icon';
import {
  type PrimitiveTranslateFn,
  spawnToast,
  usePrimitiveTranslate,
} from '../../../primitives/shared';

/** "PowerShell 7", or "New terminal" while there is none. */
function terminalName(t: PrimitiveTranslateFn, target: ShellTarget | null): string {
  if (!target || target.isNew) return t('chat.composer.shellTarget.new');
  const known = TERMINAL_PROFILE_IDS.find((id) => id === target.profile);
  return known
    ? t(`terminal.profile.${known}`)
    : (target.profile ?? t('chat.composer.shellTarget.open'));
}

/**
 * The composer while its draft is a `!cmd`: where the line goes, and the file name that stops it.
 *
 * - The draft runs through `run`, unless a file name in it is refused: then Enter and the run button go to the
 *   button that removes the file, so a second Enter removes it. The rest of the line stays.
 */
export function createComposerShell(options: {
  readonly draft: Accessor<OrderedDraftState>;
  readonly update: (updater: (prev: OrderedDraftState) => OrderedDraftState) => void;
  readonly focusMessage: () => void;
  readonly run: (onLost: (command: string) => void) => boolean;
  /** Closes what the composer hides while the draft is a `!cmd`. */
  readonly closeMenus: () => void;
}) {
  const t = usePrimitiveTranslate();
  const active = createMemo(() => draftShellCommand(options.draft()) !== null);
  const target = createMemo(() => (active() ? shellTarget() : null));
  const refusal = createMemo<ShellRefusal | null>(() =>
    active() ? shellRefusal(options.draft(), target()?.family ?? null) : null,
  );
  let alert: HTMLElement | undefined;
  createEffect(active, (on) => {
    if (on) options.closeMenus();
  });
  // The draft holds other words by now, so nothing in the composer would say it.
  const lost = (command: string): void => {
    const short = command.length > 80 ? `${command.slice(0, 80)}…` : command;
    spawnToast('error', t('chat.composer.shellNotRun', { command: short }));
  };
  return {
    active,
    target,
    refusal,
    alertRef: (el: HTMLElement): void => {
      alert = el;
    },
    /** Runs the draft's `!cmd`. True when it was one, also when it had to stop. */
    run(): boolean {
      if (!refusal()) return options.run(lost);
      alert?.querySelector('button')?.focus();
      return true;
    },
    removeRefused(): void {
      const refused = refusal();
      if (!refused) return;
      options.update((prev) => removePart(prev, refused.partId));
      options.focusMessage();
    },
  };
}

export type ComposerShell = ReturnType<typeof createComposerShell>;

/**
 * @feature ComposerShellAlert
 * @invariants Docked on the composer's top edge while a file name keeps a `!cmd` from running, before Enter is pressed.
 * Says what the shell would do with the name, and offers one way out: removing the file.
 * @consumers `<Composer />`
 */
export function ComposerShellAlert(props: { readonly shell: ComposerShell }): JSX.Element {
  const t = usePrimitiveTranslate();
  const message = (refusal: ShellRefusal): string =>
    t(`chat.composer.shellRefused.${refusal.reason}`, {
      shell: terminalName(t, props.shell.target()),
      sign: refusal.sign ?? '',
    });
  return (
    <Show when={props.shell.refusal()}>
      {(refusal) => (
        <div class="ura-chat-column ura-chat-composer-dock" ref={props.shell.alertRef}>
          <InlineAlert
            tone="warning"
            variant="docked"
            message={message(refusal())}
            action={
              <Button
                variant="secondary"
                size="sm"
                onClick={() => props.shell.removeRefused()}
                onKeyDown={(event) => {
                  // The Enter that came here may still be held down.
                  if (event.repeat) event.preventDefault();
                }}
              >
                {t('chat.composer.shellRemoveFile')}
              </Button>
            }
          />
        </div>
      )}
    </Show>
  );
}

/**
 * Which terminal takes the line, and the project it was opened in, where the model pill is for a message. A `cd` since
 * then isn't known, so the folder is never called the one the line runs in.
 */
export function ComposerShellTarget(props: { readonly target: ShellTarget | null }): JSX.Element {
  const t = usePrimitiveTranslate();
  const terminal = (): string => terminalName(t, props.target);
  const project = (): string =>
    (props.target?.cwd ?? '').split(/[\\/]/).filter(Boolean).at(-1) ?? '';
  const label = (): string =>
    project()
      ? t('chat.composer.shellTarget.labelIn', { terminal: terminal(), project: project() })
      : t('chat.composer.shellTarget.label', { terminal: terminal() });
  return (
    <span
      class="ura-cmp-shell-target"
      role="status"
      aria-label={label()}
      data-tooltip={
        props.target?.cwd
          ? t('chat.composer.shellTarget.opensIn', { path: props.target.cwd })
          : undefined
      }
    >
      <Terminal class="stroke-icon w-4 h-4" aria-hidden="true" />
      <span class="ura-cmp-shell-terminal">{terminal()}</span>
      <Show when={project()}>{(name) => <span class="ura-cmp-shell-project">{name()}</span>}</Show>
    </span>
  );
}
