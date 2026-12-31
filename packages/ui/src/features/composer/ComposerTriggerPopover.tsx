import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import type { CatalogKey } from '../../i18n/types';
import { CommandGroup, CommandItem, CommandList, CommandRoot } from '../../primitives/command';
import { SegmentedControl } from '../../primitives/controls/SegmentedControl';
import { GlassPopover } from '../../primitives/overlay/GlassPopover';
import { usePrimitiveTranslate } from '../../primitives/shared';
import type { MentionCandidate, MentionPrefix } from '../../registries/mentionRegistry';
import { CONTEXT_TABS, type ContextTab } from './context-tabs';
import { formatTokenBadge } from './trigger-controller';

export interface ComposerTriggerPopoverProps {
  readonly open: boolean;
  readonly prefix: MentionPrefix | null;
  readonly candidates: readonly MentionCandidate[];
  readonly activeIndex: number;
  readonly anchorEl: () => HTMLElement | undefined;
  /** Default `up`, over the composer. */
  readonly placement?: 'up' | 'down';
  /** The chosen tab of the `@` menu; `null` or left out for a menu without tabs. */
  readonly tab?: ContextTab | null;
  readonly onTab?: (tab: ContextTab) => void;
  readonly onHover: (index: number) => void;
  readonly onPick: (candidate: MentionCandidate) => void;
  readonly onClose: () => void;
}

/** `id` of the trigger listbox (for the composer's `aria-controls`). */
export const TRIGGER_MENU_ID = 'ura-cmp-trigger-menu';

/** `id` of the option row at `index` (for `aria-activedescendant`). */
export function triggerOptionId(index: number): string {
  return `${TRIGGER_MENU_ID}-opt-${String(index)}`;
}

/** i18n heading for each trigger prefix. */
const PREFIX_GROUP_KEY: Readonly<Record<MentionPrefix, CatalogKey>> = {
  '@': 'composer.trigger.group.context',
  '/': 'composer.trigger.group.commands',
  $: 'composer.trigger.group.skills',
  '#': 'composer.trigger.group.snippets',
  // A shell line lists nothing.
  '!': 'composer.trigger.group.commands',
};

/** A row for a kind of context (`@file:`, `@diff`) rather than for one item. */
const isKindRow = (row: MentionCandidate): boolean =>
  row.scope === true || row.ref === `${row.prefix}${row.kind}`;
const rowName = (row: MentionCandidate): string =>
  isKindRow(row) ? (row.detail ?? row.label) : row.label;
/** What to type for a kind row; for an item, whatever tells it apart. */
const rowHint = (row: MentionCandidate): string | undefined =>
  isKindRow(row) ? row.ref.replace(/:$/, '') : row.detail;

/**
 * @feature ComposerTriggerPopover (feature view)
 * @invariants
 * - Pure view over `createComposerTriggerController`: mounts `<CommandRoot />` + `<CommandList />`
 *   inside an origin-blooming `<GlassPopover placement="up" width="md" padding="compact" />`
 *   anchored to the composer shell (the surface's 6px 8px inset; the menu adds none), using
 *   `8px` `28px` `<CommandItem />` rows (`.ura-slash-row`), an `18px` prefix glyph tile,
 *   right-aligned detail and `[· 1.2k tok]` cost badge.
 * - Rows show names (a session's title, a commit's subject), never the reference that is inserted.
 *   Only a row for a kind of context shows what to type for it, as its detail.
 * - No `<CommandEmpty />`: an empty fallback flashed while rows re-registered. Without tabs it only opens with
 *   candidates; a tab that has nothing says so in a plain line.
 * - The tabs are a `<SegmentedControl />` that filters this one list, not a tab strip with panels.
 *   Rows never animate in: `.ura-cmp-trigger-menu
 *   .ura-command-item[role="option"] { animation: none }` overrides the popover row cascade from
 *   the parent (no class on `<CommandItem />`), because every search returns fresh candidate
 *   objects and `<For>` remounts each row.
 * - Focus never leaves the composer input: rows are `role="option"` and pick on pointer-down
 *   (`preventDefault`); the composer delegates `ArrowUp`/`ArrowDown`/`Enter`/`Tab`/`Esc`.
 * - Survives a window blur (`dismissOnWindowBlur={false}`): alt-tab or a click into a native
 *   WebView2 pane never dismisses the trigger, so the menu is still there (re-positioned) when the
 *   window comes back. Esc and an outside click still dismiss until the text changes.
 * - Zero layout chrome of its own (glass, portal, backdrop and scroll live in primitives).
 * @consumers `<Composer />`, `useInstructionTags` (Settings), `packages/ui/test/composer-triggers.test.tsx`, `packages/ui/test/command-palette.test.tsx`
 */
export function ComposerTriggerPopover(props: ComposerTriggerPopoverProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const activeId = (): string | null => props.candidates[props.activeIndex]?.id ?? null;

  return (
    <GlassPopover
      open={props.open}
      onClose={props.onClose}
      role="dialog"
      ariaLabel={t('composer.trigger.label')}
      placement={props.placement ?? 'up'}
      align="start"
      originBloom
      shadow
      width="md"
      padding="compact"
      dismissOnWindowBlur={false}
      anchorEl={props.anchorEl}
    >
      <div class="ura-cmp-trigger-menu" data-trigger-menu={props.prefix ?? ''}>
        <Show when={props.tab}>
          {(tab) => (
            // The message keeps the focus, so typing goes on after a click.
            <div
              class="ura-cmp-trigger-tabs"
              ref={(el) => el.addEventListener('mousedown', (event) => event.preventDefault())}
            >
              <SegmentedControl
                ariaLabel={t('composer.trigger.tabs')}
                look="pill"
                compact
                options={CONTEXT_TABS.map((value) => ({
                  value,
                  label: t(`composer.trigger.tab.${value}`),
                }))}
                value={tab()}
                onChange={(next) => props.onTab?.(next)}
              />
            </div>
          )}
        </Show>
        <CommandRoot
          id={TRIGGER_MENU_ID}
          label={t('composer.trigger.label')}
          filter={false}
          value={activeId()}
          onValueChange={(id) => {
            if (!id) return;
            const idx = props.candidates.findIndex((candidate) => candidate.id === id);
            if (idx >= 0) props.onHover(idx);
          }}
          onEscape={props.onClose}
        >
          <CommandList ariaLabel={t('composer.trigger.label')}>
            <CommandGroup
              heading={
                props.prefix ? (
                  <span class="ura-slash-group">{t(PREFIX_GROUP_KEY[props.prefix])}</span>
                ) : undefined
              }
            >
              <For each={props.candidates}>
                {(candidate, index) => (
                  <CommandItem
                    id={candidate.id}
                    optionId={triggerOptionId(index())}
                    value={candidate.ref}
                    disabled={candidate.disabled === true}
                    onHover={() => props.onHover(index())}
                    onSelect={() => {
                      if (!candidate.disabled) props.onPick(candidate);
                    }}
                  >
                    <span
                      class="ura-slash-glyph"
                      data-tone={candidate.scope ? 'accent' : 'neutral'}
                      data-trigger-ref={candidate.ref}
                      aria-hidden="true"
                    >
                      {candidate.prefix}
                    </span>
                    <span
                      class="ura-slash-command"
                      data-name={
                        isKindRow(candidate) || candidate.kind !== 'file' ? 'true' : undefined
                      }
                    >
                      {rowName(candidate)}
                    </span>
                    <Show
                      when={candidate.disabled}
                      fallback={
                        <Show when={rowHint(candidate)}>
                          {(detail) => <span class="ura-slash-description">{detail()}</span>}
                        </Show>
                      }
                    >
                      <span class="ura-slash-description">{t('composer.trigger.unavailable')}</span>
                    </Show>
                    <Show when={candidate.estimatedTokens}>
                      {(tokens) => (
                        <span class="ura-cmp-token-badge">
                          {t('composer.trigger.tokens', { count: formatTokenBadge(tokens()) })}
                        </span>
                      )}
                    </Show>
                  </CommandItem>
                )}
              </For>
              <Show when={props.candidates.length === 0}>
                <p class="ura-cmp-trigger-empty">{t('composer.trigger.empty')}</p>
              </Show>
            </CommandGroup>
          </CommandList>
        </CommandRoot>
        <div class="ura-slash-keys" aria-hidden="true">
          <span>
            <kbd>↑↓</kbd>
            {t('slash.kb.select')}
          </span>
          <span>
            <kbd>↵</kbd>
            {t('composer.trigger.kb.insert')}
          </span>
          <Show when={props.tab}>
            <span>
              <kbd>Tab</kbd>
              {t('composer.trigger.kb.tab')}
            </span>
          </Show>
          <span>
            <kbd>Esc</kbd>
            {t('slash.kb.close')}
          </span>
        </div>
      </div>
    </GlassPopover>
  );
}
