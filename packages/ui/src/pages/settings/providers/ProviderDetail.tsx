/** One provider: how it is connected, where it is used, its models, and copying or removing it. */
import type { JSX } from '@solidjs/web';
import {
  type CustomProviderUpsert,
  type ProviderApiStyle,
  type ProviderRecord,
  planLockReason,
  providerBindingsOf,
} from '@usagii/shared';
import {
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  onCleanup,
  Show,
  Switch as Switcher,
} from 'solid-js';
import { Button, Switch, usePrimitiveTranslate } from '../../../components/primitives';
import { SpinnerIcon } from '../../../components/primitives/shared';
import { SignInNote } from '../../../features/profiles/SignInNote';
import { HarnessLogo } from '../../../lib/HarnessLogo';
import { getHarnessCliCommands, wslCommand } from '../../../lib/harness-icon-catalog';
import type { HarnessInstalls } from '../../../lib/harness-installs';
import { getProviderIcon } from '../../../lib/provider-icon-catalog';
import type { ProviderSession } from '../../../lib/provider-session';
import { PropertyGroup, PropertyRow } from '../../../primitives/form';
import {
  Activity,
  Check,
  Copy,
  Globe,
  ListTree,
  Lock,
  Pencil,
  Plug,
  Plus,
  Trash2,
} from '../../../primitives/icon';
import { Collapse } from '../../../primitives/motion';
import { SectionTabs } from '../../../primitives/tabs';
import { endpointError } from '../../CustomEndpoints';
import { ProviderLogo } from '../../ProvidersPanel';
import { InstallStatus } from '../shared/InstallStatus';
import { FieldRow, isName, ResetSection, rowIcon, SignedIn } from '../shared/SettingsRows';
import { ApiFormatRow, FormatNameRow, fallbackHarness, formatNameError } from './ProviderForms';
import { ModelSection } from './ProviderModels';
import {
  type Account,
  accountName,
  addressError,
  canDuplicate,
  customModelsPath,
  type HarnessOption,
  harnessName,
  keyHarnesses,
  pathError,
  planAccessOf,
  planHarnesses,
  planOwner,
  planPicked,
  planSignedInAnywhere,
  planState,
  rejected,
} from './provider-data';

const sectionId = (id: string) => `ura-set-provider-${id}`;

/** How often, and how many times, a step the user finishes in the terminal is looked at again. */
const CHECK_EVERY_MS = 5_000;
const CHECKS = 36;

/** The vendor's mark in the same tile every other setting row uses. */
function ProviderTile(props: { readonly record: ProviderRecord }): JSX.Element {
  return (
    <Show when={getProviderIcon(props.record.providerId)} fallback={rowIcon(Plug)}>
      <span class="ura-set-row-icon">
        <ProviderLogo record={props.record} compact />
      </span>
    </Show>
  );
}

export interface ProviderDetailProps {
  readonly session: ProviderSession;
  readonly account: Account;
  /** In the user's list. */
  readonly added: boolean;
  readonly nameTaken: (name: string) => boolean;
  readonly installs: HarnessInstalls;
  readonly onRunCommand?: (command: string, distro?: string) => void;
  readonly onSwitch: (on: boolean) => Promise<boolean>;
  /** A way in works now: `plan` for the subscription, `record` for the key, endpoint or local server. */
  readonly onConnected: (via: 'plan' | 'record') => Promise<void>;
  readonly onDuplicate: () => void;
  readonly onRemove: () => Promise<boolean>;
}

export function ProviderDetail(props: ProviderDetailProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [error, setError] = createSignal<string>();
  const record = () => props.account.record;
  const name = () => accountName(record());
  const custom = () => props.account.kind === 'custom';

  /** Runs a save and shows why it failed; the rows always show the saved record. */
  const run = async (work: Promise<unknown>): Promise<boolean> => {
    setError(undefined);
    if (await work) return true;
    setError(endpointError(t, props.session.errorCode()));
    return false;
  };

  const rename = async (next: string): Promise<void> => {
    const plan = props.account.plan;
    if (!(await run(props.session.renameProvider(record().providerId, next)))) return;
    // The plan's models carry the plan record's name, so both show the nickname.
    if (plan && plan.providerId !== record().providerId)
      await run(props.session.renameProvider(plan.providerId, next));
  };

  /** Custom was picked, but it is saved only once the format has a name. */
  const [namingFormat, setNamingFormat] = createSignal(false);
  const saveEndpoint = (change: {
    readonly baseUrl?: string;
    readonly apiStyle?: ProviderApiStyle;
    readonly apiFormat?: string;
    readonly modelsPath?: string;
  }): Promise<boolean> => {
    const current = record();
    const apiStyle = change.apiStyle ?? current.apiStyle;
    const usable = keyHarnesses(props.session, {
      providerId: current.providerId,
      apiStyle,
    }).map((option) => option.id);
    const kept =
      apiStyle === current.apiStyle
        ? [...providerBindingsOf(current)]
        : providerBindingsOf(current).filter((id) => usable.includes(id));
    const useWith = kept[0] ?? usable[0] ?? fallbackHarness(apiStyle);
    const modelsPath = change.modelsPath ?? customModelsPath(current);
    return run(
      props.session.saveEndpoint({
        providerId: current.providerId as CustomProviderUpsert['providerId'],
        displayName: current.displayName,
        apiStyle,
        ...(apiStyle === 'custom' ? { apiFormat: change.apiFormat ?? current.apiFormat } : {}),
        useWith,
        useWiths: kept.length > 0 ? kept : [useWith],
        baseUrl: change.baseUrl ?? current.baseUrl,
        models: [...current.models],
        ...(modelsPath ? { modelsEndpoint: modelsPath } : {}),
        enabled: current.enabled,
      }),
    );
  };

  return (
    <div class="ura-set-appearance">
      <SectionTabs
        ariaLabel={t('providersPage.detail.sections', { name: name() })}
        tabs={[
          { id: 'connection', label: t('providersPage.tabs.connection') },
          { id: 'models', label: t('providersPage.tabs.models') },
        ]}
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
            <Show when={props.added}>
              <PropertyRow
                label={t('providersPage.useAria', { name: name() })}
                description={t('providersPage.detail.useInfo')}
                settingId="providers.enabled"
                leading={<ProviderTile record={record()} />}
              >
                <Switch
                  ariaLabel={t('providersPage.useAria', { name: name() })}
                  checked={record().enabled || props.account.plan?.enabled === true}
                  onChange={(on) => void run(props.onSwitch(on))}
                />
              </PropertyRow>
            </Show>
            <Show when={name()} keyed>
              {(saved) => (
                <FieldRow
                  label={t('providersPage.nickname.label')}
                  description={t('providersPage.nickname.info')}
                  settingId="providers.name"
                  glyph={Pencil}
                  value={saved}
                  validate={(next) =>
                    !isName(next)
                      ? t('settingsShared.nameError')
                      : props.nameTaken(next)
                        ? t('providersPage.nickname.taken')
                        : undefined
                  }
                  onSave={(next) => void rename(next)}
                />
              )}
            </Show>
            <Show when={custom()}>
              <FieldRow
                label={t('providersPage.address.label')}
                description={t('providersPage.address.info')}
                settingId="providers.baseUrl"
                glyph={Globe}
                type="url"
                value={record().baseUrl}
                validate={(value) => addressError(t, value)}
                onSave={(baseUrl) => void saveEndpoint({ baseUrl })}
              />
              <ApiFormatRow
                value={namingFormat() ? 'custom' : record().apiStyle}
                onChange={(apiStyle) => {
                  const custom = apiStyle === 'custom';
                  setNamingFormat(custom && record().apiStyle !== 'custom');
                  if (!custom && apiStyle !== record().apiStyle) void saveEndpoint({ apiStyle });
                }}
              />
              <Show when={namingFormat() || record().apiStyle === 'custom'}>
                <FormatNameRow
                  value={record().apiFormat ?? ''}
                  validate={(value) => formatNameError(t, value)}
                  onSave={(apiFormat) => {
                    setNamingFormat(false);
                    void saveEndpoint({ apiStyle: 'custom', apiFormat });
                  }}
                />
              </Show>
              <FieldRow
                label={t('providersPage.path.label')}
                description={t('providersPage.path.info')}
                settingId="providers.modelsPath"
                glyph={ListTree}
                monospace
                value={customModelsPath(record())}
                placeholder="/v1/models"
                validate={(value) => pathError(t, value)}
                onSave={(modelsPath) => void saveEndpoint({ modelsPath })}
              />
            </Show>
            <Show when={props.account.plan}>
              {(plan) => <PlanRows {...props} plan={plan()} run={run} />}
            </Show>
            <Show when={props.account.acceptsKey}>
              <KeyRow {...props} />
            </Show>
            <Show when={props.account.kind === 'local'}>
              <LocalRow {...props} />
            </Show>
            {/* A plan-only record keeps one harness list, and the plan's picker above is it. */}
            <Show when={record().accessMode !== 'subscription'}>
              <KeyHarnesses {...props} run={run} />
            </Show>
          </PropertyGroup>
          <Show when={error()}>
            {(message) => (
              <p class="ura-set-error-text" role="alert">
                {message()}
              </p>
            )}
          </Show>
        </section>

        <ModelSection
          id={sectionId('models')}
          session={props.session}
          account={props.account}
          added={props.added}
        />

        <Show when={props.added}>
          <ResetSection
            id="providers"
            action="remove"
            title={canDuplicate(props.account) ? t('providersPage.detail.copyOrRemove') : undefined}
            label={t('providersPage.detail.remove.label')}
            description={
              custom()
                ? t('providersPage.detail.remove.customInfo')
                : t('providersPage.detail.remove.info')
            }
            ariaLabel={t('providersPage.detail.remove.aria', { name: name() })}
            onConfirm={() => void run(props.onRemove())}
          >
            <Show when={canDuplicate(props.account)}>
              <PropertyRow
                label={t('providersPage.detail.duplicate.label')}
                description={t('providersPage.detail.duplicate.info')}
                settingId="providers.duplicate"
                leading={rowIcon(Copy)}
              >
                <Button
                  variant="secondary"
                  ariaLabel={t('providersPage.detail.duplicate.aria', { name: name() })}
                  onClick={() => props.onDuplicate()}
                >
                  {t('providersPage.detail.duplicate.label')}
                </Button>
              </PropertyRow>
            </Show>
          </ResetSection>
        </Show>
      </div>
    </div>
  );
}

/* ---------- Subscription ---------- */

type Run = (work: Promise<unknown>) => Promise<boolean>;
type Waiting = 'sign_in' | 'sign_out';

function PlanRows(
  props: ProviderDetailProps & { readonly plan: ProviderRecord; readonly run: Run },
): JSX.Element {
  const t = usePrimitiveTranslate();
  const [waiting, setWaiting] = createSignal<Waiting>();
  const [saving, setSaving] = createSignal<string>();
  const own = () => planOwner(props.plan);
  const name = () => harnessName(props.session, own());
  const state = createMemo(() => planState(props.session, props.plan));
  const install = () => props.installs.of(own());
  const commands = () => getHarnessCliCommands(own(), Boolean(install()?.installed));
  const options = createMemo(() => planHarnesses(props.session, props.plan));
  const picked = createMemo(() => planPicked(props.session, props.plan));
  const connecting = createMemo(() =>
    options()
      .map((option) => option.id)
      .filter(
        (id) =>
          saving() === id || planAccessOf(props.session, props.plan, id)?.signIn === 'signing_in',
      ),
  );

  let timer: ReturnType<typeof setTimeout> | undefined;
  let left = false;
  onCleanup(() => {
    left = true;
    clearTimeout(timer);
  });
  const stop = () => {
    clearTimeout(timer);
    setWaiting(undefined);
  };
  /** Opens the harness's own command in the terminal and keeps looking until it has worked. */
  const start = (
    kind: Waiting,
    command: string | undefined,
    done: (state: PlanStateNow) => boolean,
  ) => {
    if (!command || !props.onRunCommand) return;
    props.onRunCommand(command);
    setWaiting(kind);
    let checks = 0;
    const look = async (): Promise<void> => {
      await props.session.probeHarnesses();
      await props.session.refreshPlanAccess();
      if (left || waiting() !== kind) return;
      if (done(planState(props.session, props.plan))) {
        stop();
        if (kind === 'sign_in') await props.onConnected('plan');
        return;
      }
      checks += 1;
      if (checks >= CHECKS) stop();
      else timer = setTimeout(() => void look(), CHECK_EVERY_MS);
    };
    timer = setTimeout(() => void look(), CHECK_EVERY_MS);
  };
  const signIn = async (): Promise<void> => {
    if (state() === 'unknown') {
      // This harness never reports its sign-in, so there is no answer to wait for.
      const command = commands().connect;
      if (command) props.onRunCommand?.(command);
      await props.onConnected('plan');
      return;
    }
    start('sign_in', commands().connect, (now) => now === 'signed_in' || now === 'unknown');
  };

  const toggle = async (id: string): Promise<void> => {
    if (saving() || connecting().includes(id)) return;
    const on = picked().includes(id);
    if (on && picked().length === 1) return;
    const next = options()
      .map((option) => option.id)
      .filter((other) => (other === id ? !on : picked().includes(other)));
    setSaving(id);
    try {
      const saved = await props.run(props.session.setProviderBindings(props.plan.providerId, next));
      const access = planAccessOf(props.session, props.plan, id);
      if (saved && !on && access?.signInCommand && !planSignedInAnywhere(access)) {
        const there = access.installed ? undefined : access.wsl?.find((entry) => entry.installed);
        if (there) {
          props.onRunCommand?.(wslCommand(access.signInCommand, there.commandDir), there.distro);
        } else {
          await props.session.startPlanSignIn(props.plan.providerId, id);
          props.onRunCommand?.(access.signInCommand);
        }
      }
    } finally {
      setSaving(undefined);
    }
  };

  const status = (): JSX.Element => {
    if (waiting() === 'sign_in') return t('providersPage.plan.signingIn', { name: name() });
    if (waiting() === 'sign_out') return t('providersPage.plan.signingOut', { name: name() });
    if (state() === 'not_installed') {
      const needed = () => t('providersPage.plan.notInstalled', { name: name() });
      return (
        <Show when={install()} fallback={needed()}>
          {(now) => (
            <InstallStatus install={now()} name={name()}>
              {needed()}
            </InstallStatus>
          )}
        </Show>
      );
    }
    if (state() === 'signed_out') {
      return (
        <>
          {t('providersPage.plan.signIn', { name: name() })} <SignInNote harnessId={own()} />
        </>
      );
    }
    if (state() === 'unknown') return t('providersPage.plan.unknown', { name: name() });
    return (
      <span class="ura-set-status-line">
        <SignedIn />
        {planLine()}
      </span>
    );
  };
  /** Once signed in: what is pending or limited, otherwise what it gives. */
  const planLine = (): string => {
    if (planLockReason(props.plan.providerId) !== null) {
      return t('providersPage.plan.onlyHarness', {
        provider: accountName(props.account.record),
        harness: name(),
      });
    }
    const pending = connecting().filter((id) => id !== saving());
    if (pending.length > 0) {
      return t('providersPage.plan.signingIn', {
        name: pending.map((id) => harnessName(props.session, id)).join(', '),
      });
    }
    return t('providersPage.plan.includes');
  };
  const busyLabel = () =>
    waiting() === 'sign_out'
      ? t('providersPage.plan.signingOutLabel')
      : t('providersPage.plan.signingInLabel');

  return (
    <>
      <PropertyRow
        label={t('providersPage.way.subscription')}
        description={state() === 'not_installed' ? status() : <span role="status">{status()}</span>}
        settingId="providers.subscription"
        leading={
          <span class="ura-set-row-icon">
            <HarnessLogo harnessId={own()} compact />
          </span>
        }
      >
        <Show when={waiting()}>
          <Button variant="ghost" onClick={stop}>
            {t('providersPage.cancel')}
          </Button>
        </Show>
        <Switcher>
          <Match when={state() === 'not_installed'}>
            <Show when={install()}>
              {(now) => (
                <Show
                  when={now().job}
                  fallback={
                    <Button variant="secondary" onClick={() => props.installs.install(own())}>
                      {t('providersPage.plan.install', { name: name() })}
                    </Button>
                  }
                >
                  <Button variant="ghost" onClick={() => props.installs.cancel(own())}>
                    {t('providersPage.cancel')}
                  </Button>
                </Show>
              )}
            </Show>
          </Match>
          <Match when={state() === 'signed_in'}>
            <Show when={commands().disconnect && props.onRunCommand}>
              <Button
                variant="secondary"
                loading={waiting() !== undefined}
                loadingLabel={busyLabel()}
                onClick={() =>
                  start('sign_out', commands().disconnect, (now) => now !== 'signed_in')
                }
              >
                {t('providersPage.plan.signOut')}
              </Button>
            </Show>
          </Match>
          <Match when={commands().connect && props.onRunCommand}>
            <Button
              variant="secondary"
              loading={waiting() !== undefined}
              loadingLabel={busyLabel()}
              onClick={() => void signIn()}
            >
              {t('providersPage.plan.signInButton')}
            </Button>
          </Match>
        </Switcher>
      </PropertyRow>
      <HarnessPicker
        open={
          (state() === 'signed_in' || state() === 'unknown') && (props.added || props.plan.enabled)
        }
        label={t('providers.plan.useIn')}
        options={options()}
        picked={picked()}
        connecting={connecting()}
        locked={planLockReason(props.plan.providerId) !== null}
        onToggle={(id) => void toggle(id)}
      />
    </>
  );
}

type PlanStateNow = ReturnType<typeof planState>;

/* ---------- API key and local servers ---------- */

function KeyRow(props: ProviderDetailProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [replacing, setReplacing] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [failed, setFailed] = createSignal<string>();
  const id = () => props.account.id;
  const checking = () => saving() || props.session.testingProviderId() === id();
  const result = () => props.session.testResults()[id()];
  const unused = () =>
    !keyHarnesses(props.session, props.account.record).some((option) =>
      providerBindingsOf(props.account.record).includes(option.id),
    );

  const test = (): Promise<unknown> =>
    props.session.testProvider(id(), props.account.record.models[0]?.modelId);
  const save = async (key: string): Promise<void> => {
    setSaving(true);
    setFailed(undefined);
    try {
      const saved = await props.session.setKey(id(), key);
      if (!saved) {
        setFailed(endpointError(t, props.session.errorCode()));
        return;
      }
      setReplacing(false);
      await test();
      // A server that is down or busy says nothing about the key, so only a refused one stays off.
      if (!rejected(props.session, props.account)) await props.onConnected('record');
    } finally {
      setSaving(false);
    }
  };
  const remove = async (): Promise<void> => {
    setFailed(undefined);
    if (!(await props.session.removeKey(id())) && props.session.errorCode())
      setFailed(endpointError(t, props.session.errorCode()));
  };

  return (
    <Show
      when={props.account.record.hasKey && !replacing()}
      fallback={
        <FieldRow
          label={t('providersPage.key.label')}
          description={
            props.account.kind === 'custom'
              ? t('providersPage.key.optional')
              : t('providersPage.key.info')
          }
          settingId="providers.key"
          glyph={Lock}
          type="password"
          value=""
          error={failed()}
          onSave={(key) => void save(key)}
        >
          <Show when={replacing()}>
            <Button variant="ghost" onClick={() => setReplacing(false)}>
              {t('providersPage.cancel')}
            </Button>
          </Show>
        </FieldRow>
      }
    >
      <PropertyRow
        label={t('providersPage.key.label')}
        description={
          <span class="ura-set-key-line">
            <span role="status">
              <Switcher fallback={t('providersPage.key.saved')}>
                <Match when={checking()}>{t('providersPage.key.testing')}</Match>
                <Match when={failed()}>
                  {(message) => <span class="ura-set-error-text">{message()}</span>}
                </Match>
                <Match when={rejected(props.session, props.account)}>
                  <span class="ura-set-error-text">{t('providersPage.key.rejected')}</span>
                </Match>
                {/* 'unsupported': this vendor has nothing to ask, so all that is known is that the key is saved. */}
                <Match when={result()?.ok === false && result()?.errorCode !== 'unsupported'}>
                  <span class="ura-set-error-text">{endpointError(t, result()?.errorCode)}</span>
                </Match>
                <Match
                  when={props.account.kind !== 'builtin' || !props.account.plan ? unused() : false}
                >
                  {t('providersPage.key.unused')}
                </Match>
                <Match when={result()?.ok}>{t('providersPage.key.works')}</Match>
              </Switcher>
            </span>
            <button
              type="button"
              class="ura-set-key-test"
              aria-label={t('providersPage.key.testAria')}
              disabled={checking()}
              onClick={() => void test()}
            >
              <Activity class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
              {t('providersPage.key.test')}
            </button>
          </span>
        }
        settingId="providers.key"
        leading={rowIcon(Lock)}
      >
        <Button
          variant="secondary"
          iconOnly
          ariaLabel={t('providersPage.key.replaceAria')}
          dataTooltip={t('providersPage.key.replace')}
          onClick={() => setReplacing(true)}
        >
          <Pencil class="stroke-icon w-4 h-4" aria-hidden="true" />
        </Button>
        <Button
          variant="destructive"
          iconOnly
          ariaLabel={t('providersPage.key.removeAria')}
          dataTooltip={t('providersPage.key.remove')}
          onClick={() => void remove()}
        >
          <Trash2 class="stroke-icon w-4 h-4" aria-hidden="true" />
        </Button>
      </PropertyRow>
    </Show>
  );
}

function LocalRow(props: ProviderDetailProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [connecting, setConnecting] = createSignal(false);
  const text = () => ({
    name: accountName(props.account.record),
    host: new URL(props.account.record.baseUrl).host,
  });
  const result = () => props.session.testResults()[props.account.id];
  const connect = async (): Promise<void> => {
    if (connecting()) return;
    setConnecting(true);
    try {
      const answer = await props.session.testProvider(props.account.id);
      if (answer?.ok) await props.onConnected('record');
    } finally {
      setConnecting(false);
    }
  };
  return (
    <PropertyRow
      label={t('providersPage.address.label')}
      description={
        <span role="status">
          <Switcher fallback={t('providersPage.local.start', text())}>
            <Match when={result()?.ok}>{t('providersPage.local.running', text())}</Match>
            <Match when={result()?.ok === false && !connecting()}>
              <span class="ura-set-error-text">{t('providersPage.local.failed', text())}</span>
            </Match>
          </Switcher>
        </span>
      }
      settingId="providers.local"
      leading={rowIcon(Globe)}
    >
      <Button
        variant="secondary"
        loading={connecting()}
        loadingLabel={t('providersPage.local.connecting')}
        onClick={() => void connect()}
      >
        {props.added ? t('providersPage.local.check') : t('providersPage.local.connect')}
      </Button>
    </PropertyRow>
  );
}

function KeyHarnesses(props: ProviderDetailProps & { readonly run: Run }): JSX.Element {
  const t = usePrimitiveTranslate();
  const record = () => props.account.record;
  const [saving, setSaving] = createSignal<string>();
  const options = createMemo(() => keyHarnesses(props.session, record()));
  const picked = createMemo(() =>
    providerBindingsOf(record()).filter((id) => options().some((option) => option.id === id)),
  );
  const builtin = () => props.account.kind === 'builtin';
  const toggle = async (id: string): Promise<void> => {
    const on = picked().includes(id);
    if (saving() || (on && picked().length === 1)) return;
    setSaving(id);
    await props.run(
      props.session.setProviderBindings(
        record().providerId,
        on ? picked().filter((other) => other !== id) : [...picked(), id],
      ),
    );
    setSaving(undefined);
  };
  return (
    <HarnessPicker
      open={options().length > 0 && (builtin() ? record().hasKey : props.added)}
      label={builtin() ? t('providersPage.key.useIn') : t('providersPage.models.useIn')}
      options={options()}
      picked={picked()}
      connecting={saving() ? [saving() as string] : []}
      onToggle={(id) => void toggle(id)}
    />
  );
}

/* ---------- Harness picker ---------- */

/** Buttons that say where a connection is used. It hangs under the row it belongs to. */
function HarnessPicker(props: {
  readonly open: boolean;
  readonly label: string;
  readonly options: readonly HarnessOption[];
  readonly picked: readonly string[];
  readonly connecting: readonly string[];
  /** The only harness there is; shown, but nothing to choose. */
  readonly locked?: boolean;
  readonly onToggle: (id: string) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const labelId = createUniqueId();
  const picked = (id: string) => props.picked.includes(id);
  const connecting = (id: string) => props.connecting.includes(id);
  /** At least one harness has to stay; switching the provider off is how to use none. */
  const last = (id: string) => picked(id) && props.picked.length === 1;
  const mark = (id: string) => {
    if (props.locked) return 'locked';
    if (connecting(id)) return 'busy';
    return picked(id) ? 'on' : 'off';
  };
  const content = (option: HarnessOption) => (
    <>
      <HarnessLogo harnessId={option.id} compact />
      <span class="ura-harness-select-label">{option.name}</span>
      <span class="ura-set-pick-mark" data-mark={mark(option.id)} aria-hidden="true">
        <Show when={!props.locked} fallback={<Lock class="stroke-icon w-3.5 h-3.5" />}>
          <span data-for="off">
            <Plus class="stroke-icon w-3.5 h-3.5" />
          </span>
          <span data-for="on">
            <Check class="stroke-icon w-3.5 h-3.5" />
          </span>
          <span data-for="busy">
            <Show when={connecting(option.id)}>
              <SpinnerIcon />
            </Show>
          </span>
        </Show>
      </span>
    </>
  );
  return (
    <Collapse open={props.open} lazy class="ura-set-picker">
      <div class="ura-set-key-harnesses">
        <p id={labelId} class="ura-set-key-harnesses-label">
          {props.label}
        </p>
        <fieldset class="ura-set-key-harnesses-options" aria-labelledby={labelId}>
          <For each={props.options} keyed={(option) => option.id}>
            {(option) => (
              <Show
                when={!props.locked}
                fallback={
                  <span class="ura-harness-select-card" data-selected="true" data-locked="true">
                    {content(option())}
                  </span>
                }
              >
                <button
                  type="button"
                  class="ura-harness-select-card"
                  aria-pressed={picked(option().id) ? 'true' : 'false'}
                  aria-busy={connecting(option().id) ? 'true' : undefined}
                  aria-disabled={last(option().id) ? 'true' : undefined}
                  data-tooltip={last(option().id) ? t('providersPage.harness.needsOne') : undefined}
                  data-selected={picked(option().id) ? 'true' : undefined}
                  onClick={() => props.onToggle(option().id)}
                >
                  {content(option())}
                </button>
              </Show>
            )}
          </For>
        </fieldset>
      </div>
    </Collapse>
  );
}
