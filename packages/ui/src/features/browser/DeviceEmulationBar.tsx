import type { JSX } from '@solidjs/web';
import {
  BROWSER_DEVICE_PRESET_GROUPS,
  DEFAULT_BAR_DEVICES,
  type DeviceDescriptor,
  FOLDABLE_DEVICES,
  RESPONSIVE_DEVICE,
} from '@usagii/shared';
import { createMemo, createSignal, Show, useContext } from 'solid-js';
import type { CatalogKey, SupportedLocale } from '../../i18n/types';
import { AppSettingsContext } from '../../lib/app-settings';
import {
  type DeviceControl,
  PREVIEW_SIZE_MAX,
  PREVIEW_SIZE_MIN,
  RESPONSIVE_PREVIEW_ID,
} from '../../lib/preview-session';
import { ExpandingChoiceBar } from '../../primitives';
import { PillButton } from '../../primitives/controls/PillButton';
import { SegmentedControl } from '../../primitives/controls/SegmentedControl';
import { UnstyledInput } from '../../primitives/controls/UnstyledInput';
import {
  BookOpen,
  Hand,
  Laptop,
  Monitor,
  Moon,
  RotateCwSquare,
  Smartphone,
  Sun,
  Tablet,
} from '../../primitives/icon';
import { UNIVERSAL_PILL_FIELD_CLASS, usePrimitiveTranslate } from '../../primitives/shared';

type Scheme = 'system' | 'light' | 'dark';
type Dimension = 'width' | 'height';

const GROUP_ICONS = [Smartphone, Tablet, Laptop] as const;

/** The outer screen's preset stands for a foldable in the bar, also while the device is unfolded. */
const barPreset = (presetId: string): string =>
  FOLDABLE_DEVICES.find(({ unfolded }) => unfolded === presetId)?.folded ?? presetId;

/**
 * Device, size, touch and color scheme of a browser tab. Nothing in it opens a popover: the native page
 * below would have to hide for one. Starred devices are the app's `browser` setting.
 */
export function DeviceEmulationBar(props: {
  readonly id: string;
  readonly control: DeviceControl;
  readonly locale?: SupportedLocale;
  readonly paneSize?: { readonly width: number; readonly height: number };
  readonly fitScale: number;
  readonly disabled: boolean;
  readonly scheme: Scheme;
  readonly schemeDisabled: boolean;
  readonly onSchemeChange: (scheme: Scheme) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const device = () => props.control.device();
  const responsive = () => device().presetId === RESPONSIVE_PREVIEW_ID;
  const settings = useContext(AppSettingsContext)?.setting('browser');
  const foldable = () =>
    FOLDABLE_DEVICES.find(({ folded }) => folded === barPreset(device().presetId));
  const unfolded = () => device().presetId === foldable()?.unfolded;
  const option = (preset: DeviceDescriptor) => {
    const label = t(preset.labelKey as CatalogKey);
    return {
      value: preset.presetId,
      label,
      shortLabel: label.replace(/^(iPhone|iPad) /, ''),
      detail: `${preset.viewportWidth} × ${preset.viewportHeight}`,
    };
  };
  const groups = createMemo(() =>
    BROWSER_DEVICE_PRESET_GROUPS.map((group, index) => ({
      id: group.labelKey,
      label: t(group.labelKey as CatalogKey),
      icon: () => {
        const Glyph = GROUP_ICONS[index] ?? Monitor;
        return <Glyph aria-hidden="true" class="size-4 stroke-icon" />;
      },
      options: group.presets
        .filter(({ presetId }) => barPreset(presetId) === presetId)
        .map((preset) => option(preset)),
    })),
  );
  const dimension = (axis: Dimension) => {
    if (responsive() && props.paneSize) return props.paneSize[axis];
    return axis === 'width' ? device().viewportWidth : device().viewportHeight;
  };

  function SizeInput(input: { readonly axis: Dimension }): JSX.Element {
    const value = () => dimension(input.axis);
    const [draft, setDraft] = createSignal<string>();
    const reset = (field: HTMLInputElement) => {
      setDraft(undefined);
      field.value = String(value());
    };
    const commit = (field: HTMLInputElement) => {
      if (draft() !== undefined && field.valueAsNumber !== value()) {
        const other = dimension(input.axis === 'width' ? 'height' : 'width');
        const bounded = Math.max(PREVIEW_SIZE_MIN, Math.min(PREVIEW_SIZE_MAX, other));
        const measured = field.valueAsNumber;
        props.control.setDeviceSize(
          input.axis === 'width' ? measured : bounded,
          input.axis === 'height' ? measured : bounded,
        );
      }
      reset(field);
    };
    return (
      <UnstyledInput
        type="number"
        inputmode="numeric"
        min={PREVIEW_SIZE_MIN}
        max={PREVIEW_SIZE_MAX}
        step="1"
        aria-label={t(input.axis === 'width' ? 'preview.device.width' : 'preview.device.height')}
        disabled={props.disabled}
        variant="bare-numeric"
        value={draft() ?? value()}
        onInput={(event) => setDraft(event.currentTarget.value)}
        onBlur={(event) => commit(event.currentTarget)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            event.stopPropagation();
            commit(event.currentTarget);
          } else if (event.key === 'Escape' && draft() !== undefined) {
            event.stopPropagation();
            reset(event.currentTarget);
          }
        }}
      />
    );
  }

  const schemeOptions = [
    { value: 'system', label: 'preview.device.schemeAuto', icon: Monitor },
    { value: 'light', label: 'preview.browser.themeLight', icon: Sun },
    { value: 'dark', label: 'preview.browser.themeDark', icon: Moon },
  ] as const;

  const schemeSegmentOptions = createMemo(() =>
    schemeOptions.map((item) => ({
      value: item.value,
      label: (
        <span title={t(item.label)} class="inline-flex">
          <item.icon aria-hidden="true" class="size-3 stroke-icon" />
          <span class="sr-only">{t(item.label)}</span>
        </span>
      ),
    })),
  );

  return (
    <div id={props.id} class="ura-emulation-bar ura-divider-b" data-device-emulation-bar="true">
      <ExpandingChoiceBar
        ariaLabel={t('preview.device.label')}
        lead={{
          value: RESPONSIVE_DEVICE.presetId,
          label: t('preview.device.fit'),
          detail: t('preview.device.fitPane'),
        }}
        groups={groups()}
        value={barPreset(device().presetId)}
        pinned={settings?.value().barDevices ?? DEFAULT_BAR_DEVICES}
        allLabel={t('preview.device.all')}
        pinLabel={(name) => t('preview.device.keep', { name })}
        disabled={props.disabled}
        pinsDisabled={!settings?.ready()}
        onChange={(presetId) => props.control.selectDevice(presetId)}
        onPinnedChange={(pinned) => void settings?.save({ barDevices: [...pinned] })}
      >
        <div class={`ura-emulation-size ${UNIVERSAL_PILL_FIELD_CLASS} border-border-subtle`}>
          <SizeInput axis="width" />
          <span aria-hidden="true" class="text-caption text-fg-muted">
            ×
          </span>
          <SizeInput axis="height" />
        </div>
        <PillButton
          compact
          iconOnly
          variant="secondary"
          ariaLabel={t('preview.device.rotate')}
          title={t('preview.device.rotate')}
          disabled={props.disabled || responsive()}
          onClick={() => props.control.rotateDevice()}
        >
          <RotateCwSquare aria-hidden="true" class="size-3 shrink-0 stroke-icon" />
        </PillButton>
        <PillButton
          compact
          iconOnly
          variant="secondary"
          ariaLabel={t('preview.device.touch')}
          title={t('preview.device.touch')}
          ariaPressed={device().hasTouch}
          disabled={props.disabled}
          onClick={() => props.control.toggleTouch()}
        >
          <Hand aria-hidden="true" class="size-3 shrink-0 stroke-icon" />
        </PillButton>
        <Show when={foldable()}>
          {(pair) => (
            <PillButton
              compact
              iconOnly
              variant="secondary"
              ariaLabel={t('preview.device.unfold')}
              title={t('preview.device.unfold')}
              ariaPressed={unfolded()}
              disabled={props.disabled}
              onClick={() =>
                props.control.selectDevice(unfolded() ? pair().folded : pair().unfolded)
              }
            >
              <BookOpen aria-hidden="true" class="size-3 shrink-0 stroke-icon" />
            </PillButton>
          )}
        </Show>
        <span
          class="ura-emulation-scale shrink-0 font-ui tabular-nums text-caption text-fg-muted"
          title={t('preview.device.scale')}
        >
          <span class="sr-only">{t('preview.device.scale')} </span>
          {new Intl.NumberFormat(props.locale, { style: 'percent' }).format(props.fitScale)}
        </span>
        <div class="ura-emulation-scheme text-caption">
          <SegmentedControl<Scheme>
            compact
            ariaLabel={t('preview.browser.theme')}
            options={schemeSegmentOptions()}
            value={props.scheme}
            disabled={props.disabled || props.schemeDisabled}
            onChange={props.onSchemeChange}
          />
        </div>
      </ExpandingChoiceBar>
    </div>
  );
}
