/** What the pages that edit a skill, command, agent or role share: name and description, the settings card, the text, and saving. */
import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { useInstructionTags } from '../../../features/composer/instruction-tags';
import { isModKey } from '../../../lib/platform';
import { Button } from '../../../primitives/controls/Button';
import { Textarea } from '../../../primitives/controls/Textarea';
import { PropertyGroup, PropertyRow, StickyActionBar, TitleInput } from '../../../primitives/form';
import { FileText, Pencil } from '../../../primitives/icon';
import { MarkdownEditor, type MarkdownVariable } from '../../../primitives/markdown-editor';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { rowIcon } from './SettingsRows';

interface EditorField {
  readonly label: string;
  readonly info?: string;
  readonly value: string;
  readonly placeholder?: string;
  readonly error?: string;
  readonly onInput: (value: string) => void;
}

/** The card at the top of the page: the name as its title, and the description under it. */
export function ItemIdentity(props: {
  readonly label: string;
  /** Anchor prefix for settings search, such as `skills`. */
  readonly settingId: string;
  /** The sign typed before the name: `$` or `/`. */
  readonly sign: string;
  readonly name: EditorField;
  readonly description: EditorField & { readonly maxLength?: number };
  readonly isNew?: boolean;
  readonly disabled?: boolean;
  readonly onKeyDown: (event: KeyboardEvent) => void;
}): JSX.Element {
  return (
    <div class="ura-set-identity">
      <PropertyGroup label={props.label}>
        <PropertyRow
          layout="stacked"
          label={props.name.label}
          description={props.name.info}
          settingId={`${props.settingId}.name`}
          leading={rowIcon(Pencil)}
        >
          <TitleInput
            label={props.name.label}
            prefix={props.sign}
            value={props.name.value}
            placeholder={props.name.placeholder}
            error={props.name.error}
            disabled={props.disabled}
            autofocus={props.isNew}
            onInput={props.name.onInput}
            onKeyDown={props.onKeyDown}
          />
        </PropertyRow>
        <PropertyRow
          layout="stacked"
          label={props.description.label}
          description={props.description.info}
          settingId={`${props.settingId}.description`}
          leading={rowIcon(FileText)}
        >
          <Textarea
            label={props.description.label}
            hideLabel
            value={props.description.value}
            placeholder={props.description.placeholder}
            error={props.description.error}
            maxLength={props.description.maxLength}
            showCountFrom={(props.description.maxLength ?? 0) - 100}
            disabled={props.disabled}
            onInput={props.description.onInput}
            onKeyDown={props.onKeyDown}
          />
        </PropertyRow>
      </PropertyGroup>
    </div>
  );
}

/** The rows that take effect at once, unlike the text, which waits for Save. */
export function ItemOptions(props: {
  readonly note?: string;
  readonly children: JSX.Element;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <section class="ura-set-section">
      <h3 class="ura-set-section-title">{t('settingsShared.options.title')}</h3>
      <PropertyGroup label={t('settingsShared.options.title')}>{props.children}</PropertyGroup>
      <Show when={props.note}>
        <p class="ura-set-section-note">{props.note}</p>
      </Show>
    </section>
  );
}

/** The Markdown text of the edited thing under its own heading. */
export function ItemText(props: {
  readonly field: EditorField & { readonly maxLength?: number };
  /** Anchor for settings search. */
  readonly settingId?: string;
  readonly variables?: readonly MarkdownVariable[];
  readonly readOnly?: boolean;
  readonly disabled?: boolean;
  readonly onKeyDown?: (event: KeyboardEvent) => void;
}): JSX.Element {
  const addon = useInstructionTags();
  return (
    <section class="ura-set-section" data-setting-id={props.settingId}>
      <h3 class="ura-set-section-title">{props.field.label}</h3>
      <MarkdownEditor
        label={props.field.label}
        value={props.field.value}
        placeholder={props.field.placeholder}
        helperText={props.field.info}
        error={props.field.error}
        maxLength={props.field.maxLength}
        showCountFrom={(props.field.maxLength ?? 0) - 1000}
        variables={props.variables}
        addon={addon}
        readOnly={props.readOnly}
        disabled={props.disabled}
        onInput={props.field.onInput}
        onKeyDown={props.onKeyDown}
      />
    </section>
  );
}

/** Floats over the page while there is something to save; an error takes the place of "Not saved yet". */
export function ItemSaveBar(props: {
  readonly dirty: boolean;
  readonly canSave: boolean;
  readonly error?: string;
  readonly onDiscard: () => void;
  readonly onSave: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <StickyActionBar
      visible={props.dirty}
      label={props.error ?? t('settingsShared.unsaved')}
      ariaLabel={t('settingsShared.unsaved')}
      actions={
        <>
          <Button variant="ghost" onClick={() => props.onDiscard()}>
            {t('settingsShared.discard')}
          </Button>
          <Button variant="primary" disabled={!props.canSave} onClick={() => props.onSave()}>
            {t('settingsShared.save')}
          </Button>
        </>
      }
    />
  );
}

/** Runs `save` on Mod+S from any field of the page. */
export const onSaveKey =
  (save: () => void) =>
  (event: KeyboardEvent): void => {
    if (event.key.toLowerCase() !== 's' || !isModKey(event)) return;
    event.preventDefault();
    save();
  };
