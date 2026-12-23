/**
 * Settings → Model providers: active/inactive provider cards, the catalogue to add one or a custom endpoint,
 * and a page per provider with its connection (subscription sign-in, API key, local or custom address),
 * harness bindings and model list.
 */
import type { JSX } from '@solidjs/web';
import {
  allowedHarnessesForSubscription,
  BUILTIN_PROVIDERS,
  type CustomProviderUpsert,
  isDualAuthProvider,
  matchesProviderSearch,
  POPULAR_PROVIDER_IDS,
  type ProviderApiStyle,
  type ProviderRecord,
  providerBindingsOf,
  unifiedApiPeerId,
  unifiedOAuthPeerId,
} from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import {
  Badge,
  Button,
  Input,
  SegmentedControl,
  Switch,
  usePrimitiveTranslate,
} from '../../components/primitives';
import type { ChatSession } from '../../lib/chat-session';
import { HarnessLogo } from '../../lib/HarnessLogo';
import { getHarnessCliCommands } from '../../lib/harness-icon-catalog';
import type { ProviderSession } from '../../lib/provider-session';
import { ProviderLogo } from '../../pages/ProvidersPanel';
import { ActionCardGrid, type ActionCardItem } from '../../primitives/controls';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import { Copy, Globe, Lock, Pencil, Plus, RefreshCw, Trash2, Wrench } from '../../primitives/icon';
import { Collapse } from '../../primitives/motion';
import { SectionTabs } from '../../primitives/tabs';
import { useSubpage } from './shared/ItemList';
import { FieldRow, ResetSection, rowIcon, SearchField, SignedIn } from './shared/SettingsRows';

const ADDED_KEY = 'usagii.providers.added.v1';
const REMOVED_KEY = 'usagii.providers.removed.v1';

function readSet(key: string): ReadonlySet<string> {
  try {
    const raw = localStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(
      Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [],
    );
  } catch {
    return new Set();
  }
}
function writeSet(key: string, ids: ReadonlySet<string>): void {
  try {
    localStorage.setItem(key, JSON.stringify([...ids]));
  } catch {
    // Storage unavailable: the list still works for this session.
  }
}

type View =
  | { readonly kind: 'list' }
  | { readonly kind: 'browse' }
  | { readonly kind: 'custom' }
  | { readonly kind: 'detail'; readonly id: string };

const TABS = [
  { id: 'connection', label: 'providersPage.tabs.connection' },
  { id: 'models', label: 'providersPage.tabs.models' },
] as const;
const sectionId = (id: string): string => `ura-set-provider-${id}`;

const ADDRESS_HTTPS =
  /^https:\/\/[^\s]+\.[^\s]+$|^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i;

const isLocalUrl = (url: string): boolean =>
  /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(\/|$)/i.test(url);
const isLocal = (provider: ProviderRecord): boolean =>
  provider.accessMode === 'local' || isLocalUrl(provider.baseUrl);

export interface ProvidersPageProps {
  readonly session: ProviderSession;
  readonly chat?: ChatSession;
  readonly initialProviderId?: string;
  readonly onConsumedInitialProvider?: () => void;
  readonly onRunCommand?: (command: string) => void;
  readonly onOpenHarnesses?: () => void;
}

/** Settings → Model providers. */
export function ProvidersPage(props: ProvidersPageProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const session = props.session;
  const [view, setView] = createSignal<View>({ kind: 'list' });
  const [added, setAdded] = createSignal<ReadonlySet<string>>(readSet(ADDED_KEY));
  const [removed, setRemoved] = createSignal<ReadonlySet<string>>(readSet(REMOVED_KEY));

  const all = createMemo(() => session.providers());
  const byId = (id: string): ProviderRecord | undefined => all().find((p) => p.providerId === id);
  const oauthPeerOf = (provider: ProviderRecord): ProviderRecord | undefined => {
    const peerId = unifiedOAuthPeerId(provider.providerId);
    return peerId ? byId(peerId) : undefined;
  };
  const canonical = createMemo(() => {
    const list = all();
    const ids = new Set(list.map((p) => p.providerId));
    return list.filter((p) => {
      const apiPeer = unifiedApiPeerId(p.providerId);
      return !(apiPeer && ids.has(apiPeer));
    });
  });
  const isMine = (provider: ProviderRecord): boolean => {
    if (removed().has(provider.providerId)) return false;
    if (provider.kind === 'custom') return true;
    if (added().has(provider.providerId)) return true;
    const oauth = oauthPeerOf(provider);
    if (oauth && added().has(oauth.providerId)) return true;
    return Boolean(
      provider.enabled ||
        provider.hasKey ||
        oauth?.enabled ||
        (provider.accessMode === 'local' && provider.enabled),
    );
  };
  const markAdded = (id: string): void => {
    const targets = [id, unifiedApiPeerId(id), unifiedOAuthPeerId(id)].filter(
      (value): value is string => Boolean(value),
    );
    const nextAdded = new Set(added());
    for (const target of targets) nextAdded.add(target);
    setAdded(nextAdded);
    writeSet(ADDED_KEY, nextAdded);
    const nextRemoved = new Set(removed());
    for (const target of targets) nextRemoved.delete(target);
    setRemoved(nextRemoved);
    writeSet(REMOVED_KEY, nextRemoved);
  };
  const unmarkAdded = (id: string): void => {
    const targets = [id, unifiedApiPeerId(id), unifiedOAuthPeerId(id)].filter(
      (value): value is string => Boolean(value),
    );
    const nextRemoved = new Set(removed());
    const nextAdded = new Set(added());
    for (const target of targets) {
      nextRemoved.add(target);
      nextAdded.delete(target);
    }
    setRemoved(nextRemoved);
    setAdded(nextAdded);
    writeSet(REMOVED_KEY, nextRemoved);
    writeSet(ADDED_KEY, nextAdded);
  };

  const back = (): void => {
    setView({ kind: 'list' });
  };
  const openDetail = (id: string): void => {
    markAdded(id);
    setView({ kind: 'detail', id });
  };

  useSubpage(
    () => {
      const current = view();
      if (current.kind === 'browse') {
        return {
          title: t('providersPage.browse.title'),
          description: t('providersPage.browse.info'),
        };
      }
      if (current.kind === 'custom') {
        return {
          title: t('providersPage.custom.title'),
          description: t('providersPage.custom.info'),
        };
      }
      if (current.kind === 'detail') {
        const provider = byId(unifiedApiPeerId(current.id) ?? current.id) ?? byId(current.id);
        return provider
          ? {
              title: provider.displayName,
              description: statusLine(provider, oauthPeerOf(provider), all(), session),
            }
          : null;
      }
      return null;
    },
    () => back(),
  );

  createEffect(
    () => {
      const target = props.initialProviderId;
      return target && byId(target) ? target : null;
    },
    (target) => {
      if (!target) return;
      setView({ kind: 'detail', id: target });
      props.onConsumedInitialProvider?.();
    },
  );

  createEffect(
    () => {
      const current = view();
      return (
        current.kind === 'detail' &&
        byId(current.id) === undefined &&
        byId(unifiedApiPeerId(current.id) ?? '') === undefined
      );
    },
    (gone) => {
      if (gone) setView({ kind: 'list' });
    },
  );

  return (
    <Show
      when={view().kind !== 'list'}
      fallback={
        <ProviderList
          session={session}
          providers={canonical()}
          mine={isMine}
          oauthPeerOf={oauthPeerOf}
          onOpen={openDetail}
          onAdd={() => setView({ kind: 'browse' })}
          onToggle={async (id, enabled) => {
            const saved = await session.setProviderEnabled(id, enabled);
            if (saved) markAdded(id);
            return saved !== null;
          }}
        />
      }
    >
      <Show
        when={view().kind !== 'browse'}
        fallback={
          <BrowseProviders
            providers={canonical()}
            accounts={(id) => canonical().filter((p) => p.providerId === id && isMine(p)).length}
            onOpen={(id) => {
              markAdded(id);
              setView({ kind: 'detail', id });
            }}
            onCustom={() => setView({ kind: 'custom' })}
          />
        }
      >
        <Show
          when={view().kind !== 'custom'}
          fallback={
            <CustomEndpointForm
              session={session}
              onAdded={(id) => {
                markAdded(id);
                setView({ kind: 'detail', id });
              }}
              onCancel={back}
            />
          }
        >
          <Show when={(view() as { id: string }).id}>
            {(id) => {
              const current = (): ProviderRecord | undefined => {
                const target = id();
                return byId(unifiedApiPeerId(target) ?? target) ?? byId(target);
              };
              return (
                <Show when={current()} keyed>
                  {(record) => (
                    <ProviderDetail
                      session={session}
                      provider={record}
                      oauthPeer={oauthPeerOf(record)}
                      all={all()}
                      onRunCommand={props.onRunCommand}
                      onRemoved={async () => {
                        for (const target of [record, oauthPeerOf(record)].filter(
                          (p): p is ProviderRecord => p !== undefined,
                        )) {
                          if (target.enabled)
                            await session.setProviderEnabled(target.providerId, false);
                        }
                        if (record.kind === 'custom')
                          await session.deleteEndpoint(record.providerId);
                        unmarkAdded(record.providerId);
                        back();
                      }}
                      onDuplicate={async () => {
                        if (record.kind === 'custom') {
                          setView({ kind: 'custom' });
                          return;
                        }
                        setView({ kind: 'list' });
                      }}
                    />
                  )}
                </Show>
              );
            }}
          </Show>
        </Show>
      </Show>
    </Show>
  );
}

function ProviderTile(props: { readonly provider: ProviderRecord }): JSX.Element {
  return (
    <span class="ura-set-row-icon">
      <ProviderLogo record={props.provider} compact />
    </span>
  );
}

function statusLine(
  provider: ProviderRecord,
  oauthPeer: ProviderRecord | undefined,
  all: readonly ProviderRecord[],
  session: ProviderSession,
): string {
  const ways: string[] = [];
  if (oauthPeer && oauthReady(oauthPeer, session)) ways.push('Subscription');
  if (provider.hasKey) ways.push('API key');
  if (isLocal(provider)) ways.push('This computer');
  if (provider.kind === 'custom') ways.push('Custom endpoint');
  const count = modelCount(provider, all, session);
  const base =
    ways.length > 0
      ? ways.join(' + ')
      : provider.available
        ? 'Not connected'
        : (provider.unavailableReason ?? 'Unavailable');
  return `${base} · ${count} ${count === 1 ? 'model' : 'models'}`;
}

function modelCount(
  provider: ProviderRecord,
  all: readonly ProviderRecord[],
  session: ProviderSession,
): number {
  const ids = new Set<string>();
  for (const model of provider.models) ids.add(model.modelId);
  for (const route of session.models()) {
    if (route.providerId === provider.providerId && !route.retired) ids.add(route.modelId);
  }
  for (const harness of session.harnesses()) {
    if (!providerBindingsOf(provider).includes(harness.manifest.harnessId)) continue;
    for (const model of harness.manifest.models ?? []) ids.add(model.modelId);
  }
  void all;
  return ids.size;
}

function oauthReady(provider: ProviderRecord, session: ProviderSession): boolean {
  const bound = ownHarnessId(provider) ?? providerBindingsOf(provider)[0] ?? '';
  const entry = session.harnesses().find((h) => h.manifest.harnessId === bound);
  const state = entry?.manifest.certification.state;
  return provider.available && state === 'available';
}

function ownHarnessId(provider: ProviderRecord): string | undefined {
  const allowed = allowedHarnessesForSubscription(provider.providerId);
  return allowed[0] ?? providerBindingsOf(provider)[0];
}

function ProviderList(props: {
  readonly session: ProviderSession;
  readonly providers: readonly ProviderRecord[];
  readonly mine: (provider: ProviderRecord) => boolean;
  readonly oauthPeerOf: (provider: ProviderRecord) => ProviderRecord | undefined;
  readonly onOpen: (id: string) => void;
  readonly onAdd: () => void;
  readonly onToggle: (id: string, enabled: boolean) => Promise<boolean>;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [query, setQuery] = createSignal('');
  const mine = createMemo(() => props.providers.filter(props.mine));
  const hits = createMemo(() => {
    const needle = query().trim();
    return mine().filter(
      (provider) =>
        needle === '' ||
        provider.displayName.toLowerCase().includes(needle.toLowerCase()) ||
        matchesProviderSearch(
          { providerId: provider.providerId, displayName: provider.displayName },
          needle,
        ),
    );
  });
  return (
    <div class="ura-set-sections ura-set-cards ura-set-page-in">
      <section class="ura-set-section" aria-labelledby="ura-set-h-providers">
        <div class="ura-set-toolbar">
          <h3 id="ura-set-h-providers" class="ura-set-section-title">
            {t('providersPage.list.active')}
          </h3>
          <SearchField label={t('providersPage.search')} value={query()} onInput={setQuery} />
        </div>
        <Show
          when={hits().length > 0}
          fallback={<p class="ura-set-kb-empty">{t('providersPage.list.empty')}</p>}
        >
          <ActionCardGrid
            ariaLabel={t('providersPage.list.active')}
            density="tall"
            animated
            items={hits().map(
              (provider): ActionCardItem => ({
                id: provider.providerId,
                label: provider.displayName,
                description: statusLine(
                  provider,
                  props.oauthPeerOf(provider),
                  props.providers,
                  props.session,
                ),
                leading: () => <ProviderTile provider={provider} />,
                trailing: () => (
                  <Switch
                    ariaLabel={t('providersPage.useAria', { name: provider.displayName })}
                    checked={provider.enabled}
                    onChange={(on) => void props.onToggle(provider.providerId, on)}
                  />
                ),
              }),
            )}
            leadingAction={{
              label: t('providersPage.add'),
              description: t('providersPage.add.info'),
              ariaLabel: t('providersPage.add'),
              onClick: () => props.onAdd(),
            }}
            onOpen={(id) => props.onOpen(id)}
          />
        </Show>
      </section>
    </div>
  );
}

function BrowseProviders(props: {
  readonly providers: readonly ProviderRecord[];
  readonly accounts: (vendorId: string) => number;
  readonly onOpen: (id: string) => void;
  readonly onCustom: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [filter, setFilter] = createSignal<'all' | 'subscription' | 'key' | 'local'>('all');
  const [query, setQuery] = createSignal('');
  const catalogue = createMemo(() =>
    BUILTIN_PROVIDERS.filter(
      (record) =>
        record.available &&
        unifiedApiPeerId(record.providerId) === null &&
        record.accessMode !== 'cloud_iam_unavailable',
    ),
  );
  const hits = createMemo(() => {
    const needle = query().trim();
    return catalogue().filter((record) => {
      if (
        needle !== '' &&
        !record.displayName.toLowerCase().includes(needle.toLowerCase()) &&
        !matchesProviderSearch(
          { providerId: record.providerId, displayName: record.displayName },
          needle,
        )
      ) {
        return false;
      }
      if (filter() === 'subscription')
        return record.accessMode === 'subscription' || isDualAuthProvider(record.providerId);
      if (filter() === 'key')
        return record.accessMode === 'api_key' || isDualAuthProvider(record.providerId);
      if (filter() === 'local') return record.accessMode === 'local';
      return true;
    });
  });
  const groups = (): readonly { id: string; label: string; rows: ProviderRecord[] }[] => {
    const local = hits().filter((p) => p.accessMode === 'local');
    const popular = hits()
      .filter((p) => p.accessMode !== 'local' && POPULAR_PROVIDER_IDS.includes(p.providerId))
      .sort(
        (a, b) =>
          POPULAR_PROVIDER_IDS.indexOf(a.providerId) - POPULAR_PROVIDER_IDS.indexOf(b.providerId),
      );
    const more = hits().filter(
      (p) => p.accessMode !== 'local' && !POPULAR_PROVIDER_IDS.includes(p.providerId),
    );
    return [
      { id: 'popular', label: t('providersPage.browse.popular'), rows: popular },
      { id: 'more', label: t('providersPage.browse.more'), rows: more },
      { id: 'local', label: t('providersPage.browse.local'), rows: local },
    ].filter((group) => group.rows.length > 0);
  };
  return (
    <div class="ura-set-appearance ura-set-page-in">
      <SectionTabs
        ariaLabel={t('providersPage.browse.filter')}
        tabs={[
          { id: 'all', label: t('providersPage.filter.all') },
          { id: 'subscription', label: t('providersPage.filter.subscription') },
          { id: 'key', label: t('providersPage.filter.key') },
          { id: 'local', label: t('providersPage.filter.local') },
        ]}
        value={filter()}
        onChange={(next) => setFilter(next as 'all' | 'subscription' | 'key' | 'local')}
        trailing={
          <div class="ura-set-kb-tools">
            <SearchField label={t('providersPage.search')} value={query()} onInput={setQuery} />
          </div>
        }
      />
      <div class="ura-set-sections ura-set-cards">
        <Show
          when={groups().length > 0}
          fallback={
            <div class="ura-set-kb-empty">
              <p>{t('providersPage.browse.none')}</p>
              <Button variant="secondary" onClick={() => props.onCustom()}>
                {t('providersPage.custom.button')}
              </Button>
            </div>
          }
        >
          <For each={groups()}>
            {(group) => (
              <section class="ura-set-section" aria-label={group.label}>
                <h3 class="ura-set-section-title">{group.label}</h3>
                <ActionCardGrid
                  ariaLabel={group.label}
                  animated
                  density="tall"
                  items={group.rows.map(
                    (provider): ActionCardItem => ({
                      id: provider.providerId,
                      label: provider.displayName,
                      description:
                        provider.accessMode === 'subscription' ||
                        isDualAuthProvider(provider.providerId)
                          ? t('providersPage.offer.subscription')
                          : provider.accessMode === 'local'
                            ? t('providersPage.offer.local')
                            : t('providersPage.offer.key'),
                      leading: () => <ProviderTile provider={provider} />,
                      trailing: () => (
                        <Show when={props.accounts(provider.providerId) > 0}>
                          <Badge>{t('providersPage.browse.added')}</Badge>
                        </Show>
                      ),
                    }),
                  )}
                  leadingAction={
                    group.id === 'popular'
                      ? {
                          label: t('providersPage.custom.button'),
                          description: t('providersPage.custom.short'),
                          ariaLabel: t('providersPage.custom.button'),
                          onClick: () => props.onCustom(),
                        }
                      : undefined
                  }
                  onOpen={(id) => props.onOpen(id)}
                />
              </section>
            )}
          </For>
        </Show>
      </div>
    </div>
  );
}

function CustomEndpointForm(props: {
  readonly session: ProviderSession;
  readonly onAdded: (id: string) => void;
  readonly onCancel: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [name, setName] = createSignal('');
  const [baseUrl, setBaseUrl] = createSignal('');
  const [apiStyle, setApiStyle] = createSignal<ProviderApiStyle>('openai');
  const [key, setKey] = createSignal('');
  const [modelsText, setModelsText] = createSignal('');
  const [tried, setTried] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const addressProblem = (value: string): string | undefined =>
    value.trim() === '' || !ADDRESS_HTTPS.test(value.trim())
      ? t('providersPage.custom.badAddress')
      : undefined;
  const submit = async (): Promise<void> => {
    setTried(true);
    if (busy()) return;
    if (name().trim() === '' || addressProblem(baseUrl()) !== undefined) return;
    const manualModels = modelsText()
      .split(/[\n,]/)
      .map((id) => id.trim())
      .filter(Boolean);
    if (manualModels.length === 0) {
      setError(t('providersPage.custom.needModel'));
      return;
    }
    setBusy(true);
    setError(null);
    const models = manualModels.map((modelId) => ({ modelId }));
    const input: CustomProviderUpsert = {
      displayName: name().trim(),
      apiStyle: apiStyle(),
      useWith: 'opencode',
      useWiths: ['opencode'],
      baseUrl: baseUrl().trim(),
      models,
      accessMode: isLocalUrl(baseUrl().trim()) ? 'local' : 'api_key',
      enabled: true,
    };
    const saved = await props.session.addCustomProvider(input);
    if (!saved) {
      setBusy(false);
      setError(props.session.errorCode() ?? 'failed');
      return;
    }
    if (key().trim() !== '') await props.session.setKey(saved.providerId, key().trim());
    setBusy(false);
    props.onAdded(saved.providerId);
  };
  return (
    <div class="ura-set-gallery ura-set-sections-single ura-set-form">
      <PropertyGroup label={t('providersPage.custom.title')}>
        <FieldRow
          label={t('providersPage.custom.name.label')}
          description={t('providersPage.custom.name.info')}
          settingId="providers.new.name"
          glyph={Pencil}
          value=""
          placeholder={t('providersPage.custom.name.placeholder')}
          error={tried() && name().trim() === '' ? t('settingsShared.nameError') : undefined}
          onSave={() => undefined}
          onDraft={setName}
        />
        <FieldRow
          label={t('providersPage.custom.address.label')}
          description={t('providersPage.custom.address.info')}
          settingId="providers.new.baseUrl"
          glyph={Globe}
          type="url"
          value=""
          placeholder="https://example.com/v1"
          error={tried() ? addressProblem(baseUrl()) : undefined}
          onSave={() => undefined}
          onDraft={setBaseUrl}
        />
        <PropertyRow
          label={t('providersPage.apiFormat.label')}
          description={t('providersPage.apiFormat.info')}
          settingId="providers.apiStyle"
          leading={rowIcon(Wrench)}
        >
          <SegmentedControl<ProviderApiStyle>
            ariaLabel={t('providersPage.apiFormat.label')}
            value={apiStyle()}
            options={[
              { value: 'openai', label: 'OpenAI' },
              { value: 'anthropic', label: 'Anthropic' },
            ]}
            onChange={(next) => setApiStyle(next)}
          />
        </PropertyRow>
        <FieldRow
          label={t('providersPage.custom.key.label')}
          description={t('providersPage.custom.key.info')}
          settingId="providers.new.key"
          glyph={Lock}
          type="password"
          value=""
          onSave={() => undefined}
          onDraft={setKey}
        />
        <div class="ura-set-command-prompt">
          <Input
            label={t('providersPage.custom.models.label')}
            value={modelsText()}
            placeholder={t('providersPage.custom.models.placeholder')}
            spellcheck={false}
            helperText={t('providersPage.custom.models.info')}
            onInput={setModelsText}
          />
        </div>
      </PropertyGroup>
      <Show when={error()}>
        {(message) => (
          <p class="ura-set-error-text" role="status">
            {message()}
          </p>
        )}
      </Show>
      <footer class="ura-set-kb-footer">
        <p class="ura-set-kb-footer-status" role="status" />
        <Button variant="ghost" onClick={() => props.onCancel()}>
          {t('providersPage.cancel')}
        </Button>
        <Button variant="primary" loading={busy()} onClick={() => void submit()}>
          {t('providersPage.custom.add')}
        </Button>
      </footer>
    </div>
  );
}

function ProviderDetail(props: {
  readonly session: ProviderSession;
  readonly provider: ProviderRecord;
  readonly oauthPeer: ProviderRecord | undefined;
  readonly all: readonly ProviderRecord[];
  readonly onRunCommand?: (command: string) => void;
  readonly onRemoved: () => Promise<void>;
  readonly onDuplicate: () => Promise<void>;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const session = props.session;
  const p = (): ProviderRecord => props.provider;
  const oauth = (): ProviderRecord | undefined => props.oauthPeer;
  const [keyDraft, setKeyDraft] = createSignal('');
  const [newModel, setNewModel] = createSignal('');
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [newModelsOpen, setNewModelsOpen] = createSignal(false);

  const routes = createMemo(() =>
    session.models().filter((route) => route.providerId === p().providerId && !route.retired),
  );
  const subscription = (): ProviderRecord | undefined =>
    oauth() ?? (p().accessMode === 'subscription' ? p() : undefined);
  const subHarness = (): string =>
    ownHarnessId(subscription() ?? p()) ?? providerBindingsOf(subscription() ?? p())[0] ?? '';
  const subscriptionSignedIn = (): boolean => {
    const record = subscription();
    if (!record) return false;
    return (
      session
        .planAccess()
        .find((plan) => plan.providerId === record.providerId)
        ?.harnesses.some((h) => h.signIn === 'signed_in') ?? oauthReady(record, session)
    );
  };
  const subscriptionHarness = () =>
    session.harnesses().find((h) => h.manifest.harnessId === subHarness());
  const harnessName = (): string => subscriptionHarness()?.manifest.displayName ?? subHarness();
  const vendorName = (): string => p().displayName.replace(/\s+API$/i, '');
  const planHarnesses = createMemo(() => {
    const record = subscription();
    if (!record) return [];
    const allowed = new Set(allowedHarnessesForSubscription(record.providerId));
    return session.harnesses().filter((entry) => allowed.has(entry.manifest.harnessId));
  });
  const planLine = (): string => {
    const record = subscription();
    if (!record) return '';
    const allowed = allowedHarnessesForSubscription(record.providerId);
    if (allowed.length <= 1) {
      return t('providersPage.subscription.onlyHarness', {
        provider: vendorName(),
        harness: harnessName(),
      });
    }
    return t('providersPage.subscription.usesPlan');
  };
  const harnessInstalled = (): boolean => {
    const entry = subscriptionHarness();
    if (!entry) return false;
    if (entry.manifest.certification.blocker === 'binary_not_found') return false;
    return (
      entry.manifest.certification.state === 'available' ||
      Boolean(entry.binaryPath) ||
      Boolean(entry.manifest.certification.verifiedVersion)
    );
  };
  const signIn = (): void => {
    const command = getHarnessCliCommands(subHarness()).connect;
    const record = subscription();
    if (command) props.onRunCommand?.(command);
    if (record) void session.startPlanSignIn(record.providerId, subHarness());
    setBusy(true);
    setTimeout(() => {
      setBusy(false);
      void session.probeHarnesses();
      void session.refreshPlanAccess();
    }, 1500);
  };
  const install = (): void => {
    const command = getHarnessCliCommands(subHarness()).install;
    if (command) props.onRunCommand?.(command);
    setBusy(true);
    setTimeout(() => {
      setBusy(false);
      void session.probeHarnesses();
    }, 1500);
  };

  const saveKey = async (): Promise<void> => {
    const value = keyDraft().trim();
    if (value === '' || busy()) return;
    setBusy(true);
    setError(null);
    const ok = await session.setKey(p().providerId, value);
    setBusy(false);
    if (ok) setKeyDraft('');
    else setError(session.errorCode() ?? 'failed');
  };
  const testKey = async (): Promise<void> => {
    if (busy()) return;
    setBusy(true);
    setError(null);
    const result = await session.testProvider(p().providerId, routes()[0]?.modelId);
    setBusy(false);
    if (!result?.ok) setError(result?.errorCode ?? session.errorCode() ?? 'failed');
  };
  const removeKey = async (): Promise<void> => {
    if (busy()) return;
    setBusy(true);
    await session.removeKey(p().providerId);
    setBusy(false);
  };
  const toggleBinding = async (record: ProviderRecord, harnessId: string): Promise<void> => {
    const current = providerBindingsOf(record);
    const next = current.includes(harnessId)
      ? current.filter((id) => id !== harnessId)
      : [...current, harnessId];
    if (next.length === 0) return;
    setBusy(true);
    await session.setProviderBindings(record.providerId, next);
    setBusy(false);
  };
  const bindableHarnesses = createMemo(() => {
    const record = subscription();
    if (record) {
      const allowed = new Set(allowedHarnessesForSubscription(record.providerId));
      return session
        .harnesses()
        .filter(
          (entry) =>
            allowed.has(entry.manifest.harnessId) &&
            (entry.manifest.certification.blocker !== 'binary_not_found' ||
              Boolean(entry.binaryPath) ||
              Boolean(entry.manifest.certification.verifiedVersion)),
        );
    }
    const style = p().apiStyle;
    return session
      .harnesses()
      .filter((entry) =>
        entry.manifest.customEndpoint
          ? entry.manifest.customEndpoint.styles.includes(style)
          : entry.manifest.capabilities.modelSelection,
      );
  });
  const addModel = async (): Promise<void> => {
    const value = newModel().trim();
    if (value === '' || busy()) return;
    setBusy(true);
    setError(null);
    const saved = await session.addProviderModel({ providerId: p().providerId, modelId: value });
    setBusy(false);
    if (saved) setNewModel('');
    else setError(session.errorCode() ?? 'failed');
  };
  const toggleModel = async (routeId: string, hidden: boolean): Promise<void> => {
    setBusy(true);
    const ok = await session.setModelHidden(routeId, hidden);
    setBusy(false);
    if (!ok) setError(session.errorCode() ?? 'failed');
  };

  return (
    <div class="ura-set-appearance ura-set-page-in">
      <SectionTabs
        ariaLabel={t('providersPage.detail.sections')}
        tabs={TABS.map((tab) => ({ id: tab.id, label: t(tab.label) }))}
        sectionId={sectionId}
      />
      <div class="ura-set-sections ura-set-sections-single">
        <section
          id={sectionId('connection')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-provider-connection"
        >
          <h3 id="ura-set-h-provider-connection" class="ura-set-section-title">
            {t('providersPage.tabs.connection')}
          </h3>
          <PropertyGroup label={t('providersPage.tabs.connection')}>
            <PropertyRow
              label={t('providersPage.useAria', { name: p().displayName })}
              description={t('providersPage.detail.useInfo')}
              settingId="providers.enabled"
              leading={<ProviderTile provider={p()} />}
            >
              <Switch
                ariaLabel={t('providersPage.useAria', { name: p().displayName })}
                checked={p().enabled}
                disabled={busy() || !p().available}
                onChange={(on) => void session.setProviderEnabled(p().providerId, on)}
              />
            </PropertyRow>
            <PropertyRow
              label={t('providersPage.detail.kind.label')}
              description={t('providersPage.detail.kind.info')}
              settingId="providers.kind"
              leading={rowIcon(Globe)}
            >
              <span class="ura-set-harness-note">
                {p().kind === 'custom'
                  ? t('providersPage.detail.kind.custom')
                  : p().accessMode === 'subscription'
                    ? t('providersPage.detail.kind.subscription')
                    : p().accessMode === 'local'
                      ? t('providersPage.detail.kind.local')
                      : t('providersPage.detail.kind.key')}
              </span>
            </PropertyRow>
            <Show when={subscription()}>
              {(record) => (
                <>
                  <PropertyRow
                    label={t('providersPage.subscription.label')}
                    description={
                      <span role="status">
                        {subscriptionSignedIn() ? (
                          <span class="ura-set-status-line">
                            <SignedIn />
                            <span>{planLine()}</span>
                          </span>
                        ) : harnessInstalled() ? (
                          t('providersPage.subscription.signInInfo', { name: harnessName() })
                        ) : (
                          t('providersPage.subscription.notInstalled', { name: harnessName() })
                        )}
                      </span>
                    }
                    settingId="providers.subscription"
                    leading={
                      <span class="ura-set-row-icon">
                        <HarnessLogo harnessId={subHarness()} compact />
                      </span>
                    }
                  >
                    <Show
                      when={subscriptionSignedIn()}
                      fallback={
                        <Button
                          variant="secondary"
                          loading={busy()}
                          onClick={() => (harnessInstalled() ? signIn() : install())}
                        >
                          {harnessInstalled()
                            ? t('providersPage.signIn')
                            : t('providersPage.installHarness', { name: harnessName() })}
                        </Button>
                      }
                    >
                      <Button
                        variant="secondary"
                        disabled={session.busy()}
                        onClick={() => void session.probeHarnesses()}
                      >
                        {t('providersPage.recheck')}
                      </Button>
                    </Show>
                    <span class="hidden" data-provider={record().providerId} />
                  </PropertyRow>
                  <Show when={subscriptionSignedIn()}>
                    <div class="ura-set-key-harnesses">
                      <p class="ura-set-key-harnesses-label">
                        {t('providersPage.subscription.useIn')}
                      </p>
                      <fieldset
                        class="ura-set-key-harnesses-options border-0 p-0 m-0"
                        aria-label={t('providersPage.subscription.useIn')}
                      >
                        <For each={planHarnesses()}>
                          {(entry) => {
                            const id = entry.manifest.harnessId;
                            const locked =
                              allowedHarnessesForSubscription(record().providerId).length <= 1;
                            const bound = (): boolean => providerBindingsOf(record()).includes(id);
                            return (
                              <button
                                type="button"
                                class="ura-harness-select-card"
                                aria-pressed={bound() ? 'true' : 'false'}
                                aria-label={entry.manifest.displayName}
                                data-selected={bound() ? 'true' : undefined}
                                data-locked={locked ? 'true' : undefined}
                                disabled={busy() || locked}
                                onClick={() => void toggleBinding(record(), id)}
                              >
                                <HarnessLogo harnessId={id} compact />
                                <span class="ura-harness-select-label">
                                  {entry.manifest.displayName}
                                </span>
                              </button>
                            );
                          }}
                        </For>
                      </fieldset>
                    </div>
                  </Show>
                </>
              )}
            </Show>
            <Show
              when={
                p().accessMode === 'api_key' || p().accessMode === 'local' || p().kind === 'custom'
              }
            >
              <Show
                when={p().hasKey}
                fallback={
                  <FieldRow
                    label={t('providersPage.key.label')}
                    description={
                      p().kind === 'custom'
                        ? t('providersPage.key.customInfo')
                        : t('providersPage.key.info')
                    }
                    settingId="providers.key"
                    glyph={Lock}
                    type="password"
                    value={keyDraft()}
                    onSave={() => undefined}
                    onDraft={setKeyDraft}
                  />
                }
              >
                <PropertyRow
                  label={t('providersPage.key.label')}
                  description={t('providersPage.key.saved')}
                  settingId="providers.key"
                  leading={rowIcon(Lock)}
                >
                  <Button variant="secondary" loading={busy()} onClick={() => void testKey()}>
                    {t('providersPage.key.test')}
                  </Button>
                  <Button
                    variant="ghost"
                    iconOnly
                    ariaLabel={t('providersPage.key.replaceAria')}
                    dataTooltip={t('providersPage.key.replace')}
                    onClick={() => void removeKey()}
                  >
                    <Pencil class="stroke-icon w-4 h-4" aria-hidden="true" />
                  </Button>
                  <Button
                    variant="destructive"
                    iconOnly
                    ariaLabel={t('providersPage.key.removeAria')}
                    dataTooltip={t('providersPage.key.remove')}
                    onClick={() => void removeKey()}
                  >
                    <Trash2 class="stroke-icon w-4 h-4" aria-hidden="true" />
                  </Button>
                </PropertyRow>
              </Show>
              <Show when={!p().hasKey && keyDraft().trim() !== ''}>
                <div class="ura-set-repo-actions">
                  <Button variant="primary" loading={busy()} onClick={() => void saveKey()}>
                    {t('providersPage.key.save')}
                  </Button>
                </div>
              </Show>
            </Show>
            <Show when={p().kind === 'custom'}>
              <PropertyRow
                label={t('providersPage.custom.address.label')}
                description={<span class="ura-set-path">{p().baseUrl}</span>}
                settingId="providers.baseUrl"
                leading={rowIcon(Globe)}
              >
                <span class="ura-set-harness-note">{p().apiStyle}</span>
              </PropertyRow>
            </Show>
            <Show when={!subscription()}>
              <PropertyRow
                label={t('providersPage.bindings.label')}
                description={t('providersPage.bindings.info')}
                settingId="providers.bindings"
                leading={rowIcon(RefreshCw)}
              >
                <span class="ura-set-harness-note">
                  {providerBindingsOf(subscription() ?? p())
                    .map(
                      (id) =>
                        session.harnesses().find((h) => h.manifest.harnessId === id)?.manifest
                          .displayName ?? id,
                    )
                    .join(', ') || t('providersPage.bindings.none')}
                </span>
              </PropertyRow>
              <div class="ura-set-repo-body">
                <fieldset
                  class="ura-set-key-harnesses-options border-0 p-0 m-0"
                  aria-label={t('providersPage.bindings.label')}
                >
                  <For each={bindableHarnesses()}>
                    {(entry) => {
                      const id = entry.manifest.harnessId;
                      const bound = (): boolean =>
                        providerBindingsOf(subscription() ?? p()).includes(id);
                      return (
                        <button
                          type="button"
                          class="ura-harness-select-card"
                          aria-pressed={bound() ? 'true' : 'false'}
                          data-selected={bound() ? 'true' : undefined}
                          disabled={busy()}
                          onClick={() => void toggleBinding(subscription() ?? p(), id)}
                        >
                          <HarnessLogo harnessId={id} compact />
                          <span class="ura-harness-select-label">{entry.manifest.displayName}</span>
                        </button>
                      );
                    }}
                  </For>
                </fieldset>
              </div>
            </Show>
          </PropertyGroup>
          <Show when={error()}>
            {(message) => (
              <p class="ura-set-error-text" role="status">
                {message()}
              </p>
            )}
          </Show>
        </section>

        <section
          id={sectionId('models')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-models"
        >
          <h3 id="ura-set-h-models" class="ura-set-section-title">
            {t('providersPage.tabs.models')}
          </h3>
          <PropertyGroup label={t('providersPage.tabs.models')}>
            <Show
              when={routes().length > 0}
              fallback={<p class="ura-set-section-note">{t('providersPage.models.empty')}</p>}
            >
              <For each={routes()} keyed={(route) => route.routeId}>
                {(route) => (
                  <PropertyRow
                    label={route().displayName || route().modelId}
                    description={<code>{route().modelId}</code>}
                    leading={rowIcon(Wrench)}
                  >
                    <Switch
                      ariaLabel={t('providersPage.models.useAria', {
                        name: route().displayName || route().modelId,
                      })}
                      checked={!route().hidden}
                      disabled={busy()}
                      onChange={(on) => void toggleModel(route().routeId, !on)}
                    />
                  </PropertyRow>
                )}
              </For>
            </Show>
            <PropertyRow
              label={t('providersPage.models.add.label')}
              description={t('providersPage.models.add.info')}
              settingId="providers.models.add"
              leading={rowIcon(Plus)}
            >
              <Button variant="secondary" onClick={() => setNewModelsOpen(!newModelsOpen())}>
                {t('providersPage.models.add.button')}
              </Button>
            </PropertyRow>
            <Collapse open={newModelsOpen()} fade>
              <div class="ura-set-command-prompt">
                <Input
                  label={t('providersPage.models.add.label')}
                  value={newModel()}
                  placeholder={t('providersPage.models.add.placeholder')}
                  spellcheck={false}
                  onInput={setNewModel}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void addModel();
                  }}
                />
                <div class="ura-set-repo-actions">
                  <Button variant="primary" loading={busy()} onClick={() => void addModel()}>
                    {t('providersPage.models.add.save')}
                  </Button>
                </div>
              </div>
            </Collapse>
            <PropertyRow
              label={t('providersPage.models.refresh.label')}
              description={t('providersPage.models.refresh.info')}
              settingId="providers.models.refresh"
              leading={rowIcon(RefreshCw)}
            >
              <Button
                variant="secondary"
                loading={session.busy()}
                onClick={() => void session.fetchModels(p().providerId)}
              >
                {t('providersPage.models.refresh.button')}
              </Button>
            </PropertyRow>
          </PropertyGroup>
        </section>

        <ResetSection
          id="providers"
          action="remove"
          title={p().accessMode === 'api_key' ? t('providersPage.detail.copyOrRemove') : undefined}
          label={t('providersPage.detail.remove.label')}
          description={t('providersPage.detail.remove.info')}
          ariaLabel={t('providersPage.detail.remove.aria', { name: p().displayName })}
          onConfirm={() => void props.onRemoved()}
        >
          <Show when={p().accessMode === 'api_key'}>
            <PropertyRow
              label={t('providersPage.detail.duplicate.label')}
              description={t('providersPage.detail.duplicate.info')}
              settingId="providers.duplicate"
              leading={rowIcon(Copy)}
            >
              <Button variant="secondary" onClick={() => void props.onDuplicate()}>
                {t('providersPage.detail.duplicate.button')}
              </Button>
            </PropertyRow>
          </Show>
        </ResetSection>
      </div>
    </div>
  );
}
