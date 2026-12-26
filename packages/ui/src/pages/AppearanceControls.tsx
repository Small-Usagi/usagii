/** Rows shared by the pages over `AppearanceSettings` (General and Appearance). */
import type { JSX } from '@solidjs/web';
import type { AppearanceSettings } from '@usagii/shared';
import { Show } from 'solid-js';
import { appearanceErrorKey } from '../i18n/appearance-error';
import type { AppearanceSession } from '../lib/appearance-session';
import { InlineAlert } from '../primitives/controls';
import { Button } from '../primitives/controls/Button';
import { Switch } from '../primitives/controls/Switch';
import { PropertyIcon, PropertyRow } from '../primitives/form';
import type { Sun } from '../primitives/icon';
import { usePrimitiveTranslate } from '../primitives/shared';
import type { AppearanceFields } from './appearance-fields';

type ToggleKey = {
  [K in keyof AppearanceSettings]: AppearanceSettings[K] extends boolean ? K : never;
}[keyof AppearanceSettings];

/** One on/off setting. */
export function AppearanceToggle(props: {
  readonly fields: AppearanceFields;
  readonly name: ToggleKey;
  readonly glyph: typeof Sun;
  readonly settingId: string;
  readonly label: string;
  readonly description: string;
}): JSX.Element {
  return (
    <PropertyRow
      label={props.label}
      description={props.description}
      settingId={props.settingId}
      leading={<PropertyIcon glyph={props.glyph} />}
    >
      <Switch
        ariaLabel={props.label}
        checked={props.fields.settings()[props.name]}
        disabled={!props.fields.ready()}
        error={props.fields.errorFor(props.name)}
        onChange={(on) => props.fields.save(props.name, on)}
      />
    </PropertyRow>
  );
}

/** Shown when the settings could not be read, with a way to try again. */
export function AppearanceLoadError(props: { readonly session: AppearanceSession }): JSX.Element {
  const t = usePrimitiveTranslate();
  const message = (): string | undefined => {
    const code = props.session.errorCode();
    return props.session.errorOperation() === 'load' && code !== null
      ? t(appearanceErrorKey(code))
      : undefined;
  };
  return (
    <Show when={message()}>
      {(text) => (
        <div class="pb-4">
          <InlineAlert
            message={text()}
            action={
              <Button size="xs" variant="secondary" onClick={() => void props.session.load()}>
                {t('appearance.retry')}
              </Button>
            }
          />
        </div>
      )}
    </Show>
  );
}
