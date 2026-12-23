/**
 * Settings → Integrations: ready-made connections. The user only signs in; that they are MCP servers underneath stays
 * out of sight.
 */
import type { JSX } from '@solidjs/web';
import {
  MCP_INTEGRATIONS,
  type McpAccount,
  type McpApproval,
  type McpServer,
  type McpVendor,
} from '@usagii/shared';
import { createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { Button, Input, Select, usePrimitiveTranslate } from '../../components/primitives';
import { useAppRpc } from '../../lib/app-rpc';
import {
  ActionCardGrid,
  type ActionCardItem,
  DashedAddButton,
  IconButton,
} from '../../primitives/controls';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import { CircleCheck, Globe, Power, X } from '../../primitives/icon';
import { createFlipList } from '../../primitives/motion';
import { SectionTabs } from '../../primitives/tabs';
import {
  AtlassianMark,
  CloudflareMark,
  GithubMark,
  GitlabMark,
  LinearMark,
  NotionMark,
  PosthogMark,
  SentryMark,
  StripeMark,
  SupabaseMark,
  VercelMark,
} from './mcp/brand-marks';
import {
  CallError,
  FixButton,
  type McpServers,
  OnSwitch,
  statusOf,
  ToolsSection,
  useMcpServers,
} from './mcp/McpParts';
import { useSubpage } from './shared/ItemList';
import { ResetSection, type RowGlyph, rowIcon, SearchField } from './shared/SettingsRows';

const MARKS: Readonly<Record<McpVendor, RowGlyph>> = {
  atlassian: AtlassianMark,
  cloudflare: CloudflareMark,
  github: GithubMark,
  gitlab: GitlabMark,
  linear: LinearMark,
  notion: NotionMark,
  posthog: PosthogMark,
  sentry: SentryMark,
  stripe: StripeMark,
  supabase: SupabaseMark,
  vercel: VercelMark,
};
const VENDORS = Object.keys(MCP_INTEGRATIONS) as McpVendor[];
/** Services that know no sign-in for other apps: the login of their own command line tool is used. */
const usesCli = (vendor: McpVendor | null) => vendor === 'github';
/** Services a company can run itself. */
const canRunOwn = (vendor: McpVendor | null) => vendor === 'gitlab';

/** A first sign-in that is still open doesn't count as connected yet. */
const known = (server: McpServer) =>
  server.accounts.filter((account) => account.login !== null || account.state !== 'signing_in');

export function IntegrationsPage(props: { readonly openLink: (url: string) => void }): JSX.Element {
  const t = usePrimitiveTranslate();
  const api = useMcpServers((url) => props.openLink(url));
  const [openId, setOpenId] = createSignal<string>();
  const open = createMemo(() =>
    api.servers().find((server) => server.id === openId() && known(server).length > 0),
  );
  const back = () => setOpenId(undefined);
  useSubpage(() => {
    const server = open();
    return server?.vendor
      ? { title: server.name, description: t(`integrations.vendor.${server.vendor}`) }
      : null;
  }, back);
  return (
    <Show when={open()} fallback={<IntegrationList api={api} onOpen={setOpenId} />}>
      {(server) => <IntegrationPage api={api} server={server()} onRemoved={back} />}
    </Show>
  );
}

const connect = (
  api: McpServers,
  input: { vendor: McpVendor; host?: string; cli?: string },
): Promise<unknown> =>
  api.run('integrations.connect', input).then((started) => {
    if (started?.url) api.openLink(started.url);
  });

function IntegrationList(props: {
  readonly api: McpServers;
  readonly onOpen: (id: string) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [query, setQuery] = createSignal('');
  const [starting, setStarting] = createSignal<McpVendor>();
  const serverOf = (vendor: McpVendor) =>
    props.api.servers().find((server) => server.vendor === vendor);
  const connectedAs = (vendor: McpVendor) => {
    const server = serverOf(vendor);
    return server && known(server).length > 0 ? server : undefined;
  };
  const start = (vendor: McpVendor) => {
    if (serverOf(vendor) || starting()) return;
    setStarting(vendor);
    void connect(props.api, { vendor }).finally(() => setStarting(undefined));
  };
  /** The card's second line: whose account it is, or what is going on. */
  const cardStatus = (server: McpServer): string => {
    const login = server.accounts.find((account) => account.id === server.mainId)?.login;
    const on = props.api.isOn(server.id);
    // "Off" shows on the switch already.
    if (login && (!on || server.state === 'ready')) {
      const more = known(server).length - 1;
      return more > 0 ? t('integrations.more', { name: login, count: String(more) }) : login;
    }
    return statusOf(t, server, on || server.state === 'signing_in').text;
  };

  /** One lasting card per service, so it can glide from Available to Connected. */
  const cards = VENDORS.map((vendor) => {
    const { name } = MCP_INTEGRATIONS[vendor];
    const Mark = MARKS[vendor];
    const server = () => connectedAs(vendor);
    const waiting = () => serverOf(vendor) !== undefined && !server();
    const item: ActionCardItem = {
      id: vendor,
      label: name,
      get description() {
        const current = serverOf(vendor);
        return current ? cardStatus(current) : t(`integrations.vendor.${vendor}`);
      },
      get error() {
        const current = server();
        return (
          current !== undefined &&
          props.api.isOn(current.id) &&
          statusOf(t, current, true).bad === true
        );
      },
      leading: () => (
        <span
          class="ura-set-int-logo"
          data-off={server() && !props.api.isOn(vendor) ? 'true' : undefined}
        >
          <Mark aria-hidden="true" />
        </span>
      ),
      trailing: () => (
        <Show
          when={server()}
          fallback={
            <span class="ura-set-int-connect">
              <Button
                variant="ghost"
                loading={starting() === vendor}
                ariaLabel={t(waiting() ? 'mcp.signIn.cancelTo' : 'integrations.connectTo', {
                  name,
                })}
                onClick={() => {
                  if (waiting()) void props.api.run('mcp.signOut', { id: vendor });
                  else start(vendor);
                }}
              >
                {t(waiting() ? 'mcp.signIn.cancel' : 'integrations.connect')}
              </Button>
            </span>
          }
        >
          {(current) => <OnSwitch api={props.api} server={current()} />}
        </Show>
      ),
      footer: () => (
        <Show when={server()}>
          {(current) => (
            <span class="ura-set-int-fix">
              <FixButton api={props.api} server={current()} />
            </span>
          )}
        </Show>
      ),
    };
    return { vendor, item };
  });
  const connected = createMemo(() =>
    cards.filter(({ vendor }) => connectedAs(vendor)).map(({ item }) => item),
  );
  const available = createMemo(() => {
    const needle = query().trim().toLowerCase();
    return cards
      .filter(
        ({ vendor }) =>
          !connectedAs(vendor) &&
          `${MCP_INTEGRATIONS[vendor].name} ${t(`integrations.vendor.${vendor}`)}`
            .toLowerCase()
            .includes(needle),
      )
      .map(({ item }) => item);
  });
  const flip = createFlipList({ spring: 'soft', enterFrom: 'none' });
  return (
    <div ref={flip} class="ura-set-sections ura-set-cards ura-set-int ura-set-page-in">
      <CallError api={props.api} />
      <Show when={connected().length > 0}>
        <section class="ura-set-section" aria-labelledby="ura-set-h-connected">
          <div class="ura-set-section-head">
            <h3 id="ura-set-h-connected" class="ura-set-section-title">
              {t('integrations.connected')}
            </h3>
            <p class="ura-set-section-note">{t('mcp.list.note')}</p>
          </div>
          <ActionCardGrid
            ariaLabel={t('integrations.connected')}
            animated
            density="tall"
            items={connected()}
            onOpen={props.onOpen}
          />
        </section>
      </Show>
      <Show when={props.api.ready() && connected().length < VENDORS.length}>
        <section class="ura-set-section" aria-labelledby="ura-set-h-available" data-flip-item="">
          <div class="ura-set-section-head ura-set-role-head">
            <div>
              <h3 id="ura-set-h-available" class="ura-set-section-title">
                {t('integrations.available')}
              </h3>
              <p class="ura-set-section-note">{t('integrations.available.note')}</p>
            </div>
            <SearchField label={t('integrations.search')} value={query()} onInput={setQuery} />
          </div>
          <ActionCardGrid
            ariaLabel={t('integrations.available')}
            animated
            density="tall"
            items={available()}
            empty={<p class="ura-set-kb-empty">{t('integrations.search.none')}</p>}
            onOpen={(vendor) => start(vendor as McpVendor)}
          />
        </section>
      </Show>
    </div>
  );
}

const TABS = ['accounts', 'tools'] as const;
const sectionId = (id: string) => `ura-set-integration-${id}`;
const ACCESS = ['read', 'ask', 'inherit'] as const satisfies readonly McpApproval[];

function IntegrationPage(props: {
  readonly api: McpServers;
  readonly server: McpServer;
  readonly onRemoved: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const rpc = useAppRpc();
  const server = () => props.server;
  const vendor = () => server().vendor;
  const [logins, setLogins] = createSignal<readonly string[]>([]);
  let alive = true;
  onCleanup(() => {
    alive = false;
  });
  if (usesCli(props.server.vendor)) {
    void rpc.call('integrations.cli', {}).then(
      (cli) => {
        if (alive) setLogins(cli.logins);
      },
      () => undefined,
    );
  }
  const offered = createMemo(() =>
    logins().filter((login) => !server().accounts.some((account) => account.login === login)),
  );
  return (
    <div class="ura-set-appearance ura-set-page-in">
      <SectionTabs
        ariaLabel={t('integrations.sections')}
        tabs={TABS.map((id) => ({
          id,
          label: t(id === 'accounts' ? 'integrations.accounts' : 'mcp.tools.title'),
        }))}
        sectionId={sectionId}
      />
      <div class="ura-set-sections ura-set-sections-single">
        <CallError api={props.api} />
        <section
          id={sectionId('accounts')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-integration-accounts"
        >
          <h3 id="ura-set-h-integration-accounts" class="ura-set-section-title">
            {t('integrations.accounts')}
          </h3>
          <PropertyGroup label={t('integrations.accounts')}>
            <PropertyRow
              label={t('settingsShared.use', { name: server().name })}
              description={t('integrations.enabled.info')}
              settingId="integrations.enabled"
              leading={rowIcon(Power)}
            >
              <OnSwitch api={props.api} server={server()} />
            </PropertyRow>
            <Show when={known(server()).length > 1}>
              <PropertyRow
                label={t('integrations.main.label')}
                description={t('integrations.main.info')}
                settingId="integrations.account"
                leading={rowIcon(CircleCheck)}
              >
                <Select
                  label={t('integrations.main.label')}
                  hideLabel
                  value={server().mainId ?? ''}
                  options={known(server()).map((account, index) => ({
                    value: account.id,
                    label:
                      account.login ??
                      t('integrations.account.unnamed', { number: String(index + 1) }),
                  }))}
                  onChange={(account) =>
                    void props.api.run('integrations.setMain', { id: server().id, account })
                  }
                />
              </PropertyRow>
            </Show>
          </PropertyGroup>
          <div class="ura-set-mcp-tools">
            <PropertyGroup label={t('integrations.accounts.list')}>
              <For each={server().accounts} keyed={(account) => account.id}>
                {(account, index) => (
                  <AccountRow
                    api={props.api}
                    server={server()}
                    account={account()}
                    number={index() + 1}
                  />
                )}
              </For>
              <For each={offered()}>
                {(login) => (
                  <PropertyRow
                    label={login}
                    description={t('integrations.cli.offer')}
                    settingId="integrations.cli"
                    leading={avatar(login)}
                  >
                    <Button
                      variant="ghost"
                      ariaLabel={t('integrations.cli.add', { name: login })}
                      onClick={() => void connect(props.api, { vendor: 'github', cli: login })}
                    >
                      {t('integrations.add')}
                    </Button>
                  </PropertyRow>
                )}
              </For>
              <Show when={!usesCli(vendor())}>
                <DashedAddButton
                  label={t('integrations.addAccount')}
                  onClick={() => {
                    const id = vendor();
                    if (id) void connect(props.api, { vendor: id });
                  }}
                />
              </Show>
            </PropertyGroup>
          </div>
          <Show when={canRunOwn(vendor())}>
            <div class="ura-set-mcp-tools">
              <PropertyGroup label={t('integrations.own.label')}>
                <OwnServerRow
                  onConnect={(host) => void connect(props.api, { vendor: 'gitlab', host })}
                />
              </PropertyGroup>
            </div>
          </Show>
        </section>
        <ToolsSection
          id={sectionId('tools')}
          api={props.api}
          server={server()}
          label={t('integrations.access.label')}
          options={ACCESS.map((value) => ({ value, label: t(`integrations.access.${value}`) }))}
          copy={(access) => t(`integrations.access.${access === 'allow' ? 'inherit' : access}Info`)}
          empty={t('integrations.tools.empty')}
        />
        <ResetSection
          id="integration"
          action="remove"
          label={t('integrations.remove.label', { name: server().name })}
          description={t(
            known(server()).length > 1 ? 'integrations.remove.all' : 'integrations.remove.one',
          )}
          ariaLabel={t('mcp.remove.aria', { name: server().name })}
          onConfirm={() =>
            void props.api.run('mcp.remove', { id: server().id }).then((done) => {
              if (done) props.onRemoved();
            })
          }
        />
      </div>
    </div>
  );
}

const avatar = (login: string) => (
  <span class="ura-set-row-icon ura-set-avatar" aria-hidden="true">
    {login.slice(0, 1).toUpperCase() || '?'}
  </span>
);

function AccountRow(props: {
  readonly api: McpServers;
  readonly server: McpServer;
  readonly account: McpAccount;
  readonly number: number;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const account = () => props.account;
  const name = () =>
    account().login ?? t('integrations.account.unnamed', { number: String(props.number) });
  const status = () => {
    if (account().state === 'signing_in') return t('mcp.state.signing_in');
    if (account().state !== 'ready') return t('mcp.state.signed_out');
    if (account().host) return account().host;
    return t(account().source === 'cli' ? 'integrations.cli.from' : 'settingsShared.signedIn');
  };
  const target = () => ({ id: props.server.id, account: account().id });
  return (
    <PropertyRow
      label={name()}
      description={
        <span
          role="status"
          class={account().state === 'signed_out' ? 'ura-set-error-text' : undefined}
        >
          {status()}
        </span>
      }
      leading={avatar(account().login ?? '')}
    >
      <Show when={account().source === 'browser'}>
        <Button
          variant="ghost"
          ariaLabel={t(
            account().state === 'ready'
              ? 'integrations.signOut'
              : account().state === 'signing_in'
                ? 'mcp.signIn.cancelTo'
                : 'mcp.signIn.to',
            { name: name() },
          )}
          onClick={() =>
            account().state === 'signed_out'
              ? props.api.signIn(props.server.id, account().id)
              : void props.api.run('mcp.signOut', target())
          }
        >
          {t(
            account().state === 'ready'
              ? 'mcp.signIn.out'
              : account().state === 'signing_in'
                ? 'mcp.signIn.cancel'
                : 'mcp.signIn.label',
          )}
        </Button>
      </Show>
      {/* The last one goes with the integration itself, further down. */}
      <Show when={account().state !== 'signing_in' && known(props.server).length > 1}>
        <IconButton
          ariaLabel={t('projectPage.env.remove', { name: name() })}
          dataTooltip={t('settingsShared.remove.title')}
          icon={<X class="stroke-icon w-4 h-4" aria-hidden="true" />}
          onClick={() => void props.api.run('integrations.removeAccount', target())}
        />
      </Show>
    </PropertyRow>
  );
}

/** `gitlab.example.com` from whatever was typed, or `null`. */
function hostIn(typed: string): string | null {
  const address = /^https?:\/\//i.test(typed) ? typed : `https://${typed}`;
  if (!URL.canParse(address)) return null;
  const { host } = new URL(address);
  return /^[a-z0-9.-]+\.[a-z0-9.-]+(:\d+)?$/i.test(host) ? host : null;
}

/** Needs a button: leaving the field must not open a browser window. */
function OwnServerRow(props: { readonly onConnect: (host: string) => void }): JSX.Element {
  const t = usePrimitiveTranslate();
  const [address, setAddress] = createSignal('');
  const [bad, setBad] = createSignal(false);
  const submit = () => {
    const host = hostIn(address().trim());
    setBad(host === null);
    if (host === null) return;
    props.onConnect(host);
    setAddress('');
  };
  return (
    <PropertyRow
      label={t('integrations.own.label')}
      description={
        <Show when={bad()} fallback={t('integrations.own.info')}>
          <span class="ura-set-error-text">{t('mcp.error.invalid_address')}</span>
        </Show>
      }
      settingId="integrations.server"
      leading={rowIcon(Globe)}
    >
      <span class="ura-set-own-server">
        <Input
          label={t('integrations.own.address')}
          hideLabel
          value={address()}
          placeholder="gitlab.example.com"
          spellcheck={false}
          onInput={(value) => {
            setAddress(value);
            setBad(false);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') submit();
          }}
        />
      </span>
      <Button variant="ghost" disabled={address().trim() === ''} onClick={submit}>
        {t('mcp.signIn.label')}
      </Button>
    </PropertyRow>
  );
}
