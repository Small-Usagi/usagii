/** A list whose rows open a page of their own, and the heading above it. */
import type { JSX } from '@solidjs/web';
import { createEffect, For, onCleanup, Show } from 'solid-js';
import { Switch, usePrimitiveTranslate } from '../../../components/primitives';
import { ChevronRight } from '../../../primitives/icon';
import { IndexPageTool, useIndexSubpage } from '../../../primitives/tabs';
import { type RowGlyph, rowIcon } from './SettingsRows';

/** Gives a sub-page its title and back button, and starts every page at the top. */
export function useSubpage(
  page: () => { readonly title: string; readonly description: string } | null,
  onBack: () => void,
) {
  const announce = useIndexSubpage();
  createEffect(page, (next) => {
    announce(next && { ...next, onBack });
  });
  createEffect(
    () => page() !== null,
    () => {
      document.querySelector('.ura-index-sheet-body')?.scrollTo(0, 0);
    },
  );
  onCleanup(() => announce(null));
}

export interface ListItem {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly glyph: RowGlyph;
  /** Leave out for items that can't be switched off. */
  readonly on?: boolean;
  /** False for items with nothing to edit when a page is open; default true. */
  readonly open?: boolean;
}

export function ItemList(props: {
  readonly label: string;
  readonly items: readonly ListItem[];
  /** Leave out for items without a page of their own. */
  readonly onOpen?: (id: string) => void;
  readonly onSwitch?: (id: string, on: boolean) => void;
}) {
  const t = usePrimitiveTranslate();
  return (
    <ul class="ura-harness-list ura-set-harness-list" aria-label={props.label}>
      <For each={props.items} keyed={(item) => item.id}>
        {(item) => (
          <li class="ura-harness-item">
            <div class="ura-harness-card">
              <div class="ura-harness-row-head">
                {rowIcon(item().glyph)}
                <div class="ura-set-harness-copy">
                  <Show
                    when={props.onOpen && item().open !== false}
                    fallback={<span class="ura-set-harness-name">{item().name}</span>}
                  >
                    <button
                      type="button"
                      class="ura-set-harness-name"
                      onClick={() => props.onOpen?.(item().id)}
                    >
                      {item().name}
                      <ChevronRight class="stroke-icon w-3 h-3" aria-hidden="true" />
                    </button>
                  </Show>
                  <span class="ura-set-harness-note" data-clamp="true">
                    {item().note}
                  </span>
                </div>
                <Show when={item().on !== undefined}>
                  <div class="ura-harness-row-controls">
                    <Switch
                      ariaLabel={t('settingsShared.use', { name: item().name })}
                      checked={item().on === true}
                      onChange={(on) => props.onSwitch?.(item().id, on)}
                    />
                  </div>
                </Show>
              </div>
            </div>
          </li>
        )}
      </For>
    </ul>
  );
}

/** Heading of a list, with an optional button at the right. `first` also ends it with the page's own tool. */
export function ListHead(props: {
  readonly id: string;
  readonly title: string;
  readonly note?: string;
  readonly first?: boolean;
  readonly children?: JSX.Element;
}) {
  return (
    <div
      class="ura-set-section-head ura-set-role-head"
      data-plain={props.note ? undefined : 'true'}
    >
      <div>
        <h3 id={props.id} class="ura-set-section-title">
          {props.title}
        </h3>
        <Show when={props.note}>
          <p class="ura-set-section-note">{props.note}</p>
        </Show>
      </div>
      <div class="ura-set-head-tools">
        {props.children}
        <Show when={props.first}>
          <IndexPageTool />
        </Show>
      </div>
    </div>
  );
}
