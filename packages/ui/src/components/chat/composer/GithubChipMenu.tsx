import type { JSX } from '@solidjs/web';
import type { GithubExtra } from '@usagii/shared';
import { createSignal, For, onCleanup, Show, useContext } from 'solid-js';
import { AppRpcContext } from '../../../lib/app-rpc';
import {
  createGithubClient,
  type GithubMention,
  type GithubRead,
  tokensInThousands,
} from '../../../lib/github-attach';
import { Check } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { ComposerPopover } from './ComposerPopover';

export interface GithubChipMenuProps {
  readonly mention: GithubMention;
  readonly anchor: HTMLElement;
  /** The item's text with the new choice. */
  readonly onChange: (read: GithubRead, include: readonly GithubExtra[]) => void;
  readonly onClose: () => void;
}

/**
 * What goes along with a pull request or issue chip.
 *
 * @feature GithubChipMenu (composer chip menu)
 * @invariants
 * - Lists only what the item has: its changes, comments and failed checks. The description always goes along.
 * - A switch loads the text again; the chip keeps its old text until the new one is there, so a message sent
 *   meanwhile is never empty. The tick moves only when it worked.
 * @consumers `<Composer />`, `<SideChatPane />`, `packages/ui/test/github-attach.test.tsx`
 */
export function GithubChipMenu(props: GithubChipMenuProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const rpc = useContext(AppRpcContext);
  const client = rpc ? createGithubClient(rpc) : null;
  onCleanup(() => client?.dispose());
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal(false);

  const included = (): readonly GithubExtra[] => props.mention.github?.include ?? [];
  const toggle = (extra: GithubExtra): void => {
    const source = props.mention.github;
    if (!source || !client || busy()) return;
    const include = source.include.includes(extra)
      ? source.include.filter((item) => item !== extra)
      : [...source.include, extra];
    setBusy(true);
    setFailed(false);
    void client.read(source, include).then((read) => {
      setBusy(false);
      if (read.outcome === 'ok') props.onChange(read, include);
      else setFailed(true);
    });
  };
  const size = (): string => {
    if (failed()) return t('github.chip.failed');
    if (busy()) return t('github.chip.loading');
    const thousands = tokensInThousands(props.mention.tokenCount ?? 0);
    return thousands
      ? t('github.chip.tokens', { tokens: thousands })
      : t('github.chip.tokensSmall');
  };
  const move = (event: KeyboardEvent & { currentTarget: HTMLButtonElement }): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const rows = [
      ...(event.currentTarget
        .closest('[role="menu"]')
        ?.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]') ?? []),
    ];
    const step = event.key === 'ArrowDown' ? 1 : -1;
    event.preventDefault();
    rows[(rows.indexOf(event.currentTarget) + step + rows.length) % rows.length]?.focus();
  };

  return (
    <ComposerPopover
      role="menu"
      label={t('github.chip.label')}
      class="ura-cmp-menu"
      open
      align="start"
      anchor={() => props.anchor}
      onClose={() => props.onClose()}
      focusFirst={(surface) =>
        surface.querySelector<HTMLButtonElement>('[role="menuitemcheckbox"]')?.focus()
      }
    >
      <div class="ura-gh-chip-title">{props.mention.label}</div>
      <div class="ura-cmp-section" aria-hidden="true">
        {t('github.chip.label')}
      </div>
      <For each={props.mention.github?.available ?? []}>
        {(extra) => (
          <button
            type="button"
            role="menuitemcheckbox"
            tabindex={-1}
            class="ura-cmp-option"
            aria-checked={included().includes(extra) ? 'true' : 'false'}
            aria-disabled={busy() ? 'true' : undefined}
            onKeyDown={move}
            onClick={() => toggle(extra)}
          >
            <span class="ura-cmp-option-label ura-gh-extra">{t(`github.extra.${extra}`)}</span>
            <Show when={included().includes(extra)}>
              <Check aria-hidden="true" class="ura-cmp-check ura-cmp-icon-sm" />
            </Show>
          </button>
        )}
      </For>
      <Show when={(props.mention.github?.available.length ?? 0) === 0}>
        <div class="ura-gh-chip-size">{t('github.chip.onlyDescription')}</div>
      </Show>
      <div class="ura-gh-chip-size" role="status">
        {size()}
      </div>
      <Show when={props.mention.secretWarnings}>
        {(count) => (
          <div class="ura-gh-chip-size">{t('composer.pill.secretsMasked', { count: count() })}</div>
        )}
      </Show>
    </ComposerPopover>
  );
}
