/** Text-field rows and the custom-endpoint form of the Model providers mock. */
import type { JSX } from '@solidjs/web';
import type { ProviderApiStyle } from '@usagii/shared';
import { createSignal, createStore, Show, untrack } from 'solid-js';
import { Button, Input, SegmentedControl } from '../../components/primitives';
import { validateBaseUrl } from '../../pages/CustomEndpoints';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import { Code, Globe, ListTree, Lock, Pencil } from '../../primitives/icon';
import type { NewEndpoint } from './provider-mock';
import { type RowGlyph, rowIcon } from './row-icon';

export const API_STYLES: readonly { value: ProviderApiStyle; label: string }[] = [
  { value: 'openai', label: 'OpenAI' },
  { value: 'anthropic', label: 'Anthropic' },
];

export function addressError(value: string): string | undefined {
  const code = validateBaseUrl(value);
  if (code === undefined) return undefined;
  return code === 'https_required'
    ? 'Use https, or http for localhost only.'
    : 'Use a full address, like https://example.com/v1.';
}

export const pathError = (value: string): string | undefined =>
  value === '' || /^\/[^\s?#]*$/.test(value) ? undefined : 'Start with a slash, like /v1/models.';

export const nameError = (value: string): string | undefined =>
  value === '' || value.length > 80 ? 'Use 1 to 80 characters.' : undefined;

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

export function ApiFormatRow(props: {
  readonly value: ProviderApiStyle;
  readonly onChange: (value: ProviderApiStyle) => void;
}) {
  return (
    <PropertyRow
      label="API format"
      description="The kind of requests the server understands."
      settingId="providers.apiStyle"
      leading={rowIcon(Code)}
    >
      <SegmentedControl
        ariaLabel="API format"
        value={props.value}
        options={API_STYLES}
        onChange={(value) => props.onChange(value)}
      />
    </PropertyRow>
  );
}

export type EndpointTemplate = Omit<NewEndpoint, 'key'>;

export function EndpointForm(props: {
  readonly template?: EndpointTemplate;
  readonly onAdd: (input: NewEndpoint) => void;
}) {
  const template = untrack(() => props.template);
  const [draft, setDraft] = createStore({
    name: template ? `${template.name} copy` : '',
    baseUrl: template?.baseUrl ?? '',
    apiStyle: template?.apiStyle ?? ('openai' as ProviderApiStyle),
    modelsPath: template?.modelsPath ?? '',
    key: '',
  });
  const [tried, setTried] = createSignal(false);
  const put = (key: 'name' | 'baseUrl' | 'modelsPath' | 'key') => (value: string) =>
    setDraft((next) => {
      next[key] = value;
    });
  const shown = (error: string | undefined) => (tried() ? error : undefined);
  return (
    <div class="ura-set-gallery ura-set-sections-single ura-set-form">
      <PropertyGroup label="Endpoint">
        <FieldRow
          label="Nickname"
          description="What you'll see in the model picker."
          settingId="providers.new.name"
          glyph={Pencil}
          value={draft.name}
          placeholder="Work gateway"
          error={shown(nameError(draft.name))}
          onSave={() => {}}
          onDraft={put('name')}
        />
        <FieldRow
          label="Address"
          description="Where the server is, on this computer or online."
          settingId="providers.new.baseUrl"
          glyph={Globe}
          type="url"
          value={draft.baseUrl}
          placeholder="https://example.com/v1"
          error={shown(addressError(draft.baseUrl))}
          onSave={() => {}}
          onDraft={put('baseUrl')}
        />
        <ApiFormatRow
          value={draft.apiStyle}
          onChange={(apiStyle) =>
            setDraft((next) => {
              next.apiStyle = apiStyle;
            })
          }
        />
        <FieldRow
          label="API key"
          description="Leave empty if the server doesn't need one."
          settingId="providers.new.key"
          glyph={Lock}
          type="password"
          value=""
          onSave={() => {}}
          onDraft={put('key')}
        />
        <FieldRow
          label="Model list path"
          description="Only if the server keeps its model list somewhere unusual."
          settingId="providers.new.modelsPath"
          glyph={ListTree}
          monospace
          value={draft.modelsPath}
          placeholder="/models"
          error={shown(pathError(draft.modelsPath))}
          onSave={() => {}}
          onDraft={put('modelsPath')}
        />
      </PropertyGroup>
      <footer class="ura-set-kb-footer">
        <Button
          variant="primary"
          onClick={() => {
            setTried(true);
            if (
              nameError(draft.name) ||
              addressError(draft.baseUrl) ||
              pathError(draft.modelsPath)
            ) {
              return;
            }
            props.onAdd({ ...draft, models: template?.models });
          }}
        >
          Add endpoint
        </Button>
      </footer>
    </div>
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
