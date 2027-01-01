import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, For, Show, untrack } from 'solid-js';
import { REFERENCE_ICONS, referenceIcon } from '../../components/chat/reference-kinds';
import type { CatalogKey } from '../../i18n/types';
import {
  CommandGroup,
  CommandHeadingButton,
  CommandItem,
  CommandList,
  CommandRoot,
} from '../../primitives/command';
import { FloatingScrollbar } from '../../primitives/controls/FloatingScrollbar';
import { SegmentedControl } from '../../primitives/controls/SegmentedControl';
import { GlassPopover } from '../../primitives/overlay/GlassPopover';
import { Tooltip } from '../../primitives/overlay/Tooltip';
import { usePrimitiveTranslate } from '../../primitives/shared';
import type { MentionCandidate, MentionPrefix } from '../../registries/mentionRegistry';
import {
  CONTEXT_TABS,
  type ContextGroup,
  type ContextRow,
  type ContextTab,
  contextRowDetail,
  contextRowName,
  contextScope,
  GROUP_WORDS,
} from './context-tabs';
import { createRowPathTip } from './row-path-tip';
import { formatTokenBadge } from './trigger-controller';

export interface ComposerTriggerPopoverProps {
  readonly open: boolean;
  readonly prefix: MentionPrefix | null;
  readonly candidates: readonly ContextRow[];
  readonly activeIndex: number;
  readonly anchorEl: () => HTMLElement | undefined;
  /** What is typed after the sign: marked in the names, and named when nothing matches. */
  readonly query?: string | undefined;
  /** Default `up`, over the composer. */
  readonly placement?: 'up' | 'down';
  /** The chosen tab of the `@` menu; `null` or left out for a menu without tabs. */
  readonly tab?: ContextTab | null;
  readonly onTab?: (tab: ContextTab) => void;
  /** A heading was clicked: type its category word (`folder`). */
  readonly onNarrow?: (word: string) => void;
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

const HEADING_KEY: Readonly<Record<ContextGroup, CatalogKey>> = {
  files: 'composer.trigger.tab.files',
  changes: 'composer.trigger.tab.changes',
  running: 'composer.trigger.tab.running',
  agents: 'composer.trigger.tab.agents',
  sessions: 'composer.trigger.tab.sessions',
  file: 'composer.trigger.tab.files',
  folder: 'composer.trigger.part.folder',
  symbol: 'composer.trigger.part.symbol',
  diff: 'composer.trigger.part.diff',
  commit: 'composer.trigger.part.commit',
  branch: 'composer.trigger.part.branch',
  terminal: 'composer.trigger.row.terminal',
  agent: 'composer.trigger.tab.agents',
  session: 'composer.trigger.tab.sessions',
};

/** The one item of a kind has a name of ours, not one of the user's. */
const ONLY_ROW_KEY: Readonly<Partial<Record<string, CatalogKey>>> = {
  '@diff': 'composer.trigger.row.diff',
  '@staged': 'composer.trigger.row.staged',
  '@terminal': 'composer.trigger.row.terminal',
};

/** Rows below one heading, with their places in the whole list. */
interface Section {
  readonly group: ContextGroup | undefined;
  readonly rows: { readonly row: ContextRow; readonly index: number }[];
}

function sectionsOf(rows: readonly ContextRow[]): readonly Section[] {
  const sections: Section[] = [];
  for (const [index, row] of rows.entries()) {
    const last = sections.at(-1);
    if (last && last.group === row.group) last.rows.push({ row, index });
    else sections.push({ group: row.group, rows: [{ row, index }] });
  }
  return sections;
}

/** The name with the typed letters marked. */
function MarkedName(props: { readonly name: string; readonly words: string }): JSX.Element {
  const at = (): number =>
    props.words ? props.name.toLowerCase().indexOf(props.words.toLowerCase()) : -1;
  return (
    <Show when={at() >= 0} fallback={props.name}>
      {props.name.slice(0, at())}
      <span class="ura-cmp-trigger-match">{props.name.slice(at(), at() + props.words.length)}</span>
      {props.name.slice(at() + props.words.length)}
    </Show>
  );
}

/**
 * @feature ComposerTriggerPopover (feature view)
 * @invariants
 * - Pure view over `createComposerTriggerController`: mounts `<CommandRoot />` + `<CommandList />`
 *   inside an origin-blooming `<GlassPopover placement="up" width="md" padding="compact" />`
 *   anchored to the composer shell, using `8px` `28px` `<CommandItem />` rows.
 * - Only the list scrolls (`scroll="content"` with a `<FloatingScrollbar />` in the end inset): the tabs above it and
 *   the keys below it stay, for every sign alike. The heading of the rows on top sticks to the top of the list.
 * - Every row reads the same way: the icon of its kind (the one its chip gets), its name, then a quieter detail right
 *   after the name. Names, never the reference that is inserted; a file's whole path is in a tooltip.
 * - Rows with a `group` sit under headings. A heading shows the category to type for it (`@folder:`), and a click
 *   types it.
 * - The tooltip comes 350ms after the pointer rests on a row and 600ms after an arrow key, above the row, and goes
 *   with any scroll, new rows or the menu. It never opens by itself.
 * - No `<CommandEmpty />`: an empty fallback flashed while rows re-registered. Without tabs it only opens with
 *   candidates; a tab or a typed category that has nothing says so in a plain line.
 * - The tabs are a `<SegmentedControl />` that filters this one list, not a tab strip with panels.
 * - Every search returns fresh candidate objects, so rows and headings are kept by id: only rows that are new to the
 *   list are drawn. Those never animate in: `.ura-cmp-trigger-menu .ura-command-item[role="option"]
 *   { animation: none }` overrides the popover row cascade from the parent (no class on `<CommandItem />`).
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
  // Stays as it was while the menu closes, so the rows don't change under the eye.
  const query = createMemo<string>((before) => (props.open ? (props.query ?? '') : (before ?? '')));
  const scope = () => (props.tab ? contextScope(query()) : null);
  const words = (): string => scope()?.words ?? query();
  const sections = createMemo(() => sectionsOf(props.candidates));

  const nameOf = (row: ContextRow): string => {
    const own = ONLY_ROW_KEY[row.ref];
    return own ? t(own) : row.scope ? (row.detail ?? row.label) : contextRowName(row);
  };
  /** What to type for a kind of context; for an item, whatever tells it apart. */
  const detailOf = (row: ContextRow): string | undefined => {
    if (row.disabled) return t('composer.trigger.unavailable');
    if (row.scope) return row.ref.replace(/:$/, '');
    return ONLY_ROW_KEY[row.ref] ? undefined : contextRowDetail(row);
  };
  const emptyText = (): string => {
    if (!words()) {
      // Nothing lists symbols, yet a typed name works.
      return t(
        scope()?.kinds?.includes('symbol') ? 'composer.trigger.typeName' : 'composer.trigger.empty',
      );
    }
    const none = t('composer.trigger.noMatch', { query: words() });
    return props.tab === 'all' ? none : `${none} ${t('composer.trigger.noMatchTab')}`;
  };

  const tip = createRowPathTip({
    open: () => props.open,
    rows: () => props.candidates,
    activeIndex: () => props.activeIndex,
  });
  let frameEl: HTMLDivElement | undefined;
  const listEl = () => frameEl?.querySelector<HTMLElement>('[role="listbox"]') ?? undefined;
  createEffect(
    () => props.candidates,
    () => {
      // Rows that stay keep the scroll as well, but the best match of a new search is on top.
      const list = listEl();
      if (list && untrack(() => props.activeIndex) === 0) list.scrollTop = 0;
    },
  );
  const keepFocus = (el: HTMLElement): void =>
    el.addEventListener('mousedown', (event) => event.preventDefault());

  const headingOf = (group: ContextGroup | undefined): JSX.Element => {
    if (group) {
      return (
        <CommandHeadingButton onPress={() => props.onNarrow?.(GROUP_WORDS[group])}>
          {t(HEADING_KEY[group])}
          <code>{`@${GROUP_WORDS[group]}:`}</code>
        </CommandHeadingButton>
      );
    }
    if (!props.prefix || props.tab) return undefined;
    return <span class="ura-slash-group">{t(PREFIX_GROUP_KEY[props.prefix])}</span>;
  };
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
      scroll="content"
      dismissOnWindowBlur={false}
      anchorEl={props.anchorEl}
    >
      <div class="ura-cmp-trigger-menu" data-trigger-menu={props.prefix ?? ''} ref={tip.watch}>
        <Show when={props.tab}>
          {(tab) => (
            // The message keeps the focus, so typing goes on after a click.
            <div class="ura-cmp-trigger-tabs" ref={keepFocus}>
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
          <div
            class="ura-cmp-trigger-scroll ura-scrollbar-frame"
            ref={(el) => {
              frameEl = el;
            }}
          >
            <CommandList ariaLabel={t('composer.trigger.label')}>
              <For each={sections()} keyed={(section) => section.group}>
                {(section) => (
                  <CommandGroup heading={headingOf(section().group)}>
                    <For each={section().rows} keyed={({ row }) => `${row.kind} ${row.id}`}>
                      {(entry) => {
                        const row = (): ContextRow => entry().row;
                        const index = (): number => entry().index;
                        const Icon = REFERENCE_ICONS[referenceIcon(untrack(row).kind)];
                        return (
                          <CommandItem
                            id={row().id}
                            optionId={triggerOptionId(index())}
                            value={row().ref}
                            disabled={row().disabled === true}
                            onHover={() => props.onHover(index())}
                            onSelect={() => {
                              if (!row().disabled) props.onPick(row());
                            }}
                          >
                            <span
                              class="ura-cmp-trigger-kind"
                              data-trigger-ref={row().ref}
                              aria-hidden="true"
                            >
                              <Icon class="stroke-icon w-4 h-4" />
                            </span>
                            <span class="ura-cmp-trigger-name">
                              <MarkedName name={nameOf(row())} words={words()} />
                            </span>
                            <Show when={detailOf(row())}>
                              {(detail) => <span class="ura-cmp-trigger-detail">{detail()}</span>}
                            </Show>
                            <Show when={row().estimatedTokens}>
                              {(tokens) => (
                                <span class="ura-cmp-token-badge">
                                  {t('composer.trigger.tokens', {
                                    count: formatTokenBadge(tokens()),
                                  })}
                                </span>
                              )}
                            </Show>
                          </CommandItem>
                        );
                      }}
                    </For>
                  </CommandGroup>
                )}
              </For>
            </CommandList>
            <FloatingScrollbar viewport={listEl} watch={() => props.candidates} />
          </div>
        </CommandRoot>
        <Show when={props.candidates.length === 0}>
          <p class="ura-cmp-trigger-empty">{emptyText()}</p>
        </Show>
        <div class="ura-slash-keys" aria-hidden="true">
          <span>
            <kbd>↑↓</kbd>
            {t('slash.kb.select')}
          </span>
          <span>
            <kbd>↵</kbd>
            {t(props.tab ? 'composer.trigger.kb.attach' : 'composer.trigger.kb.insert')}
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
        <Tooltip
          open={tip.shown() !== null}
          anchorEl={() => tip.last()?.anchor}
          content={tip.last()?.text ?? ''}
          align="start"
          offsetPx={4}
        />
      </div>
    </GlassPopover>
  );
}
