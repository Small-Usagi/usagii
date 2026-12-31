/** The API format row and the custom endpoint form, also used to add a second account with a vendor. */
import type { JSX } from '@solidjs/web';
import {
  API_FORMAT_RE,
  type EndpointModel,
  MAX_LIST_MODELS,
  type ProviderApiStyle,
  type ProviderRecord,
  providerBindingsOf,
} from '@usagii/shared';
import { createSignal, createStore, Show, untrack } from 'solid-js';
import type { ProviderSession } from '../../../lib/provider-session';
import {
  Button,
  type PrimitiveTranslateFn,
  Select,
  usePrimitiveTranslate,
} from '../../../primitives';
import { PropertyGroup, PropertyRow } from '../../../primitives/form';
import { Code, Globe, ListTree, Lock, Pencil } from '../../../primitives/icon';
import { duplicateDisplayName, endpointError } from '../../CustomEndpoints';
import { FieldRow, isName, rowIcon } from '../shared/SettingsRows';
import {
  type Account,
  accountModels,
  accountName,
  addressError,
  customModelsPath,
  keyHarnesses,
  pathError,
  toEndpointModel,
} from './provider-data';

const API_STYLES = ['openai', 'openai-responses', 'anthropic', 'custom'] as const;

/** Bound when no installed harness speaks the format, so the endpoint can be set up first. */
export const fallbackHarness = (style: ProviderApiStyle): string =>
  style === 'custom' ? 'pi' : 'opencode';

export const formatNameError = (t: PrimitiveTranslateFn, name: string): string | undefined =>
  API_FORMAT_RE.test(name) ? undefined : t('providersPage.apiFormat.nameError');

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
      <Select<ProviderApiStyle>
        label={t('providersPage.apiFormat.label')}
        hideLabel
        value={props.value}
        options={API_STYLES.map((value) => ({
          value,
          label: t(`providersPage.apiFormat.${value}` as const),
        }))}
        onChange={(value) => props.onChange(value)}
      />
    </PropertyRow>
  );
}

/** The format's name, for an endpoint that speaks none of the usual ones. */
export function FormatNameRow(props: {
  readonly value: string;
  readonly error?: string | undefined;
  readonly validate?: (value: string) => string | undefined;
  readonly onSave: (value: string) => void;
  readonly onDraft?: (value: string) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <FieldRow
      label={t('providersPage.apiFormat.name')}
      description={t('providersPage.apiFormat.nameInfo')}
      settingId="providers.apiFormatName"
      glyph={Code}
      monospace
      value={props.value}
      placeholder="google-generative-ai"
      error={props.error}
      validate={props.validate}
      onSave={props.onSave}
      onDraft={props.onDraft}
    />
  );
}

/** What a second account starts from: everything but the sign-in and the API key. */
export interface EndpointTemplate {
  readonly name: string;
  readonly baseUrl: string;
  readonly apiStyle: ProviderApiStyle;
  readonly apiFormat?: string | undefined;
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
    apiFormat: template?.apiFormat ?? '',
    modelsPath: template?.modelsPath ?? '',
    key: '',
  });
  const [tried, setTried] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string>();
  const put = (key: 'name' | 'baseUrl' | 'apiFormat' | 'modelsPath' | 'key') => (value: string) => {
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
    if (draft.apiStyle === 'custom' && formatNameError(t, draft.apiFormat)) return;
    setSaving(true);
    setError(undefined);
    const session = props.session;
    const usable = keyHarnesses(session, { providerId: '', apiStyle: draft.apiStyle }).map(
      (option) => option.id,
    );
    const kept = (template?.harnesses ?? []).filter((id) => usable.includes(id));
    const useWith =
      kept[0] ??
      (usable.includes('opencode') ? 'opencode' : usable[0]) ??
      fallbackHarness(draft.apiStyle);
    const saved = await session.addCustomProvider({
      displayName: draft.name,
      apiStyle: draft.apiStyle,
      ...(draft.apiStyle === 'custom' ? { apiFormat: draft.apiFormat } : {}),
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
        <Show when={draft.apiStyle === 'custom'}>
          <FormatNameRow
            value={draft.apiFormat}
            error={shown(formatNameError(t, draft.apiFormat))}
            onSave={() => {}}
            onDraft={put('apiFormat')}
          />
        </Show>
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

/** A saved endpoint's format. Custom is saved only once the format has a name. */
export function SavedFormat(props: {
  readonly record: ProviderRecord;
  readonly onSave: (change: {
    readonly apiStyle: ProviderApiStyle;
    readonly apiFormat?: string;
  }) => Promise<boolean>;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [naming, setNaming] = createSignal(false);
  const style = () => (naming() ? 'custom' : props.record.apiStyle);
  /** After a failed save the name stays, to try again. */
  const saveName = async (apiFormat: string): Promise<void> => {
    if (await props.onSave({ apiStyle: 'custom', apiFormat })) setNaming(false);
  };
  return (
    <>
      <ApiFormatRow
        value={style()}
        onChange={(apiStyle) => {
          setNaming(apiStyle === 'custom' && props.record.apiStyle !== 'custom');
          if (apiStyle !== 'custom' && apiStyle !== props.record.apiStyle)
            void props.onSave({ apiStyle });
        }}
      />
      <Show when={style() === 'custom'}>
        <FormatNameRow
          value={props.record.apiFormat ?? ''}
          validate={(value) => formatNameError(t, value)}
          onSave={(apiFormat) => void saveName(apiFormat)}
        />
      </Show>
    </>
  );
}

/** What a copy of an account starts with: everything but the key. */
export const endpointTemplate = (
  session: ProviderSession,
  account: Account,
  listed: readonly Account[],
): EndpointTemplate => ({
  name: duplicateDisplayName(
    accountName(account.record),
    listed.map((entry) => entry.record),
  ),
  baseUrl: account.record.baseUrl,
  apiStyle: account.record.apiStyle,
  apiFormat: account.record.apiFormat,
  modelsPath: customModelsPath(account.record),
  models: accountModels(session, account)
    .filter((model) => !model.fromPlan && model.on)
    .slice(0, MAX_LIST_MODELS)
    .map(toEndpointModel),
  harnesses: providerBindingsOf(account.record),
});
