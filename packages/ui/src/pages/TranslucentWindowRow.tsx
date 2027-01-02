import type { JSX } from '@solidjs/web';
import { createSignal, Show } from 'solid-js';
import type { DesktopSettingsPort } from '../lib/desktop-settings';
import { applyTranslucentWindow } from '../lib/translucent-window';
import { Switch, usePrimitiveTranslate } from '../primitives';
import { PropertyIcon, PropertyRow } from '../primitives/form';
import { Transparency } from '../primitives/icon';
import { AppearanceToggle } from './AppearanceControls';
import type { AppearanceFields } from './appearance-fields';

/**
 * Settings → Appearance toggle for the native translucent window backdrop
 * (Mica Alt on Windows 11, vibrancy on macOS).
 */
export function TranslucentWindowRow(props: {
  readonly port: DesktopSettingsPort;
  readonly themeRoot?: HTMLElement;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [checked, setChecked] = createSignal(true);
  const [ready, setReady] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [failed, setFailed] = createSignal(false);

  const root = (): HTMLElement => props.themeRoot ?? document.documentElement;

  void props.port.load().then(
    (settings) => {
      setChecked(settings.translucentWindow);
      applyTranslucentWindow(root(), settings.translucentWindow);
      setReady(true);
    },
    () => {
      setReady(false);
    },
  );

  const onChange = (on: boolean): void => {
    const before = checked();
    setFailed(false);
    setSaving(true);
    setChecked(on);
    applyTranslucentWindow(root(), on);
    void props.port
      .update({ translucentWindow: on })
      .then(
        (next) => {
          setChecked(next.translucentWindow);
          applyTranslucentWindow(root(), next.translucentWindow);
        },
        () => {
          setChecked(before);
          applyTranslucentWindow(root(), before);
          setFailed(true);
        },
      )
      .finally(() => setSaving(false));
  };

  return (
    <PropertyRow
      label={t('appearance.translucentWindow.label')}
      description={t('appearance.translucentWindow.info')}
      settingId="appearance.translucentWindow"
      leading={<PropertyIcon glyph={Transparency} />}
    >
      <Switch
        ariaLabel={t('appearance.translucentWindow.label')}
        checked={checked()}
        disabled={!ready() || saving()}
        error={failed() ? t('general.desktop.saveFailed') : undefined}
        onChange={onChange}
      />
    </PropertyRow>
  );
}

/** Transparency toggles for Appearance → Accessibility (reduced transparency + OS window backdrop). */
export function AppearanceTransparencyRows(props: {
  readonly fields: AppearanceFields;
  readonly desktop?: DesktopSettingsPort;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <>
      <AppearanceToggle
        fields={props.fields}
        name="reduceTransparency"
        glyph={Transparency}
        settingId="appearance.reduceTransparency"
        label={t('appearance.reduceTransparency.label')}
        description={t('appearance.reduceTransparency.info')}
      />
      <Show when={props.desktop}>{(d) => <TranslucentWindowRow port={d()} />}</Show>
    </>
  );
}
