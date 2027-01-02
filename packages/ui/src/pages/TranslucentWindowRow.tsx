import type { JSX } from '@solidjs/web';
import { createSignal, onCleanup, Show } from 'solid-js';
import type { DesktopSettingsPort } from '../lib/desktop-settings';
import { applyTranslucentWindow } from '../lib/translucent-window';
import { Button, Switch, usePrimitiveTranslate } from '../primitives';
import { InlineAlert } from '../primitives/controls';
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
  const [loadFailed, setLoadFailed] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  let closed = false;
  let loadSeq = 0;

  onCleanup(() => {
    closed = true;
  });

  const root = (): HTMLElement => props.themeRoot ?? document.documentElement;

  const load = (resetError = false): void => {
    const seq = ++loadSeq;
    if (resetError) setLoadFailed(false);
    void props.port.load().then(
      (settings) => {
        if (closed || seq !== loadSeq) return;
        setChecked(settings.translucentWindow);
        applyTranslucentWindow(root(), settings.translucentWindow);
        setReady(true);
      },
      () => {
        if (closed || seq !== loadSeq) return;
        setReady(false);
        setLoadFailed(true);
      },
    );
  };
  load();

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
          if (closed) return;
          setChecked(next.translucentWindow);
          applyTranslucentWindow(root(), next.translucentWindow);
        },
        () => {
          if (closed) return;
          setChecked(before);
          applyTranslucentWindow(root(), before);
          setFailed(true);
        },
      )
      .finally(() => {
        if (!closed) setSaving(false);
      });
  };

  return (
    <>
      <Show when={loadFailed()}>
        <InlineAlert
          message={t('general.desktop.loadFailed')}
          action={
            <Button size="xs" variant="secondary" onClick={() => load(true)}>
              {t('appearance.retry')}
            </Button>
          }
        />
      </Show>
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
    </>
  );
}

/** Transparency toggles for Appearance → Accessibility (reduced transparency + OS window backdrop). */
export function AppearanceTransparencyRows(props: {
  readonly fields: AppearanceFields;
  readonly desktop?: DesktopSettingsPort;
  readonly themeRoot?: HTMLElement;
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
      <Show when={props.desktop}>
        {(d) => <TranslucentWindowRow port={d()} themeRoot={props.themeRoot} />}
      </Show>
    </>
  );
}
