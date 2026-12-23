/**
 * Integrations mock: ready-made connections. The user only signs in; what runs underneath (MCP servers) stays out of
 * sight. Nothing is connected at first. Seeds: `&integrations=sample`, `&integration=<id>` (with the samples).
 */
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { Button, Input, Select } from '../../components/primitives';
import { ActionCardGrid, type ActionCardItem, IconButton } from '../../primitives/controls';
import { DashedAddButton } from '../../primitives/controls/DashedAddButton';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import { CircleCheck, Globe, Power, X } from '../../primitives/icon';
import { createFlipList } from '../../primitives/motion';
import { useIndexSubpage } from '../../primitives/tabs';
import { AnchorTabs } from './AnchorTabs';
import { FixButton, OnSwitch, statusOf, ToolsSection } from './McpPage';
import {
  type CatalogueServer,
  CLI_LOGIN,
  INTEGRATIONS,
  type McpApproval,
  type McpMockApi,
  type MockAccount,
  type MockServer,
} from './mcp-mock';
import { MOCK_PARAMS } from './mock-state';
import { addressError, SearchField } from './ProviderForms';
import { ResetSection } from './ResetSection';
import { rowIcon } from './row-icon';

const TABS = [
  { id: 'accounts', label: 'Accounts' },
  { id: 'tools', label: 'Tools' },
] as const;
const sectionId = (id: string) => `ura-set-integration-${id}`;

const ACCESS: { value: McpApproval; label: string }[] = [
  { value: 'read', label: 'Read only' },
  { value: 'ask', label: 'Ask before changes' },
  { value: 'inherit', label: 'Same as chat' },
];
const accessCopy = (access: McpApproval): string => {
  if (access === 'read') return "They can look things up, but can't change anything.";
  if (access === 'ask') return 'They can look things up, and ask you before they change something.';
  return "They follow the chat's permissions.";
};

export function IntegrationsPage(props: { readonly api: McpMockApi }) {
  const [openId, setOpenId] = createSignal(MOCK_PARAMS.get('integration') ?? undefined);
  const open = createMemo(() => props.api.servers.find((entry) => entry.id === openId()));
  const announce = useIndexSubpage();
  const back = () => setOpenId(undefined);
  createEffect(
    () => {
      const server = open();
      if (!server) return null;
      const entry = INTEGRATIONS.find((known) => known.id === server.vendor);
      return { title: server.name, description: entry?.description ?? '' };
    },
    (page) => {
      announce(page && { ...page, onBack: back });
    },
  );
  createEffect(openId, () => {
    document.querySelector('.ura-index-sheet-body')?.scrollTo(0, 0);
  });
  onCleanup(() => announce(null));
  return (
    <Show when={open()} fallback={<IntegrationList api={props.api} onOpen={setOpenId} />}>
      {(server) => (
        <IntegrationPage
          api={props.api}
          server={server()}
          onRemove={() => {
            const { id } = server();
            back();
            props.api.remove(id);
          }}
        />
      )}
    </Show>
  );
}

/** Its accounts, without one whose first sign-in is still open. */
const known = (server: MockServer) => server.accounts.filter((account) => account.login !== '');

/** The card's second line: whose account it is, or what is going on. */
function cardStatus(server: MockServer): string {
  if (server.state === 'signing_in') return 'Continue in your browser';
  // Off shows on the switch already.
  if (server.account && (!server.on || server.state === 'ready')) {
    const more = known(server).length - 1;
    return more > 0 ? `${server.account} + ${more} more` : server.account;
  }
  return statusOf(server).text;
}

function IntegrationList(props: {
  readonly api: McpMockApi;
  readonly onOpen: (id: string) => void;
}) {
  const [query, setQuery] = createSignal('');
  const serverOf = (vendor: string) => props.api.servers.find((server) => server.vendor === vendor);
  /** One counts as connected once it has been signed in to; until then its card stays where it was clicked. */
  const connectedAs = (vendor: string) =>
    props.api.connected().find((server) => server.vendor === vendor);
  const start = (entry: CatalogueServer) => {
    if (!serverOf(entry.id)) props.api.add({ ...entry, vendor: entry.id });
  };

  /** One lasting card per service, so it can glide from Available to Connected. */
  const cards = INTEGRATIONS.map((entry) => {
    const server = () => connectedAs(entry.id);
    const waiting = () => serverOf(entry.id) !== undefined && !server();
    const item: ActionCardItem = {
      id: entry.id,
      label: entry.name,
      get description() {
        const current = serverOf(entry.id);
        return current ? cardStatus(current) : entry.description;
      },
      get error() {
        const current = server();
        return current?.on === true && statusOf(current).bad === true;
      },
      leading: () => (
        <span class="ura-set-int-logo" data-off={server()?.on === false ? 'true' : undefined}>
          <entry.glyph aria-hidden="true" />
        </span>
      ),
      trailing: () => (
        <Show
          when={server()}
          fallback={
            <span class="ura-set-int-connect">
              <Button
                variant="ghost"
                ariaLabel={
                  waiting() ? `Cancel signing in to ${entry.name}` : `Connect ${entry.name}`
                }
                onClick={() => {
                  const pending = serverOf(entry.id);
                  if (pending) props.api.remove(pending.id);
                  else start(entry);
                }}
              >
                {waiting() ? 'Cancel' : 'Connect'}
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
    return { entry, item };
  });
  const connected = createMemo(() =>
    cards.filter(({ entry }) => connectedAs(entry.id)).map(({ item }) => item),
  );
  const available = createMemo(() => {
    const needle = query().trim().toLowerCase();
    return cards
      .filter(
        ({ entry }) =>
          !connectedAs(entry.id) &&
          `${entry.name} ${entry.description}`.toLowerCase().includes(needle),
      )
      .map(({ item }) => item);
  });
  const flip = createFlipList({ spring: 'soft', enterFrom: 'none' });
  return (
    <div ref={flip} class="ura-set-sections ura-set-cards ura-set-int ura-set-page-in">
      <Show when={connected().length > 0}>
        <section class="ura-set-section" aria-labelledby="ura-set-h-connected">
          <div class="ura-set-section-head">
            <h3 id="ura-set-h-connected" class="ura-set-section-title">
              Connected
            </h3>
            <p class="ura-set-section-note">
              Shared by all your harnesses, except Pi and Auggie, which can't use them.
            </p>
          </div>
          <ActionCardGrid
            ariaLabel="Connected"
            animated
            density="tall"
            items={connected()}
            onOpen={(vendor) => {
              const server = connectedAs(vendor);
              if (server) props.onOpen(server.id);
            }}
          />
        </section>
      </Show>
      <Show when={connected().length < INTEGRATIONS.length}>
        <section class="ura-set-section" aria-labelledby="ura-set-h-available" data-flip-item="">
          <div class="ura-set-section-head ura-set-role-head">
            <div>
              <h3 id="ura-set-h-available" class="ura-set-section-title">
                Available
              </h3>
              <p class="ura-set-section-note">You sign in on their website, in your own browser.</p>
            </div>
            <SearchField label="Search integrations" value={query()} onInput={setQuery} />
          </div>
          <ActionCardGrid
            ariaLabel="Available"
            animated
            density="tall"
            items={available()}
            empty={
              <p class="ura-set-kb-empty">
                Not in this list. You can still add it under MCP servers.
              </p>
            }
            onOpen={(vendor) => {
              const entry = INTEGRATIONS.find((known) => known.id === vendor);
              if (entry) start(entry);
            }}
          />
        </section>
      </Show>
    </div>
  );
}

/** Services a company can run itself. */
const OWN_SERVER: Readonly<Record<string, { description: string; placeholder: string }>> = {
  github: {
    description: 'For GitHub Enterprise at your company.',
    placeholder: 'https://github.example.com',
  },
  gitlab: {
    description: 'For a GitLab your company runs itself.',
    placeholder: 'https://gitlab.example.com',
  },
};

function IntegrationPage(props: {
  readonly api: McpMockApi;
  readonly server: MockServer;
  readonly onRemove: () => void;
}) {
  const server = () => props.server;
  const cliOffered = () =>
    server().vendor === 'github' && !server().accounts.some((account) => account.source === 'cli');
  return (
    <div class="ura-set-appearance ura-set-page-in">
      <AnchorTabs ariaLabel="Integration sections" tabs={TABS} sectionId={sectionId} />
      <div class="ura-set-sections ura-set-sections-single">
        <section
          id={sectionId('accounts')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-integration-accounts"
        >
          <h3 id="ura-set-h-integration-accounts" class="ura-set-section-title">
            Accounts
          </h3>
          <PropertyGroup label="Accounts">
            <PropertyRow
              label={`Use ${server().name}`}
              description="When off, agents don't see its tools. You stay signed in."
              settingId="integrations.enabled"
              leading={rowIcon(Power)}
            >
              <OnSwitch api={props.api} server={server()} />
            </PropertyRow>
            <Show when={known(server()).length > 1}>
              <PropertyRow
                label="Default account"
                description="Chats use this one. A project can pick another."
                settingId="integrations.account"
                leading={rowIcon(CircleCheck)}
              >
                <Select
                  label="Default account"
                  hideLabel
                  value={server().mainId ?? ''}
                  options={known(server()).map((account) => ({
                    value: account.id,
                    label: account.login,
                  }))}
                  onChange={(accountId) => props.api.setMain(server().id, accountId)}
                />
              </PropertyRow>
            </Show>
          </PropertyGroup>
          <div class="ura-set-mcp-tools">
            <PropertyGroup label="Your accounts">
              <For each={server().accounts} keyed={(account) => account.id}>
                {(account) => <AccountRow api={props.api} server={server()} account={account()} />}
              </For>
              <Show when={cliOffered()}>
                <PropertyRow
                  label={CLI_LOGIN}
                  description="Already signed in to the GitHub CLI on this computer."
                  settingId="integrations.cli"
                  leading={avatar(CLI_LOGIN)}
                >
                  <Button
                    variant="ghost"
                    ariaLabel={`Add ${CLI_LOGIN}`}
                    onClick={() => props.api.addAccount(server().id, { cli: true })}
                  >
                    Add
                  </Button>
                </PropertyRow>
              </Show>
              <DashedAddButton
                label="Add account"
                onClick={() => props.api.addAccount(server().id)}
              />
            </PropertyGroup>
          </div>
          <Show when={OWN_SERVER[server().vendor ?? '']}>
            {(own) => (
              <div class="ura-set-mcp-tools">
                <PropertyGroup label="Your own server">
                  <OwnServerRow
                    name={server().name}
                    description={own().description}
                    placeholder={own().placeholder}
                    onConnect={(host) => props.api.addAccount(server().id, { host })}
                  />
                </PropertyGroup>
              </div>
            )}
          </Show>
        </section>
        <ToolsSection
          id={sectionId('tools')}
          api={props.api}
          server={server()}
          label="What agents can do"
          options={ACCESS}
          copy={accessCopy}
          empty="They show up here once you're signed in."
        />
        <ResetSection
          id="integration"
          action="remove"
          label={`Remove ${server().name}`}
          description={
            known(server()).length > 1
              ? 'Also signs out all its accounts. You can connect it again later.'
              : 'Also forgets its sign-in. You can connect it again later.'
          }
          ariaLabel={`Hold to remove ${server().name}`}
          onConfirm={props.onRemove}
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
  readonly api: McpMockApi;
  readonly server: MockServer;
  readonly account: MockAccount;
}) {
  const account = () => props.account;
  const name = () => account().login || 'New account';
  const where = () =>
    account().host ?? (account().source === 'cli' ? 'From the GitHub CLI' : 'Signed in');
  return (
    <PropertyRow
      label={name()}
      description={
        <span
          role="status"
          class={account().state === 'signed_out' ? 'ura-set-error-text' : undefined}
        >
          {account().state === 'ready'
            ? where()
            : account().state === 'signing_in'
              ? 'Continue in your browser'
              : 'Signed out'}
        </span>
      }
      leading={avatar(account().login)}
    >
      <Show when={account().source === 'browser'}>
        <Button
          variant="ghost"
          ariaLabel={
            account().state === 'ready'
              ? `Sign out ${name()}`
              : account().state === 'signing_in'
                ? `Cancel signing in ${name()}`
                : `Sign in ${name()}`
          }
          onClick={() =>
            account().state === 'signed_out'
              ? props.api.signInAccount(props.server.id, account().id)
              : props.api.signOutAccount(props.server.id, account())
          }
        >
          {account().state === 'ready'
            ? 'Sign out'
            : account().state === 'signing_in'
              ? 'Cancel'
              : 'Sign in'}
        </Button>
      </Show>
      {/* The last one goes with the integration itself, further down. */}
      <Show when={account().login !== '' && known(props.server).length > 1}>
        <IconButton
          ariaLabel={`Remove ${name()}`}
          dataTooltip="Remove account"
          icon={<X class="stroke-icon w-4 h-4" aria-hidden="true" />}
          onClick={() => props.api.removeAccount(props.server.id, account().id)}
        />
      </Show>
    </PropertyRow>
  );
}

/** Needs a button: leaving the field must not open a browser window. */
function OwnServerRow(props: {
  readonly name: string;
  readonly description: string;
  readonly placeholder: string;
  readonly onConnect: (host: string) => void;
}) {
  const [address, setAddress] = createSignal('');
  const [error, setError] = createSignal<string>();
  const submit = () => {
    const problem = addressError(address().trim());
    setError(problem);
    if (problem) return;
    props.onConnect(new URL(address().trim()).host);
    setAddress('');
  };
  return (
    <PropertyRow
      label="Your own server"
      description={error() ? <span class="ura-set-error-text">{error()}</span> : props.description}
      settingId="integrations.server"
      leading={rowIcon(Globe)}
    >
      <span class="ura-set-own-server">
        <Input
          label={`${props.name} server address`}
          hideLabel
          value={address()}
          placeholder={props.placeholder}
          spellcheck={false}
          onInput={(value) => {
            setAddress(value);
            setError(undefined);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') submit();
          }}
        />
      </span>
      <Button variant="ghost" disabled={address().trim() === ''} onClick={submit}>
        Sign in
      </Button>
    </PropertyRow>
  );
}
