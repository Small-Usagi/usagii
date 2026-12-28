import type { JSX } from '@solidjs/web';
import { createEffect, createUniqueId, Show } from 'solid-js';
import {
  createFormatForAria,
  createFormatForDisplay,
  useOptionalAppHotkeys,
} from '../../../primitives/hotkeys';
import { ChevronDown } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { appHotkeys } from '../../../registries/appHotkeys';
import { EffortDial } from './EffortDial';
import { EffortPopover } from './EffortPopover';
import { EFFORT_SLIDER_LEVELS } from './EffortSlider';
import { EFFORT_LEVEL_IDS, effortIdAt, effortMeta } from './effort-levels';
import { HarnessIcon } from './harness-icons';
import { ModelPicker, type ModelPickerDataProps } from './ModelPicker';

export interface ModelEffortCapsuleProps extends ModelPickerDataProps {
  modelName?: string;
  /** Shown without a model, and then without the harness icon; "Model" when left out. */
  placeholder?: string;
  effort: number;
  onEffortChange: (index: number) => void;
  effortDisabled?: boolean;
  /** The current model's effort levels, lowest first, when its catalog lists them. */
  effortLevels?: readonly string[];
  /** The level the current model uses when nothing is picked, only when its catalog says so. */
  defaultEffort?: string;
  pickerOpen: boolean;
  effortOpen: boolean;
  setPickerOpen: (open: boolean) => void;
  setEffortOpen: (open: boolean) => void;
  /**
   * `composer` (default): borderless buttons in the composer toolbar. `field`: one `12px`-radius
   * recessed split form-field control (`[ Model  Harness ⌄ ] | [ Effort ⌄ ]`) matching `<Select />`.
   * `row`: seamless borderless split cells meant to sit inside an already-bordered `12px` row
   * (e.g. Fallback models list).
   */
  surface?: 'composer' | 'field' | 'row';
  /** Optional muted harness subtitle shown beside the model name on `field`/`row` surfaces. */
  harnessLabel?: string;
  /** Preferred popover direction (`up` default for composer; `down` for settings fields). */
  popoverPlacement?: 'up' | 'down';
  /** Advertise the composer's Ctrl+T effort shortcut (default true; off outside the composer). */
  effortShortcut?: boolean;
  /** Disables both halves (e.g. while settings are still loading or inheriting). */
  disabled?: boolean;
}

export function ModelEffortCapsule(props: ModelEffortCapsuleProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const pickerId = createUniqueId();
  const effortId = createUniqueId();
  let modelTrigger!: HTMLButtonElement;
  let effortTrigger!: HTMLButtonElement;
  const harness = () =>
    props.harnesses.find((item) => item.inUse) ??
    props.harnesses.find((item) => item.id === props.activeHarnessId);
  const modelName = () =>
    props.modelName ??
    props.models.find(
      (item) =>
        item.modelId === props.selectedModelId && item.providerId === props.selectedProviderId,
    )?.displayName;
  /** A list row has little room: "Anthropic: Claude Opus" goes without its maker, which the tooltip keeps. */
  const shownName = () =>
    props.surface === 'row' ? modelName()?.replace(/^[^:]{1,24}: (?=\S)/, '') : modelName();
  // Screen readers get "Model: X"; the visible tooltip is just the model's name.
  const modelLabel = () => {
    const name = modelName();
    return name
      ? t('chat.composer.model.trigger', { model: name })
      : t('chat.composer.model.label');
  };
  const modelTooltip = () => modelName() ?? t('chat.composer.model.label');
  const meta = () => effortMeta(effortIdAt(props.effort));
  // A picked level the current model doesn't take is dropped (back to Default), so the popover never
  // shows Auto while that level would still be sent with the next turn.
  createEffect(
    () => [props.effortLevels, props.effort] as const,
    ([levels, effort]) => {
      if (levels && levels.length > 0 && effort > 0 && !levels.includes(effortIdAt(effort))) {
        props.onEffortChange(0);
      }
    },
  );
  const effortOff = () => props.effortDisabled === true || props.disabled === true;
  const shortcut = () => props.effortShortcut !== false && !effortOff();
  const openEffort = () => props.effortOpen && !effortOff();

  const isFormSurface = () => props.surface === 'field' || props.surface === 'row';
  const placement = () => props.popoverPlacement ?? (isFormSurface() ? 'down' : 'up');
  const effectiveHotkeys = useOptionalAppHotkeys();
  const formatAria = createFormatForAria();
  const formatDisplay = createFormatForDisplay();
  const effortHotkey = () =>
    effectiveHotkeys()?.['composer.effort'] ?? appHotkeys['composer.effort'];
  const formatEffortAria = (): string | undefined => {
    const binding = effortHotkey()?.hotkey;
    return binding ? formatAria(binding) : undefined;
  };
  const formatEffortDisplay = (): string | undefined => {
    const binding = effortHotkey()?.hotkey;
    return binding ? formatDisplay(binding) : undefined;
  };

  return (
    <div
      class="ura-cmp-capsule"
      data-surface={props.surface && props.surface !== 'composer' ? props.surface : undefined}
    >
      <div class="ura-cmp-anchor ura-cmp-model-anchor">
        <button
          type="button"
          ref={modelTrigger}
          class="ura-cmp-capsule-btn"
          data-half="model"
          disabled={props.disabled}
          aria-haspopup="dialog"
          aria-expanded={props.pickerOpen ? 'true' : 'false'}
          aria-controls={props.pickerOpen ? pickerId : undefined}
          aria-label={modelLabel()}
          title={modelTooltip()}
          onClick={() => {
            props.setEffortOpen(false);
            props.setPickerOpen(!props.pickerOpen);
          }}
        >
          <Show when={modelName() || !props.placeholder}>
            <span class="ura-cmp-trigger-icon" aria-hidden="true">
              <HarnessIcon id={harness()?.id ?? ''} />
            </span>
          </Show>
          <span class="ura-cmp-capsule-model">
            {shownName() ?? props.placeholder ?? t('chat.composer.model.label')}
          </span>
          <Show when={isFormSurface() && props.harnessLabel}>
            {(label) => <span class="ura-cmp-capsule-harness">{label()}</span>}
          </Show>
          <Show when={isFormSurface()}>
            <ChevronDown
              class="ura-cmp-field-chevron stroke-icon"
              data-open={props.pickerOpen ? 'true' : 'false'}
              aria-hidden="true"
            />
          </Show>
        </button>
        <ModelPicker
          id={pickerId}
          anchor={() => modelTrigger}
          align={props.surface === 'row' ? 'start' : undefined}
          placement={placement()}
          harnesses={props.harnesses}
          activeHarnessId={props.activeHarnessId}
          models={props.models}
          selectedModelId={props.selectedModelId}
          selectedProviderId={props.selectedProviderId}
          onSelectTab={props.onSelectTab}
          onSelectModel={props.onSelectModel}
          onToggleFavorite={props.onToggleFavorite}
          onAddProvider={props.onAddProvider}
          onOpenProviders={props.onOpenProviders}
          onOpenHarnesses={props.onOpenHarnesses}
          selectedEffort={effortIdAt(props.effort)}
          onSelectEffort={
            // Each row's own levels decide; the current model's effort setting doesn't hide them.
            props.disabled
              ? undefined
              : (harnessId, modelId, effort, providerId) => {
                  if (providerId) props.onSelectModel(harnessId, modelId, providerId);
                  else props.onSelectModel(harnessId, modelId);
                  props.onEffortChange(EFFORT_LEVEL_IDS.indexOf(effort));
                }
          }
          open={props.pickerOpen}
          onClose={() => props.setPickerOpen(false)}
        />
      </div>
      <div class="ura-cmp-anchor">
        <button
          type="button"
          ref={effortTrigger}
          class="ura-cmp-capsule-btn"
          data-half="effort"
          disabled={effortOff()}
          aria-haspopup="dialog"
          aria-expanded={openEffort() ? 'true' : 'false'}
          aria-controls={openEffort() ? effortId : undefined}
          aria-keyshortcuts={shortcut() ? formatEffortAria() : undefined}
          aria-label={t('chat.composer.effort.trigger', { level: t(meta().labelKey) })}
          data-shortcut={shortcut() ? formatEffortDisplay() : undefined}
          data-tooltip={t(
            props.effortDisabled
              ? 'chat.composer.effort.unsupported'
              : 'chat.composer.effort.trigger',
            { level: t(meta().labelKey) },
          )}
          onClick={() => {
            props.setPickerOpen(false);
            props.setEffortOpen(!openEffort());
          }}
        >
          <span
            class={`ura-cmp-trigger-icon ura-cmp-effort-icon ${meta().toneClass}`}
            aria-hidden="true"
          >
            <EffortDial level={EFFORT_LEVEL_IDS.indexOf(effortIdAt(props.effort))} />
          </span>
          <span class={`ura-cmp-effort-label ${meta().toneClass}`}>{t(meta().labelKey)}</span>
          <Show when={isFormSurface()}>
            <ChevronDown
              class="ura-cmp-field-chevron stroke-icon"
              data-open={openEffort() ? 'true' : 'false'}
              aria-hidden="true"
            />
          </Show>
        </button>
        <EffortPopover
          id={effortId}
          anchor={() => effortTrigger}
          placement={placement()}
          showShortcut={props.effortShortcut !== false}
          shortcutLabel={formatEffortDisplay() ?? null}
          open={openEffort()}
          onClose={() => props.setEffortOpen(false)}
          levels={props.effortLevels ?? EFFORT_SLIDER_LEVELS.map((level) => level.id)}
          value={props.effort === 0 ? undefined : effortIdAt(props.effort)}
          {...(props.defaultEffort !== undefined ? { defaultValue: props.defaultEffort } : {})}
          onChange={(level) =>
            props.onEffortChange(
              Math.max(0, (EFFORT_LEVEL_IDS as readonly string[]).indexOf(level ?? 'default')),
            )
          }
        />
      </div>
    </div>
  );
}
