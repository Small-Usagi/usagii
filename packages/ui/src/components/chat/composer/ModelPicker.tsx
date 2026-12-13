import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, createUniqueId, For, Show } from 'solid-js';
import { InlineAlert } from '../../../primitives/controls';
import { Plus, Search, X } from '../../../primitives/icon';
import { createPopoverBloom, type PopoverBloom } from '../../../primitives/overlay/PopoverPortal';
import { Button } from '../../primitives';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { ComposerPopover } from './ComposerPopover';
import { ModelHarnessStrip, type PickerHarness } from './ModelHarnessStrip';
import { ModelPickerGroup, type PickerModel } from './ModelPickerGroup';

export { getHarnessOverflow, type PickerHarness } from './ModelHarnessStrip';
export type { PickerModel } from './ModelPickerGroup';

export interface ModelPickerDataProps {
  harnesses: readonly PickerHarness[];
  activeHarnessId: string;
  onSelectTab: (harnessId: string) => void;
  models: readonly PickerModel[];
  selectedModelId?: string;
  selectedProviderId?: string;
  onSelectModel: (harnessId: string, modelId: string, providerId?: string) => void;
  onToggleFavorite: (harnessId: string, modelId: string, providerId?: string) => void;
  onAddProvider: () => void;
  onOpenHarnesses?: () => void;
}

export interface ModelPickerProps extends ModelPickerDataProps {
  open: boolean;
  onClose: () => void;
  anchor?: () => HTMLElement | undefined;
  id?: string;
  align?: 'start' | 'end';
  placement?: 'up' | 'down';
}

const FAVORITES = Symbol('Favorites');

export function ModelPicker(props: ModelPickerProps): JSX.Element {
  // Keep the picker mounted until its close bloom ends, so it animates out instead of vanishing.
  const bloom = createPopoverBloom(() => props.open);
  return (
    <Show when={bloom.present()}>
      <OpenModelPicker {...props} bloom={bloom} />
    </Show>
  );
}

function OpenModelPicker(props: ModelPickerProps & { bloom: PopoverBloom }): JSX.Element {
  const t = usePrimitiveTranslate();
  const panelId = createUniqueId();
  const [query, setQuery] = createSignal('');
  const [collapsed, setCollapsed] = createSignal<ReadonlySet<string | symbol>>(new Set());
  let filter!: HTMLInputElement;
  let list!: HTMLDivElement;

  let pin!: HTMLDivElement;
  const copies = new Map<HTMLElement, HTMLElement>();

  /** A visual copy of a provider name; a click on it goes to the real one. */
  function copyOf(head: HTMLElement) {
    let copy = copies.get(head);
    if (!copy) {
      copy = head.cloneNode(true) as HTMLElement;
      copy.removeAttribute('id');
      copy.removeAttribute('aria-controls');
      copy.tabIndex = -1;
      copy.addEventListener('click', () => head.click());
      copies.set(head, copy);
    }
    return copy;
  }

  /**
   * Keep the provider name you have scrolled past at the top of the list. Rows fade out under it
   * through a mask, so the picker's own glass shows instead of a painted band. A name scrolling
   * into that fade is drawn above the mask, so it stays solid while it pushes the pinned one out.
   */
  function syncPin() {
    const heads = [...list.querySelectorAll<HTMLElement>('.ura-cmp-group-head')];
    for (const head of heads) head.removeAttribute('data-pin-hidden');
    for (const head of copies.keys()) if (!heads.includes(head)) copies.delete(head);
    if (list.scrollTop <= 0 || heads.length === 0) {
      pin.replaceChildren();
      list.removeAttribute('data-pinned');
      return;
    }
    const box = list.getBoundingClientRect();
    const padTop = parseFloat(getComputedStyle(list).paddingTop) || 0;
    // Each name's position from the top edge where the pinned name sits.
    const at = (head: HTMLElement) => head.getBoundingClientRect().top - box.top - padTop;
    let index = -1;
    heads.forEach((head, i) => {
      if (at(head) < -1) index = i;
    });
    const height = (heads[0] as HTMLElement).offsetHeight;
    const fadeEnd = height * 1.6;
    const shown: HTMLElement[] = [];
    const next = heads[index + 1];
    const nextAt = next ? at(next) : Number.POSITIVE_INFINITY;
    const current = heads[index];
    if (current) {
      const copy = copyOf(current);
      const push = Math.min(0, nextAt - height);
      copy.style.transform = push ? `translateY(${push}px)` : '';
      // Fade out as it is pushed, so it never slides up into the filter box.
      copy.style.opacity = push ? String(Math.max(0, 1 + push / Math.max(height, 1))) : '';
      shown.push(copy);
    }
    if (next && nextAt < fadeEnd) {
      const copy = copyOf(next);
      copy.style.transform = `translateY(${nextAt}px)`;
      copy.style.opacity = '';
      next.setAttribute('data-pin-hidden', 'true');
      shown.push(copy);
    }
    pin.replaceChildren(...shown);
    list.style.setProperty('--ura-cmp-pin-h', `${height}px`);
    list.style.setProperty('--ura-cmp-pin-end', `${fadeEnd}px`);
    list.setAttribute('data-pinned', 'true');
  }
  const activeIndex = () =>
    props.harnesses.findIndex((harness) => harness.id === props.activeHarnessId);
  const showStrip = () => props.harnesses.length > 0;
  /** A tab panel under the harness tabs; with no harness at all, a plain group. */
  const panelAria = () =>
    showStrip()
      ? {
          role: 'tabpanel' as const,
          'aria-labelledby': activeIndex() >= 0 ? `${panelId}-tab-${activeIndex()}` : undefined,
        }
      : { role: 'group' as const, 'aria-label': props.harnesses[activeIndex()]?.name };
  const activeUnavailable = () => props.harnesses[activeIndex()]?.unavailable;
  const noAvailableHarnesses = () =>
    props.harnesses.length === 0 ||
    props.harnesses.every((harness) => Boolean(harness.unavailable));
  const groups = createMemo(() => {
    const needle = query().trim().toLocaleLowerCase();
    const map = new Map<string | symbol, PickerModel[]>();
    const favorites: PickerModel[] = [];
    for (const item of props.models) {
      if (
        ![item.displayName, item.provider, item.tag ?? ''].some((value) =>
          value.toLocaleLowerCase().includes(needle),
        )
      )
        continue;
      if (item.favorite) favorites.push(item);
      const key = JSON.stringify([item.providerId ?? null, item.provider]);
      const group = map.get(key);
      if (group) group.push(item);
      else map.set(key, [item]);
    }
    return favorites.length > 0 ? new Map([[FAVORITES, favorites], ...map]) : map;
  });

  function toggle(key: string | symbol) {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function moveRow(event: KeyboardEvent) {
    const rows = Array.from(list.querySelectorAll<HTMLButtonElement>('[role="option"]'));
    if (rows.length === 0) return;
    const current = rows.indexOf(event.target as HTMLButtonElement);
    if (event.key === 'Enter' && current >= 0) {
      event.preventDefault();
      rows[current]?.click();
      return;
    }
    const next = {
      ArrowDown: (current + 1) % rows.length,
      ArrowUp: current <= 0 ? rows.length - 1 : current - 1,
      Home: current >= 0 ? 0 : undefined,
      End: current >= 0 ? rows.length - 1 : undefined,
    }[event.key];
    if (typeof next !== 'number') return;
    event.preventDefault();
    rows[next]?.focus();
  }

  function select(model: PickerModel) {
    if (model.providerId)
      props.onSelectModel(props.activeHarnessId, model.modelId, model.providerId);
    else props.onSelectModel(props.activeHarnessId, model.modelId);
    props.onClose();
    props.anchor?.()?.focus();
  }

  createEffect(
    () => [groups(), collapsed()],
    () => {
      // A collapsed group's chevron turns, so drop old copies before drawing again.
      copies.clear();
      queueMicrotask(syncPin);
    },
  );

  return (
    <ComposerPopover
      open={props.open}
      bloom={props.bloom}
      onClose={props.onClose}
      anchor={props.anchor}
      id={props.id}
      align={props.align}
      placement={props.placement}
      role="dialog"
      label={t('chat.composer.model.label')}
      class="ura-cmp-picker"
      focusFirst={() => filter.focus()}
    >
      <div class="ura-cmp-header">
        <Show when={showStrip()}>
          <ModelHarnessStrip
            harnesses={props.harnesses}
            activeHarnessId={props.activeHarnessId}
            onSelectTab={props.onSelectTab}
            panelId={panelId}
          />
        </Show>
        <div class="ura-cmp-filter">
          <Search class="ura-cmp-icon-sm" aria-hidden="true" />
          <input
            ref={filter}
            type="search"
            class="ura-cmp-filter-input"
            aria-label={t('chat.composer.model.filter')}
            placeholder={t('chat.composer.model.filter')}
            value={query()}
            onInput={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={moveRow}
          />
          <Show when={query()}>
            <button
              type="button"
              class="ura-cmp-clear"
              aria-label={t('chat.composer.model.clearFilter')}
              onClick={() => {
                setQuery('');
                filter.focus();
              }}
            >
              <X class="ura-cmp-icon-sm" aria-hidden="true" />
            </button>
          </Show>
        </div>
      </div>
      <div class="ura-cmp-list-wrap">
        {/* Visual copies only: a click goes to the real provider name, which screen readers reach. */}
        <div ref={pin} class="ura-cmp-pin" aria-hidden="true" />
        <div ref={list} id={panelId} {...panelAria()} class="ura-cmp-list" onScroll={syncPin}>
          <Show
            when={groups().size > 0 && !activeUnavailable()}
            fallback={
              <Show
                when={noAvailableHarnesses()}
                fallback={
                  <div class="ura-cmp-empty" role="status">
                    {activeUnavailable() ?? t('chat.composer.model.empty')}
                  </div>
                }
              >
                <div class="ura-cmp-empty text-left">
                  <InlineAlert
                    tone="warning"
                    message={t('chat.composer.noHarnesses')}
                    action={
                      props.onOpenHarnesses ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            props.onClose();
                            props.onOpenHarnesses?.();
                          }}
                        >
                          {t('providers.binding.openHarnesses')}
                        </Button>
                      ) : undefined
                    }
                  />
                </div>
              </Show>
            }
          >
            <For each={[...groups().keys()]}>
              {(key) => (
                <ModelPickerGroup
                  label={
                    key === FAVORITES
                      ? t('chat.composer.model.favorites')
                      : (groups().get(key)?.[0]?.provider ?? '')
                  }
                  favorite={key === FAVORITES}
                  models={groups().get(key) ?? []}
                  collapsed={collapsed().has(key)}
                  onCollapse={() => toggle(key)}
                  selectedModelId={props.selectedModelId}
                  selectedProviderId={props.selectedProviderId}
                  onSelect={select}
                  onFavorite={(model) => {
                    if (model.providerId)
                      props.onToggleFavorite(
                        props.activeHarnessId,
                        model.modelId,
                        model.providerId,
                      );
                    else props.onToggleFavorite(props.activeHarnessId, model.modelId);
                  }}
                  onRowKey={moveRow}
                />
              )}
            </For>
          </Show>
        </div>
      </div>
      <div class="ura-cmp-footer">
        <button
          type="button"
          class="ura-cmp-add"
          onClick={() => {
            props.onClose();
            props.onAddProvider();
          }}
        >
          <Plus class="ura-cmp-icon-sm ura-cmp-add-icon" aria-hidden="true" />
          {t('chat.composer.model.addProvider')}
          <span class="ura-cmp-mono ml-auto">{t('chat.composer.model.providerHint')}</span>
        </button>
      </div>
    </ComposerPopover>
  );
}
