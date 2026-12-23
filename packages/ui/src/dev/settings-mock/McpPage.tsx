/**
 * MCP servers mock: the user's own servers, each opening its own page, added by hand or from another tool's config.
 * It starts empty. Seeds: `&servers=sample`, `&server=<id>` (with the samples), `&view=custom|import`.
 */
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  onCleanup,
  Show,
  Switch as Switcher,
} from 'solid-js';
import {
  Button,
  Checkbox,
  SegmentedControl,
  Select,
  Switch,
  Textarea,
} from '../../components/primitives';
import { DashedAddButton } from '../../primitives/controls/DashedAddButton';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import {
  ChevronRight,
  Download,
  Folder,
  Globe,
  Pencil,
  Plug,
  Power,
  Pulse,
  ShieldCheck,
  SquareTerminal,
  Terminal,
} from '../../primitives/icon';
import { useIndexSubpage } from '../../primitives/tabs';
import { AnchorTabs } from './AnchorTabs';
import {
  CATALOGUE,
  FOUND,
  type FoundServer,
  isWebAddress,
  type McpApproval,
  type McpMockApi,
  type McpTool,
  type McpTransport,
  type MockServer,
  parseConfig,
  serverGlyph,
} from './mcp-mock';
import { MOCK_PARAMS } from './mock-state';
import { type EnvVariable, VariableRows } from './ProjectRepo';
import { addressError, FieldRow, nameError, SearchField } from './ProviderForms';
import { ResetSection } from './ResetSection';
import { rowIcon } from './row-icon';

type View = 'list' | 'custom' | 'import' | { readonly server: string };

const PAGES = {
  custom: {
    title: 'Add a server',
    description: 'A program on this computer, or a web address.',
  },
  import: {
    title: 'Import servers',
    description: 'Copies them here. The other tool keeps its own.',
  },
};

function seedView(): View {
  const server = MOCK_PARAMS.get('server');
  if (server) return { server };
  const view = MOCK_PARAMS.get('view');
  return view === 'custom' || view === 'import' ? view : 'list';
}

export function McpPage(props: { readonly api: McpMockApi }) {
  const [view, setView] = createSignal<View>(seedView());
  const open = createMemo(() => {
    const current = view();
    return typeof current === 'object'
      ? props.api.servers.find((server) => server.id === current.server)
      : undefined;
  });
  const announce = useIndexSubpage();
  const back = () => setView('list');
  createEffect(
    () => {
      const current = view();
      if (typeof current === 'string') return current === 'list' ? null : PAGES[current];
      const server = open();
      return server ? { title: server.name, description: server.address } : null;
    },
    (page) => {
      announce(page && { ...page, onBack: back });
    },
  );
  createEffect(view, () => {
    document.querySelector('.ura-index-sheet-body')?.scrollTo(0, 0);
  });
  onCleanup(() => announce(null));
  return (
    <Switcher fallback={<ServerList api={props.api} onView={setView} />}>
      <Match when={open()}>
        {(server) => (
          <ServerPage
            api={props.api}
            server={server()}
            onRemove={() => {
              const { id } = server();
              back();
              props.api.remove(id);
            }}
          />
        )}
      </Match>
      <Match when={view() === 'custom'}>
        <CustomPage api={props.api} onOpen={(server) => setView({ server })} />
      </Match>
      <Match when={view() === 'import'}>
        <ImportPage api={props.api} onDone={back} />
      </Match>
    </Switcher>
  );
}

/** One line on how it is doing; what needs the user is red. */
export function statusOf(server: MockServer): { text: string; bad?: boolean } {
  if (!server.on) return { text: 'Off' };
  switch (server.state) {
    case 'connecting':
      return { text: 'Connecting' };
    case 'signing_in':
      return { text: 'Finish signing in in your browser.' };
    case 'signed_out':
      return { text: 'Signed out', bad: true };
    case 'error':
      return {
        text: isWebAddress(server.address) ? "Can't be reached" : "Doesn't start",
        bad: true,
      };
    case 'ready': {
      if (server.account) return { text: `Signed in as ${server.account}` };
      const all = server.tools.length;
      const on = server.tools.filter((tool) => tool.on).length;
      const count = on === all ? `${all}` : `${on} of ${all}`;
      return { text: `${count} ${all === 1 ? 'tool' : 'tools'}` };
    }
  }
}

export function Status(props: { readonly server: MockServer }) {
  const status = () => statusOf(props.server);
  return (
    <span role="status" class={status().bad ? 'ura-set-error-text' : undefined}>
      {status().text}
    </span>
  );
}

/** The one thing that gets it working again. */
export function FixButton(props: { readonly api: McpMockApi; readonly server: MockServer }) {
  const fix = createMemo(() => {
    const { id, name, on, state } = props.server;
    if (!on) return undefined;
    if (state === 'signed_out')
      return { text: 'Sign in', label: `Sign in to ${name}`, run: () => props.api.signIn(id) };
    if (state === 'signing_in')
      return {
        text: 'Cancel',
        label: `Cancel signing in to ${name}`,
        run: () => props.api.signOut(id),
      };
    if (state === 'error')
      return { text: 'Try again', label: `Try ${name} again`, run: () => props.api.connect(id) };
    return undefined;
  });
  return (
    <Show when={fix()}>
      {(current) => (
        <Button variant="ghost" ariaLabel={current().label} onClick={() => current().run()}>
          {current().text}
        </Button>
      )}
    </Show>
  );
}

export function OnSwitch(props: { readonly api: McpMockApi; readonly server: MockServer }) {
  return (
    <Switch
      ariaLabel={`Use ${props.server.name}`}
      checked={props.server.on}
      onChange={(on) => {
        const { id, state } = props.server;
        props.api.edit(id, (draft) => {
          draft.on = on;
        });
        if (on && state === 'ready') props.api.connect(id);
      }}
    />
  );
}

export function ServerCards(props: {
  readonly label: string;
  readonly api: McpMockApi;
  readonly servers: readonly MockServer[];
  readonly onOpen: (id: string) => void;
}) {
  return (
    <ul class="ura-harness-list ura-set-harness-list" aria-label={props.label}>
      <For each={props.servers} keyed={(server) => server.id}>
        {(server) => (
          <li class="ura-harness-item">
            <div class="ura-harness-card">
              <div class="ura-harness-row-head">
                {rowIcon(serverGlyph(server()))}
                <div class="ura-set-harness-copy">
                  <button
                    type="button"
                    class="ura-set-harness-name"
                    onClick={() => props.onOpen(server().id)}
                  >
                    {server().name}
                    <ChevronRight class="stroke-icon w-3 h-3" aria-hidden="true" />
                  </button>
                  <span class="ura-set-harness-note">
                    <Status server={server()} />
                  </span>
                </div>
                <div class="ura-harness-row-controls">
                  <FixButton api={props.api} server={server()} />
                  <OnSwitch api={props.api} server={server()} />
                </div>
              </div>
            </div>
          </li>
        )}
      </For>
    </ul>
  );
}

function ServerList(props: { readonly api: McpMockApi; readonly onView: (view: View) => void }) {
  return (
    <div class="ura-set-sections ura-set-sections-single">
      <section class="ura-set-section" aria-labelledby="ura-set-h-mcp">
        <div class="ura-set-section-head ura-set-role-head">
          <div>
            <h3 id="ura-set-h-mcp" class="ura-set-section-title">
              Your servers
            </h3>
            <p class="ura-set-section-note">
              Shared by all your harnesses, except Pi and Auggie, which can't use them.
            </p>
          </div>
          <Button
            variant="ghost"
            leadingIcon={<Download class="stroke-icon w-4 h-4" aria-hidden="true" />}
            onClick={() => props.onView('import')}
          >
            Import
          </Button>
        </div>
        <Show when={props.api.servers.length > 0}>
          <ServerCards
            label="Your servers"
            api={props.api}
            servers={props.api.servers}
            onOpen={(server) => props.onView({ server })}
          />
        </Show>
        <DashedAddButton
          bare
          label="Add server"
          empty={props.api.servers.length === 0}
          emptyTitle="No servers yet."
          emptyDescription="Add one from its command or web address."
          onClick={() => props.onView('custom')}
        />
      </section>
    </div>
  );
}

const TABS = [
  { id: 'connection', label: 'Connection' },
  { id: 'tools', label: 'Tools' },
] as const;
const sectionId = (id: string) => `ura-set-mcp-${id}`;

const TRANSPORTS: { value: McpTransport; label: string }[] = [
  { value: 'auto', label: 'Automatic' },
  { value: 'http', label: 'Streamable HTTP' },
  { value: 'sse', label: 'SSE (older)' },
];

const APPROVALS: { value: McpApproval; label: string }[] = [
  { value: 'inherit', label: 'Same as chat' },
  { value: 'allow', label: 'Allow' },
  { value: 'ask', label: 'Ask first' },
];
const APPROVAL_COPY: Record<McpApproval, string> = {
  read: "They can't change anything.",
  inherit: "They follow the chat's permissions.",
  allow: 'Agents can use them without asking.',
  ask: 'Agents have to ask you each time.',
};

const addressProblem = (address: string): string | undefined => {
  if (address === '') return 'Enter a command or a web address.';
  return isWebAddress(address) ? addressError(address) : undefined;
};

const RUNS_IN = [
  { value: 'windows', label: 'Windows' },
  { value: 'wsl', label: 'WSL' },
] as const;

function RunsInRow(props: {
  readonly value: MockServer['runsIn'];
  readonly onChange: (value: MockServer['runsIn']) => void;
}) {
  return (
    <PropertyRow
      label="Runs in"
      description="Where the command is installed."
      settingId="mcp.runsIn"
      leading={rowIcon(Terminal)}
    >
      <SegmentedControl
        ariaLabel="Runs in"
        value={props.value}
        options={RUNS_IN}
        onChange={(value) => props.onChange(value)}
      />
    </PropertyRow>
  );
}

const headerProblem = (name: string) =>
  /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(name) ? undefined : "Headers can't contain spaces.";
const variableProblem = (name: string) =>
  /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)
    ? undefined
    : 'Use letters, numbers and underscores, not starting with a number.';

/** Headers for a web address, environment variables for a command. */
function SecretRows(props: {
  readonly web: boolean;
  readonly variables: readonly EnvVariable[];
  readonly onChange: (next: EnvVariable[]) => void;
}) {
  return (
    <VariableRows
      label={props.web ? 'Headers' : 'Environment variables'}
      description={
        props.web
          ? 'Sent with every request, such as an API key. Kept on this computer.'
          : 'Only this server can read these. Kept on this computer.'
      }
      settingId="mcp.variables"
      placeholder={props.web ? 'Authorization' : undefined}
      check={props.web ? headerProblem : variableProblem}
      variables={props.variables}
      onChange={(next) => props.onChange(next)}
    />
  );
}

function ServerPage(props: {
  readonly api: McpMockApi;
  readonly server: MockServer;
  readonly onRemove: () => void;
}) {
  const server = () => props.server;
  const web = () => isWebAddress(server().address);
  const edit = (change: (draft: MockServer) => void) => props.api.edit(props.server.id, change);
  /** For changes that only count once it has started again. */
  const editAndConnect = (change: (draft: MockServer) => void) => {
    const { id, on, state } = props.server;
    edit(change);
    if (on && state !== 'signed_out' && state !== 'signing_in') props.api.connect(id);
  };
  return (
    <div class="ura-set-appearance ura-set-page-in">
      <AnchorTabs ariaLabel="Server sections" tabs={TABS} sectionId={sectionId} />
      <div class="ura-set-sections ura-set-sections-single">
        <section
          id={sectionId('connection')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-mcp-connection"
        >
          <h3 id="ura-set-h-mcp-connection" class="ura-set-section-title">
            Connection
          </h3>
          <PropertyGroup label="Connection">
            <PropertyRow
              label="Use this server"
              description="When off, agents don't see its tools."
              settingId="mcp.server.enabled"
              leading={rowIcon(Power)}
            >
              <OnSwitch api={props.api} server={server()} />
            </PropertyRow>
            <PropertyRow
              label="Status"
              description={<Status server={server()} />}
              settingId="mcp.server.status"
              leading={rowIcon(Pulse)}
              disabled={!server().on}
            >
              <Show when={server().signIn && server().state === 'ready'}>
                <Button
                  variant="ghost"
                  disabled={!server().on}
                  onClick={() => props.api.signOut(server().id)}
                >
                  Sign out
                </Button>
              </Show>
              <Show
                when={server().state === 'ready' || server().state === 'connecting'}
                fallback={<FixButton api={props.api} server={server()} />}
              >
                <Button
                  variant="secondary"
                  disabled={!server().on}
                  loading={server().on && server().state === 'connecting'}
                  loadingLabel="Connecting"
                  onClick={() => props.api.connect(server().id)}
                >
                  Reconnect
                </Button>
              </Show>
            </PropertyRow>
            <FieldRow
              label="Name"
              description="Agents see it too."
              settingId="mcp.server.name"
              glyph={Pencil}
              value={server().name}
              validate={(name) =>
                nameError(name) ??
                (props.api.isTaken(name, server().id) ? 'Another server has this name.' : undefined)
              }
              onSave={(name) =>
                edit((draft) => {
                  draft.name = name;
                })
              }
            />
            <FieldRow
              label={web() ? 'Address' : 'Command'}
              description={
                web() ? 'Where the server is online.' : 'Starts the server on this computer.'
              }
              settingId="mcp.server.address"
              glyph={web() ? Globe : SquareTerminal}
              monospace={!web()}
              value={server().address}
              validate={addressProblem}
              onSave={(address) =>
                editAndConnect((draft) => {
                  draft.address = address;
                })
              }
            />
            <Show
              when={web()}
              fallback={
                <>
                  <RunsInRow
                    value={server().runsIn}
                    onChange={(runsIn) =>
                      editAndConnect((draft) => {
                        draft.runsIn = runsIn;
                      })
                    }
                  />
                  <FieldRow
                    label="Folder"
                    description="The folder it's told to work in. A server can still ignore this."
                    settingId="mcp.server.folder"
                    glyph={Folder}
                    monospace
                    value={server().folder}
                    placeholder="The chat's project"
                    onSave={(folder) =>
                      editAndConnect((draft) => {
                        draft.folder = folder;
                      })
                    }
                  />
                </>
              }
            >
              <PropertyRow
                label="Connection type"
                description="Only change this if a server's docs tell you to."
                settingId="mcp.server.transport"
                leading={rowIcon(Plug)}
              >
                <Select
                  label="Connection type"
                  hideLabel
                  value={server().transport}
                  options={TRANSPORTS}
                  onChange={(transport) =>
                    editAndConnect((draft) => {
                      draft.transport = transport;
                    })
                  }
                />
              </PropertyRow>
            </Show>
            <SecretRows
              web={web()}
              variables={server().variables}
              onChange={(variables) =>
                edit((draft) => {
                  draft.variables = variables;
                })
              }
            />
          </PropertyGroup>
        </section>

        <ToolsSection
          id={sectionId('tools')}
          api={props.api}
          server={server()}
          label="When an agent uses them"
          options={APPROVALS}
          copy={(approval) => APPROVAL_COPY[approval]}
          empty="They show up here once the server is connected."
        />

        <ResetSection
          id="mcp-server"
          action="remove"
          label="Remove this server"
          description={`Also forgets its ${server().signIn ? 'sign-in' : web() ? 'headers' : 'variables'}. You can add it again later.`}
          ariaLabel={`Hold to remove ${server().name}`}
          onConfirm={props.onRemove}
        />
      </div>
    </div>
  );
}

/** What agents may do with a server's tools, and a switch for each of them. */
export function ToolsSection(props: {
  readonly id: string;
  readonly api: McpMockApi;
  readonly server: MockServer;
  readonly label: string;
  readonly options: { value: McpApproval; label: string }[];
  readonly copy: (approval: McpApproval) => string;
  /** Shown while there are no tools to list. */
  readonly empty: string;
}) {
  const server = () => props.server;
  const edit = (change: (draft: MockServer) => void) => props.api.edit(props.server.id, change);
  const [query, setQuery] = createSignal('');
  const hits = createMemo(() => {
    const needle = query().trim().toLowerCase();
    return server().tools.filter((tool) =>
      `${tool.name} ${tool.description}`.toLowerCase().includes(needle),
    );
  });
  const anyOn = () => server().tools.some((tool) => tool.on);
  /** Read only wins over the tool's own switch, which comes back afterwards. */
  const blocked = (tool: McpTool) => tool.changes && server().approval === 'read';
  return (
    <section id={props.id} class="ura-set-section" aria-labelledby="ura-set-h-mcp-tools">
      <div class="ura-set-section-head ura-set-role-head">
        <div>
          <h3 id="ura-set-h-mcp-tools" class="ura-set-section-title">
            Tools
          </h3>
          <p class="ura-set-section-note">
            {server().tools.length > 0
              ? 'Switch off what you never need. Fewer tools also leave more room in the chat.'
              : props.empty}
          </p>
        </div>
        <Show when={server().tools.length > 0}>
          <Button
            variant="ghost"
            onClick={() => {
              const on = !anyOn();
              edit((draft) => {
                for (const tool of draft.tools) tool.on = on;
              });
            }}
          >
            {anyOn() ? 'Turn all off' : 'Turn all on'}
          </Button>
        </Show>
      </div>
      <PropertyGroup label="Tools">
        <PropertyRow
          label={props.label}
          description={props.copy(server().approval)}
          settingId="mcp.server.approval"
          leading={rowIcon(ShieldCheck)}
        >
          <span class="ura-set-tool-policy">
            <Select
              label={props.label}
              hideLabel
              value={server().approval}
              options={props.options}
              onChange={(approval) =>
                edit((draft) => {
                  draft.approval = approval;
                })
              }
            />
          </span>
        </PropertyRow>
      </PropertyGroup>
      <Show when={server().tools.length > 0}>
        <Show when={server().tools.length > 8}>
          <SearchField label="Search tools" value={query()} onInput={setQuery} />
        </Show>
        <Show when={hits().length > 0} fallback={<p class="ura-set-kb-empty">No tool found.</p>}>
          <div class="ura-set-mcp-tools">
            <PropertyGroup label="Available tools">
              <For each={hits()} keyed={(tool) => tool.name}>
                {(tool) => (
                  <PropertyRow label={tool().description} description={<code>{tool().name}</code>}>
                    <Show when={tool().changes}>
                      <span class="ura-set-harness-note">Makes changes</span>
                    </Show>
                    <Switch
                      ariaLabel={tool().description}
                      checked={tool().on && !blocked(tool())}
                      disabled={blocked(tool())}
                      onChange={(on) => {
                        const { name } = tool();
                        edit((draft) => {
                          const entry = draft.tools.find((other) => other.name === name);
                          if (entry) entry.on = on;
                        });
                      }}
                    />
                  </PropertyRow>
                )}
              </For>
            </PropertyGroup>
          </div>
        </Show>
      </Show>
    </section>
  );
}

function CustomPage(props: { readonly api: McpMockApi; readonly onOpen: (id: string) => void }) {
  const [name, setName] = createSignal('');
  const [address, setAddress] = createSignal('');
  const [runsIn, setRunsIn] = createSignal<MockServer['runsIn']>('windows');
  const [variables, setVariables] = createSignal<EnvVariable[]>([]);
  const [tried, setTried] = createSignal(false);
  const web = () => isWebAddress(address());
  const nameProblem = () =>
    nameError(name()) ?? (props.api.isTaken(name()) ? 'Another server has this name.' : undefined);
  return (
    <div class="ura-set-gallery ura-set-sections-single ura-set-form">
      <PropertyGroup label="Add a server">
        <FieldRow
          label="Name"
          description="Agents see it too."
          settingId="mcp.new.name"
          glyph={Pencil}
          value=""
          placeholder="Team notes"
          error={tried() ? nameProblem() : undefined}
          onSave={() => {}}
          onDraft={setName}
        />
        <FieldRow
          label="Command or address"
          description={
            address() === ''
              ? 'What its docs tell you to run, or a link that starts with https.'
              : web()
                ? 'Connects over the web.'
                : 'Runs on this computer.'
          }
          settingId="mcp.new.address"
          glyph={web() ? Globe : SquareTerminal}
          monospace
          value=""
          placeholder="npx some-mcp-server"
          error={tried() ? addressProblem(address()) : undefined}
          onSave={() => {}}
          onDraft={setAddress}
        />
        <Show when={!web()}>
          <RunsInRow value={runsIn()} onChange={setRunsIn} />
        </Show>
        <SecretRows web={web()} variables={variables()} onChange={setVariables} />
      </PropertyGroup>
      <footer class="ura-set-kb-footer">
        <p class="ura-set-kb-footer-status">
          {web()
            ? 'It sees whatever agents send it.'
            : 'It runs with your permissions, so only add servers you trust.'}
        </p>
        <Button
          variant="primary"
          onClick={() => {
            setTried(true);
            if (nameProblem() || addressProblem(address())) return;
            props.onOpen(
              props.api.add({
                name: name(),
                address: address(),
                runsIn: runsIn(),
                variables: variables().map(({ name, value }) => ({ name, value })),
              }),
            );
          }}
        >
          Add server
        </Button>
      </footer>
    </div>
  );
}

function ImportPage(props: { readonly api: McpMockApi; readonly onDone: () => void }) {
  const [pasted, setPasted] = createSignal('');
  const [ticks, setTicks] = createSignal<Readonly<Record<string, boolean>>>({});
  const fromPaste = createMemo(() => parseConfig(pasted()));
  const groups = createMemo(() => [
    ...(fromPaste().length > 0 ? [{ from: 'Pasted', servers: fromPaste() }] : []),
    ...FOUND,
  ]);
  const have = (server: FoundServer) =>
    props.api.servers.some((mine) => mine.address === server.address) ||
    props.api.isTaken(server.name);
  const key = (from: string, server: FoundServer) => `${from}/${server.name}`;
  const ticked = (from: string, server: FoundServer) =>
    !have(server) && (ticks()[key(from, server)] ?? true);
  const chosen = createMemo(() => {
    // The same server can be in two configs; the first one wins.
    const seen = new Set<string>();
    return groups()
      .flatMap((group) => group.servers.filter((server) => ticked(group.from, server)))
      .filter((server) => {
        const name = server.name.toLowerCase();
        return !seen.has(name) && seen.add(name);
      });
  });
  return (
    <div class="ura-set-gallery ura-set-sections-single">
      <div class="ura-set-mcp-paste">
        <Textarea
          label="Paste a config"
          mono
          spellcheck={false}
          placeholder={'{ "mcpServers": { "notes": { "command": "npx", "args": ["notes-mcp"] } } }'}
          value={pasted()}
          onInput={setPasted}
        />
        <p class="ura-set-section-note" role="status">
          <Show
            when={pasted().trim() !== '' && fromPaste().length === 0}
            fallback="The JSON a server's docs give you for Claude, Cursor or VS Code."
          >
            <span class="ura-set-error-text">
              No servers found in this. Paste the whole JSON block.
            </span>
          </Show>
        </p>
      </div>
      <For each={groups()} keyed={(group) => group.from}>
        {(group) => (
          <section class="ura-set-section" aria-label={group().from}>
            <h3 class="ura-set-section-title">
              {group().from === 'Pasted' ? 'Pasted' : `From ${group().from}`}
            </h3>
            <PropertyGroup label={group().from}>
              <For each={group().servers} keyed={(server) => server.name}>
                {(server) => (
                  <PropertyRow
                    label={server().name}
                    description={
                      <span class="ura-set-import-notes">
                        <code>{server().address}</code>
                        <Show when={server().variables.length > 0}>
                          <span>
                            {`With ${server()
                              .variables.map((variable) => variable.name)
                              .join(', ')}`}
                          </span>
                        </Show>
                        <Show when={have(server())}>
                          <span>You already have this one.</span>
                        </Show>
                      </span>
                    }
                    leading={rowIcon(isWebAddress(server().address) ? Globe : SquareTerminal)}
                  >
                    <Checkbox
                      ariaLabel={`Import ${server().name}`}
                      checked={ticked(group().from, server())}
                      disabled={have(server())}
                      onChange={(on) =>
                        setTicks((before) => ({ ...before, [key(group().from, server())]: on }))
                      }
                    />
                  </PropertyRow>
                )}
              </For>
            </PropertyGroup>
          </section>
        )}
      </For>
      <footer class="ura-set-kb-footer">
        <Button
          variant="primary"
          disabled={chosen().length === 0}
          onClick={() => {
            for (const server of chosen()) {
              const known = CATALOGUE.find((entry) => entry.address === server.address);
              props.api.add({
                ...server,
                name: known?.name ?? server.name,
              });
            }
            props.onDone();
          }}
        >
          {chosen().length === 0 ? 'Import' : `Import ${chosen().length}`}
        </Button>
      </footer>
    </div>
  );
}
