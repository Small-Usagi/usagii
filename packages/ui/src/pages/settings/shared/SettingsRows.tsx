/** Rows and sections several Settings pages share. */
import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, Show, untrack } from 'solid-js';
import { HoldToConfirmButton } from '../../../primitives/controls';
import { Input } from '../../../primitives/controls/Input';
import {
  PropertyGroup,
  PropertyIcon,
  PropertyRow,
  PropertySection,
} from '../../../primitives/form';
import { CircleCheck, RotateCcw, type Sun, Trash2 } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';

export type RowGlyph = typeof Sun;

/** Leading icon tile for a row. */
export const rowIcon = (glyph: RowGlyph) => <PropertyIcon glyph={glyph} />;

/** "Signed in" as part of a status line. */
export function SignedIn(): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <span class="ura-set-signed-in">
      <CircleCheck class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
      {t('settingsShared.signedIn')}
    </span>
  );
}

/** Whether a name is 1 to 80 characters. */
export const isName = (value: string): boolean => value !== '' && value.length <= 80;

/** A setting row around one text field. Saves on Enter or on leaving it; a value that fails the check is not saved. */
export function FieldRow(props: {
  readonly label: string;
  readonly description: string;
  readonly settingId: string;
  readonly glyph: RowGlyph;
  readonly value: string;
  readonly type?: 'text' | 'url' | 'password';
  readonly placeholder?: string;
  readonly monospace?: boolean;
  /** An error the page found, e.g. when adding with an empty field. */
  readonly error?: string;
  readonly validate?: (value: string) => string | undefined;
  readonly onSave: (value: string) => void;
  /** Every keystroke, for pages that read the field before it is left. */
  readonly onDraft?: (value: string) => void;
  readonly children?: JSX.Element;
}) {
  const [draft, setDraft] = createSignal(untrack(() => props.value));
  const [ownError, setOwnError] = createSignal<string>();
  createEffect(
    () => props.value,
    (value) => {
      setDraft(value);
      setOwnError(undefined);
    },
  );
  const error = () => ownError() ?? props.error;
  const save = (event: Event) => {
    const typed = (event.target as HTMLInputElement).value?.trim();
    if (typed === undefined || typed === props.value) return;
    const problem = props.validate?.(typed);
    setOwnError(problem);
    if (problem === undefined) props.onSave(typed);
  };
  return (
    <PropertyRow
      label={props.label}
      description={
        <span role="status">
          <Show when={error()} fallback={props.description}>
            {(message) => <span class="ura-set-error-text">{message()}</span>}
          </Show>
        </span>
      }
      settingId={props.settingId}
      leading={rowIcon(props.glyph)}
    >
      {props.children}
      <div
        class="ura-set-homepage-field"
        data-invalid={error() ? 'true' : undefined}
        onFocusOut={(event) => {
          if (event.target instanceof HTMLInputElement) save(event);
        }}
      >
        <Input
          label={props.label}
          hideLabel
          type={props.type ?? 'text'}
          revealable={props.type === 'password'}
          monospace={props.monospace}
          spellcheck={false}
          autocomplete="off"
          placeholder={props.placeholder}
          value={draft()}
          onInput={(value) => {
            setOwnError(undefined);
            setDraft(value);
            props.onDraft?.(value.trim());
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') save(event);
          }}
        />
      </div>
    </PropertyRow>
  );
}

/** The search every list page uses, sized like the one on Keybindings. */
export function SearchField(props: {
  readonly label: string;
  readonly value: string;
  readonly onInput: (value: string) => void;
}) {
  return (
    <div class="ura-set-search">
      <Input
        label={props.label}
        hideLabel
        type="search"
        clearable
        placeholder={props.label}
        value={props.value}
        onInput={(value) => props.onInput(value)}
      />
    </div>
  );
}

/**
 * The last section of a page: one titled card whose hold button resets, deletes or removes everything above it.
 * `delete` and `remove` are red and do not come back.
 */
export function ResetSection(props: {
  readonly id: string;
  readonly action?: 'reset' | 'delete' | 'remove';
  /** Section heading, when the action's own one does not cover the rows. */
  readonly title?: string;
  readonly label: string;
  readonly description: string;
  readonly ariaLabel: string;
  readonly disabled?: boolean;
  /** Rows above the hold button's. */
  readonly children?: JSX.Element;
  readonly onConfirm: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const action = () => props.action ?? 'reset';
  const resets = () => action() === 'reset';
  const title = () => props.title ?? t(`settingsShared.${action()}.title`);
  return (
    <PropertySection id={`reset-${props.id}`} title={title()}>
      <PropertyGroup label={title()}>
        {props.children}
        <PropertyRow
          label={props.label}
          description={<span role="status">{props.description}</span>}
          settingId={`${props.id}.reset`}
          leading={rowIcon(resets() ? RotateCcw : Trash2)}
        >
          <HoldToConfirmButton
            variant={resets() ? 'secondary' : 'destructive'}
            label={t(`settingsShared.${action()}.hold`)}
            ariaLabel={props.ariaLabel}
            holdingLabel={t('settingsShared.holding')}
            confirmedLabel={t(`settingsShared.${action()}.done`)}
            resetAfterMs={resets() ? 1200 : undefined}
            disabled={props.disabled}
            onConfirm={() => props.onConfirm()}
          />
        </PropertyRow>
      </PropertyGroup>
    </PropertySection>
  );
}
