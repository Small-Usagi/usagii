import type { JSX } from '@solidjs/web';
import { createMemo, createSignal, createUniqueId, For, Show } from 'solid-js';
import { ChevronDown, Star } from '../icon';
import { Collapse } from '../motion';

/** One choice of an {@link ExpandingChoiceBar}. */
interface ExpandingChoiceOption {
  readonly value: string;
  readonly label: string;
  /** Drawn instead of `label` where the bar is narrow; `label` stays the accessible name. */
  readonly shortLabel?: string;
  /** Extra words for the tooltip. */
  readonly detail?: string;
}

interface ExpandingChoiceGroup {
  readonly id: string;
  readonly label: string;
  readonly icon: () => JSX.Element;
  readonly options: readonly ExpandingChoiceOption[];
}

/** Props for {@link ExpandingChoiceBar}. */
interface ExpandingChoiceBarProps {
  readonly ariaLabel: string;
  /** A choice outside every group, always in the bar. */
  readonly lead?: ExpandingChoiceOption;
  /** Keep the array stable: a new one rebuilds the buttons. */
  readonly groups: readonly ExpandingChoiceGroup[];
  /** The chosen option; a value no group has leaves the last group open with nothing chosen. */
  readonly value: string;
  /** Options shown in the bar, in group order. */
  readonly pinned: readonly string[];
  /** Most options one group shows in the bar. */
  readonly maxInline?: number;
  readonly allLabel: string;
  readonly pinLabel: (label: string) => string;
  readonly disabled?: boolean;
  readonly pinsDisabled?: boolean;
  readonly onChange: (value: string) => void;
  readonly onPinnedChange: (pinned: readonly string[]) => void;
  /** Controls after the choices, on the same row. */
  readonly children?: JSX.Element;
}

interface OpenState {
  /** The group whose options show in the bar. */
  readonly group: string | null;
  /** The newest choice of each group. */
  readonly latest: Readonly<Record<string, string>>;
}

const has = (group: ExpandingChoiceGroup, value: string): boolean =>
  group.options.some((option) => option.value === value);

/**
 * @primitive ExpandingChoiceBar
 * @invariants
 * - One choice out of a long, grouped list without a popover, so nothing ever covers a native view below it.
 *   The group of the chosen option opens in the bar; the others are only their icon.
 * - Choosing a closed group picks what was last chosen there, else its first option in the bar.
 * - A group shows its pinned options, at most `maxInline`, and always the chosen one. The arrow opens the
 *   full list, with a pin per option, as a row that pushes the content below down.
 * - Choosing from the full list or pressing Escape in it closes it and returns focus to the arrow.
 * - Controlled: it only reports choices and pins. Zero `features/*`, `adapters/*` or domain-schema imports.
 * @consumers `DeviceEmulationBar`
 */
export function ExpandingChoiceBar(props: ExpandingChoiceBarProps): JSX.Element {
  const listId = createUniqueId();
  const [listOpen, setListOpen] = createSignal(false);
  let arrow: HTMLButtonElement | undefined;

  const state = createMemo<OpenState>((prev) => {
    const latest = prev?.latest ?? {};
    const { value } = props;
    if (value === props.lead?.value) return { group: null, latest };
    const group = props.groups.find((item) => has(item, value));
    if (!group) return { group: prev?.group ?? null, latest };
    return { group: group.id, latest: { ...latest, [group.id]: value } };
  });

  const inline = (group: ExpandingChoiceGroup): readonly ExpandingChoiceOption[] => {
    const max = props.maxInline ?? 4;
    const shown = group.options.filter(({ value }) => props.pinned.includes(value)).slice(0, max);
    const chosen = group.options.find(({ value }) => value === props.value);
    if (!chosen || shown.includes(chosen)) return shown;
    return [...shown.slice(0, max - 1), chosen];
  };

  const openGroup = (group: ExpandingChoiceGroup): void => {
    if (has(group, props.value)) return;
    const next = state().latest[group.id] ?? (inline(group)[0] ?? group.options[0])?.value;
    if (next !== undefined) props.onChange(next);
  };

  const closeList = (): void => {
    arrow?.focus();
    setListOpen(false);
  };

  const togglePin = (value: string): void => {
    props.onPinnedChange(
      props.pinned.includes(value)
        ? props.pinned.filter((item) => item !== value)
        : [...props.pinned, value],
    );
  };

  function Choice(own: {
    readonly option: ExpandingChoiceOption;
    readonly onPick: () => void;
    readonly onKeyDown?: (event: KeyboardEvent) => void;
  }): JSX.Element {
    return (
      <button
        type="button"
        class="ura-choice-bar-option"
        aria-label={own.option.label}
        aria-pressed={own.option.value === props.value ? 'true' : 'false'}
        title={own.option.detail ? `${own.option.label}, ${own.option.detail}` : own.option.label}
        disabled={props.disabled}
        onClick={() => own.onPick()}
        onKeyDown={(event) => own.onKeyDown?.(event)}
      >
        <span class="ura-choice-bar-long">{own.option.label}</span>
        <span class="ura-choice-bar-short">{own.option.shortLabel ?? own.option.label}</span>
      </button>
    );
  }

  const closeOnEscape = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closeList();
  };

  return (
    <div class="ura-choice-bar">
      <div class="ura-choice-bar-row">
        <fieldset class="ura-choice-bar-track" aria-label={props.ariaLabel}>
          <Show when={props.lead}>
            {(lead) => <Choice option={lead()} onPick={() => props.onChange(lead().value)} />}
          </Show>
          <For each={props.groups}>
            {(group) => {
              const open = () => state().group === group.id;
              return (
                <div class="ura-choice-bar-group" data-open={open() ? 'true' : 'false'}>
                  <button
                    type="button"
                    class="ura-choice-bar-icon"
                    aria-label={group.label}
                    aria-expanded={open() ? 'true' : 'false'}
                    title={group.label}
                    disabled={props.disabled}
                    onClick={() => openGroup(group)}
                  >
                    {group.icon()}
                  </button>
                  <div class="ura-choice-bar-fold" inert={!open()}>
                    <div class="ura-choice-bar-options">
                      <For each={inline(group)}>
                        {(option) => (
                          <Choice option={option} onPick={() => props.onChange(option.value)} />
                        )}
                      </For>
                    </div>
                  </div>
                </div>
              );
            }}
          </For>
          <button
            ref={(el) => {
              arrow = el;
            }}
            type="button"
            class="ura-choice-bar-icon"
            aria-label={props.allLabel}
            aria-expanded={listOpen() ? 'true' : 'false'}
            aria-controls={listId}
            title={props.allLabel}
            disabled={props.disabled}
            onClick={() => setListOpen((open) => !open)}
            onKeyDown={(event) => {
              if (listOpen()) closeOnEscape(event);
            }}
          >
            <ChevronDown aria-hidden="true" class="ura-choice-bar-arrow stroke-icon" />
          </button>
        </fieldset>
        {props.children}
      </div>
      <Collapse id={listId} open={listOpen()} lazy>
        <div class="ura-choice-bar-list">
          <For each={props.groups}>
            {(group) => (
              <fieldset class="ura-choice-bar-section" aria-label={group.label}>
                <span aria-hidden="true" class="ura-choice-bar-heading">
                  {group.label}
                </span>
                <div class="ura-choice-bar-chips">
                  <For each={group.options}>
                    {(option) => (
                      <div
                        class="ura-choice-bar-chip"
                        data-chosen={option.value === props.value ? 'true' : undefined}
                      >
                        <Choice
                          option={option}
                          onPick={() => {
                            props.onChange(option.value);
                            closeList();
                          }}
                          onKeyDown={closeOnEscape}
                        />
                        <button
                          type="button"
                          class="ura-choice-bar-pin"
                          aria-label={props.pinLabel(option.label)}
                          aria-pressed={props.pinned.includes(option.value) ? 'true' : 'false'}
                          title={props.pinLabel(option.label)}
                          disabled={props.pinsDisabled}
                          onClick={() => togglePin(option.value)}
                          onKeyDown={closeOnEscape}
                        >
                          <Star aria-hidden="true" class="stroke-icon" />
                        </button>
                      </div>
                    )}
                  </For>
                </div>
              </fieldset>
            )}
          </For>
        </div>
      </Collapse>
    </div>
  );
}
