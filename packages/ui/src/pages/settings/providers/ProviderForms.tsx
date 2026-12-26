/** The API format row and the custom endpoint form, also used to add a second account with a vendor. */
import type { JSX } from '@solidjs/web';
import type { EndpointModel, ProviderApiStyle, ProviderRecord } from '@usagii/shared';
import { createSignal, createStore, Show, untrack } from 'solid-js';
import type { ProviderSession } from '../../../lib/provider-session';
import { Button } from '../../../primitives/controls/Button';
import { SegmentedControl } from '../../../primitives/controls/SegmentedControl';
import { PropertyGroup, PropertyRow } from '../../../primitives/form';
import { Code, Globe, ListTree, Lock, Pencil } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { endpointError } from '../../CustomEndpoints';
import { FieldRow, isName, rowIcon } from '../shared/SettingsRows';
import { addressError, keyHarnesses, pathError } from './provider-data';

export const API_STYLES: readonly { value: ProviderApiStyle; label: string }[] = [
  { value: 'openai', label: 'OpenAI' },
  { value: 'anthropic', label: 'Anthropic' },
];

export function ApiFormatRow(props: {
  readonly value: ProviderApiStyle;
  readonly onChange: (value: ProviderApiStyle) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <PropertyRow
      label={t('providersPage.apiFormat.label')}
      description={t('providersPage.apiFormat.info')}
      settingId="providers.apiStyle"
      leading={rowIcon(Code)}
    >
      <SegmentedControl
        ariaLabel={t('providersPage.apiFormat.label')}
        value={props.value}
        options={API_STYLES}
        onChange={(value) => props.onChange(value)}
      />
    </PropertyRow>
  );
}

/** What a second account starts from: everything but the sign-in and the API key. */
export interface EndpointTemplate {
  readonly name: string;
  readonly baseUrl: string;
  readonly apiStyle: ProviderApiStyle;
  readonly modelsPath: string;
  readonly models: readonly EndpointModel[];
  readonly harnesses: readonly string[];
}

export function EndpointForm(props: {
  readonly session: ProviderSession;
  readonly template?: EndpointTemplate;
  readonly nameTaken: (name: string) => boolean;
  /** Resolves once the new endpoint has been checked. */
  readonly onAdded: (record: ProviderRecord, hasKey: boolean) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const template = untrack(() => props.template);
  const [draft, setDraft] = createStore({
    name: template?.name ?? '',
    baseUrl: template?.baseUrl ?? '',
    apiStyle: template?.apiStyle ?? ('openai' as ProviderApiStyle),
    modelsPath: template?.modelsPath ?? '',
    key: '',
  });
  const [tried, setTried] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string>();
  const put = (key: 'name' | 'baseUrl' | 'modelsPath' | 'key') => (value: string) => {
    setError(undefined);
    setDraft((next) => {
      next[key] = value;
    });
  };
  const nameError = () =>
    !isName(draft.name)
      ? t('settingsShared.nameError')
      : props.nameTaken(draft.name)
        ? t('providersPage.nickname.taken')
        : undefined;
  const shown = (message: string | undefined) => (tried() ? message : undefined);

  const add = async (): Promise<void> => {
    setTried(true);
    if (saving()) return;
    if (nameError() || addressError(t, draft.baseUrl) || pathError(t, draft.modelsPath)) return;
    setSaving(true);
    setError(undefined);
    const session = props.session;
    const usable = keyHarnesses(session, { providerId: '', apiStyle: draft.apiStyle }).map(
      (option) => option.id,
    );
    const kept = (template?.harnesses ?? []).filter((id) => usable.includes(id));
    const useWith = kept[0] ?? (usable.includes('opencode') ? 'opencode' : usable[0]) ?? 'opencode';
    const saved = await session.addCustomProvider({
      displayName: draft.name,
      apiStyle: draft.apiStyle,
      useWith,
      useWiths: kept.length > 0 ? kept : [useWith],
      baseUrl: draft.baseUrl,
      models: [...(template?.models ?? [])],
      ...(draft.modelsPath ? { modelsEndpoint: draft.modelsPath } : {}),
      enabled: true,
    });
    if (!saved) {
      setSaving(false);
      setError(endpointError(t, session.errorCode()));
      return;
    }
    // A key that could not be saved is asked for again on the endpoint's own page.
    const keyed = draft.key !== '' && (await session.setKey(saved.providerId, draft.key));
    setSaving(false);
    props.onAdded(saved, keyed);
  };

  return (
    <div class="ura-set-gallery ura-set-sections-single ura-set-form">
      <PropertyGroup label={t('providersPage.custom.title')}>
        <FieldRow
          label={t('providersPage.nickname.label')}
          description={t('providersPage.nickname.info')}
          settingId="providers.new.name"
          glyph={Pencil}
          value={draft.name}
          placeholder={t('providersPage.nickname.placeholder')}
          error={shown(nameError())}
          onSave={() => {}}
          onDraft={put('name')}
        />
        <FieldRow
          label={t('providersPage.address.label')}
          description={t('providersPage.address.info')}
          settingId="providers.new.baseUrl"
          glyph={Globe}
          type="url"
          value={draft.baseUrl}
          placeholder="https://example.com/v1"
          error={shown(addressError(t, draft.baseUrl))}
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
          label={t('providersPage.key.label')}
          description={t('providersPage.key.optional')}
          settingId="providers.new.key"
          glyph={Lock}
          type="password"
          value=""
          onSave={() => {}}
          onDraft={put('key')}
        />
        <FieldRow
          label={t('providersPage.path.label')}
          description={t('providersPage.path.info')}
          settingId="providers.new.modelsPath"
          glyph={ListTree}
          monospace
          value={draft.modelsPath}
          placeholder="/v1/models"
          error={shown(pathError(t, draft.modelsPath))}
          onSave={() => {}}
          onDraft={put('modelsPath')}
        />
      </PropertyGroup>
      <footer class="ura-set-kb-footer">
        <p class="ura-set-kb-footer-status" role="status">
          <Show when={error()}>
            {(message) => <span class="ura-set-error-text">{message()}</span>}
          </Show>
        </p>
        <Button
          variant="primary"
          loading={saving()}
          loadingLabel={t('providersPage.custom.adding')}
          onClick={() => void add()}
        >
          {t('providersPage.custom.add')}
        </Button>
      </footer>
    </div>
  );
}
