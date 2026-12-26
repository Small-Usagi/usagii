/** The browser settings an app and a project share: the homepage field and the list of screen sizes. */
import type { JSX } from '@solidjs/web';
import {
  BROWSER_DEVICE_PRESET_GROUPS,
  browserSettingsSchema,
  RESPONSIVE_DEVICE_ID,
} from '@usagii/shared';
import { createEffect, createSignal, Show, untrack } from 'solid-js';
import type { CatalogKey } from '../../../i18n/types';
import { Input } from '../../../primitives/controls/Input';
import { PropertyRow } from '../../../primitives/form';
import { Home } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { rowIcon } from './SettingsRows';

export const DEFAULT_HOMEPAGE = browserSettingsSchema.parse({}).homepage;

/** `github.com` and `localhost:3000` are what people type; add the scheme they left out. */
function withScheme(raw: string): string {
  const text = raw.trim();
  if (text === '' || /^[a-z][a-z\d+.-]*:\/\//i.test(text)) return text;
  return `${/^(localhost|127\.|\[::1\])/i.test(text) ? 'http' : 'https'}://${text}`;
}

export const screenSizeOptions = (t: ReturnType<typeof usePrimitiveTranslate>) => [
  { value: RESPONSIVE_DEVICE_ID as string, label: t('browserPage.screenSize.fit') },
  ...BROWSER_DEVICE_PRESET_GROUPS.flatMap((group) =>
    group.presets.map((preset) => ({
      value: preset.presetId as string,
      label: t(preset.labelKey as CatalogKey),
      group: t(group.labelKey as CatalogKey),
      detail: `${preset.viewportWidth} \u00d7 ${preset.viewportHeight}`,
    })),
  ),
];

/** The homepage. Saves on Enter or on leaving the field; an address that can't be opened is not saved. */
export function HomepageRow(props: {
  readonly settingId: string;
  readonly description: string;
  readonly value: string;
  /** An empty field means the page Usagii starts with. */
  readonly onSave: (homepage: string) => string;
  /** The way back to the default or the app's page; call `clear` to drop a typing error. */
  readonly back?: (clear: () => void) => JSX.Element;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [draft, setDraft] = createSignal(untrack(() => props.value));
  const [error, setError] = createSignal<string>();
  // Reset or changed elsewhere: show what is saved now.
  createEffect(
    () => props.value,
    (value) => {
      setDraft(value);
      setError(undefined);
    },
    { defer: true },
  );
  const save = (typed: string): void => {
    if (typed === props.value) return;
    const wanted = withScheme(typed) || DEFAULT_HOMEPAGE;
    const parsed = browserSettingsSchema.safeParse({ homepage: wanted });
    const result = parsed.success ? props.onSave(parsed.data.homepage) : 'invalid';
    if (result === 'saved') {
      setError(undefined);
      setDraft(props.value);
    } else {
      setError(
        t(
          result === 'invalid' ? 'browserPage.homepage.invalid' : 'browserPage.homepage.saveFailed',
        ),
      );
    }
  };
  return (
    <PropertyRow
      label={t('browserPage.homepage.label')}
      description={
        <span role="status">
          <Show when={error()} fallback={props.description}>
            {(message) => <span class="ura-set-error-text">{message()}</span>}
          </Show>
        </span>
      }
      settingId={props.settingId}
      leading={rowIcon(Home)}
    >
      <div class="ura-set-homepage">
        {props.back?.(() => {
          setError(undefined);
          setDraft(props.value);
        })}
        <div
          class="ura-set-homepage-field"
          data-invalid={error() ? 'true' : undefined}
          onFocusOut={(event) => save((event.target as HTMLInputElement).value ?? draft())}
        >
          <Input
            label={t('browserPage.homepage.label')}
            hideLabel
            type="url"
            spellcheck={false}
            autocomplete="off"
            value={draft()}
            onInput={(next) => {
              setError(undefined);
              setDraft(next);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') save((event.target as HTMLInputElement).value);
            }}
          />
        </div>
      </div>
    </PropertyRow>
  );
}
