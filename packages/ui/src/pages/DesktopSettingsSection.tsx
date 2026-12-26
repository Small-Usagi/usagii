import type { JSX } from '@solidjs/web';
import { createSignal, Show } from 'solid-js';
import type { DesktopSettings, DesktopSettingsPort } from '../lib/desktop-settings';
import { InlineAlert } from '../primitives/controls';
import { Button } from '../primitives/controls/Button';
import { Switch } from '../primitives/controls/Switch';
import { PropertyGroup, PropertyIcon, PropertyRow, PropertySection } from '../primitives/form';
import { DownloadTray, Power } from '../primitives/icon';
import { usePrimitiveTranslate } from '../primitives/shared';

/**
 * Settings → General → Startup & tray. The host is asked again each time the page opens, because the startup
 * entry can also be switched off in Task Manager. A change shows at once and goes back if it could not be saved.
 */
export function DesktopSettingsSection(props: {
  readonly id: string;
  readonly port: DesktopSettingsPort;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [settings, setSettings] = createSignal<DesktopSettings | null>(null);
  const [loadFailed, setLoadFailed] = createSignal(false);
  const [failed, setFailed] = createSignal<keyof DesktopSettings | null>(null);
  const [saving, setSaving] = createSignal(false);

  const load = (): void => {
    void props.port.load().then(
      (next) => {
        setSettings(next);
        setLoadFailed(false);
      },
      () => setLoadFailed(true),
    );
  };
  load();

  const save = (name: keyof DesktopSettings, on: boolean): void => {
    const before = settings();
    if (before === null) return;
    setFailed(null);
    setSaving(true);
    setSettings({ ...before, [name]: on });
    void props.port
      .update({ [name]: on })
      .then(setSettings, () => {
        setSettings(before);
        setFailed(name);
      })
      .finally(() => setSaving(false));
  };

  const toggle = (name: keyof DesktopSettings, label: string): JSX.Element => (
    <Switch
      ariaLabel={label}
      checked={settings()?.[name] ?? false}
      disabled={settings() === null || saving()}
      error={failed() === name ? t('general.desktop.saveFailed') : undefined}
      onChange={(on) => save(name, on)}
    />
  );

  return (
    <PropertySection id={props.id} title={t('general.desktop.heading')}>
      <Show when={loadFailed()}>
        <InlineAlert
          message={t('general.desktop.loadFailed')}
          action={
            <Button size="xs" variant="secondary" onClick={load}>
              {t('appearance.retry')}
            </Button>
          }
        />
      </Show>
      <PropertyGroup label={t('general.desktop.heading')}>
        <PropertyRow
          label={t('general.openAtStartup.label')}
          description={t('general.openAtStartup.info')}
          settingId="general.openAtStartup"
          leading={<PropertyIcon glyph={Power} />}
        >
          {toggle('openAtStartup', t('general.openAtStartup.label'))}
        </PropertyRow>
        <PropertyRow
          label={t('general.closeToTray.label')}
          description={
            settings()?.closeToTray ? t('general.closeToTray.on') : t('general.closeToTray.off')
          }
          settingId="general.closeToTray"
          leading={<PropertyIcon glyph={DownloadTray} />}
        >
          {toggle('closeToTray', t('general.closeToTray.label'))}
        </PropertyRow>
      </PropertyGroup>
    </PropertySection>
  );
}
