/**
 * Settings → MCP servers: the user's own servers, each opening its own page, added by hand or from another tool's
 * config. Integrations are servers too, but have their own page.
 */
import type { JSX } from '@solidjs/web';
import {
  type AppMethodResult,
  isWebAddress,
  type McpApproval,
  type McpConfigServer,
  type McpServer,
  mcpSlug,
  parseMcpConfig,
} from '@usagii/shared';
import { createMemo, createSignal, For, Match, Show, Switch as Switcher } from 'solid-js';
import { useAppRpc } from '../../lib/app-rpc';
import { DashedAddButton } from '../../primitives/controls';
import { Button } from '../../primitives/controls/Button';
import { Checkbox } from '../../primitives/controls/Checkbox';
import { SegmentedControl } from '../../primitives/controls/SegmentedControl';
import { Select } from '../../primitives/controls/Select';
import { Textarea } from '../../primitives/controls/Textarea';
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
  SquareTerminal,
  Terminal,
  Workflow,
} from '../../primitives/icon';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { SectionTabs } from '../../primitives/tabs';
import {
  CallError,
  callErrorText,
  codeOf,
  FixButton,
  type McpServers,
  OnSwitch,
  Status,
  ToolsSection,
  useMcpServers,
} from './mcp/McpParts';
import { ListHead, useSubpage } from './shared/ItemList';
import { FieldRow, isName, ResetSection, rowIcon } from './shared/SettingsRows';
import { ListSkeleton } from './shared/Skeletons';
import { VariableList } from './shared/VariableList';

type View = 'list' | 'add' | 'import' | { readonly server: string };
type Translate = ReturnType<typeof usePrimitiveTranslate>;
type RunsIn = McpServer['runsIn'];

const glyphOf = (address: string) => (isWebAddress(address) ? Workflow : SquareTerminal);

export function McpPage(props: { readonly openLink: (url: string) => void }): JSX.Element {
  const t = usePrimitiveTranslate();
  const api = useMcpServers((url) => props.openLink(url));
  const [view, setView] = createSignal<View>('list');
  const own = createMemo(() => api.servers().filter((server) => server.vendor === null));
  const open = createMemo(() => {
    const current = view();
    return typeof current === 'object'
      ? own().find((server) => server.id === current.server)
      : undefined;
  });
  const back = () => setView('list');
  useSubpage(() => {
    const current = view();
    if (current === 'add' || current === 'import') {
      return { title: t(`mcp.${current}.title`), description: t(`mcp.${current}.description`) };
    }
    const server = open();
    return server ? { title: server.name, description: server.address } : null;
  }, back);
  return (
    <Switcher
      fallback={
        <div class="ura-set-sections ura-set-sections-single">
          <section class="ura-set-section" aria-labelledby="ura-set-h-mcp">
            <ListHead
              first
              id="ura-set-h-mcp"
              title={t('mcp.list.title')}
              note={t('mcp.list.note')}
            >
              <Button
                variant="ghost"
                leadingIcon={<Download class="stroke-icon w-4 h-4" aria-hidden="true" />}
                onClick={() => setView('import')}
              >
                {t('mcp.import.label')}
              </Button>
            </ListHead>
            <CallError api={api} />
            <Show when={!api.ready() && !api.loadFailed()}>
              <ListSkeleton />
            </Show>
            <Show when={own().length > 0}>
              <ServerCards api={api} servers={own()} onOpen={(server) => setView({ server })} />
            </Show>
            <DashedAddButton
              bare
              label={t('mcp.add.label')}
              empty={api.ready() && own().length === 0}
              emptyTitle={t('mcp.empty.title')}
              emptyDescription={t('mcp.empty.description')}
              onClick={() => setView('add')}
            />
          </section>
        </div>
      }
    >
      <Match when={open()}>
        {(server) => <ServerPage api={api} server={server()} onRemoved={back} />}
      </Match>
      <Match when={view() === 'add'}>
        <AddPage api={api} onAdded={(server) => setView({ server })} />
      </Match>
      <Match when={view() === 'import'}>
        <ImportPage api={api} servers={own()} onDone={back} />
      </Match>
    </Switcher>
  );
}

function ServerCards(props: {
  readonly api: McpServers;
  readonly servers: readonly McpServer[];
  readonly onOpen: (id: string) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <ul class="ura-harness-list ura-set-harness-list" aria-label={t('mcp.list.title')}>
      <For each={props.servers} keyed={(server) => server.id}>
        {(server) => (
          <li class="ura-harness-item">
            <div class="ura-harness-card">
              <div class="ura-harness-row-head">
                {rowIcon(glyphOf(server().address))}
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
                    <Status api={props.api} server={server()} />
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

/** What is wrong with a name, or `undefined`. Agents tell servers apart by a short form without spaces. */
function nameProblem(
  t: Translate,
  servers: readonly McpServer[],
  name: string,
  exceptId?: string,
): string | undefined {
  if (!isName(name)) return t('settingsShared.nameError');
  const slug = mcpSlug(name);
  return servers.some((server) => server.id !== exceptId && mcpSlug(server.name) === slug)
    ? t('mcp.error.name_taken')
    : undefined;
}

function isValidUrl(address: string): boolean {
  try {
    new URL(address);
    return true;
  } catch {
    return false;
  }
}

function addressProblem(t: Translate, address: string): string | undefined {
  if (address === '') return t('mcp.error.no_address');
  return isWebAddress(address) && !isValidUrl(address) ? t('mcp.error.invalid_address') : undefined;
}

function RunsInRow(props: {
  readonly value: RunsIn;
  readonly onChange: (value: RunsIn) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <PropertyRow
      label={t('mcp.runsIn.label')}
      description={t('mcp.runsIn.info')}
      settingId="mcp.runsIn"
      leading={rowIcon(Terminal)}
    >
      <SegmentedControl
        ariaLabel={t('mcp.runsIn.label')}
        value={props.value}
        options={[
          { value: 'windows', label: 'Windows' },
          { value: 'wsl', label: 'WSL' },
        ]}
        onChange={(value) => props.onChange(value)}
      />
    </PropertyRow>
  );
}

const headerCheck = (name: string): string | null =>
  /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$/.test(name) ? null : 'header';
const variableCheck = (name: string): string | null =>
  /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name) ? null : 'name';

/** Headers for a web address, environment variables for a command. */
function SecretRows(props: {
  readonly web: boolean;
  readonly names: readonly string[];
  readonly onSave: (change: {
    from?: string;
    name: string;
    value?: string;
  }) => Promise<string | null>;
  readonly onRemove: (name: string) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <VariableList
      label={t(props.web ? 'mcp.variables.headers' : 'projectPage.env.label')}
      description={t(props.web ? 'mcp.variables.headersInfo' : 'mcp.variables.info')}
      settingId="mcp.variables"
      namePlaceholder={props.web ? 'Authorization' : undefined}
      names={props.names}
      check={(name) => (props.web ? headerCheck : variableCheck)(name)}
      onSave={props.onSave}
      onRemove={props.onRemove}
    />
  );
}

const TABS = ['connection', 'tools'] as const;
const sectionId = (id: string) => `ura-set-mcp-${id}`;
const APPROVALS = ['inherit', 'allow', 'ask'] as const satisfies readonly McpApproval[];

function ServerPage(props: {
  readonly api: McpServers;
  readonly server: McpServer;
  readonly onRemoved: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const rpc = useAppRpc();
  const server = () => props.server;
  const web = () => isWebAddress(server().address);
  const on = () => props.api.isOn(server().id);
  const working = () => server().state === 'connecting' || server().state === 'unknown';
  const setVariable = async (change: { from?: string; name: string; value?: string }) => {
    try {
      await rpc.call('mcp.setVariable', { id: server().id, ...change });
      return null;
    } catch (cause) {
      return codeOf(cause);
    }
  };
  return (
    <div class="ura-set-appearance">
      <SectionTabs
        ariaLabel={t('mcp.server.sections')}
        tabs={TABS.map((id) => ({ id, label: t(`mcp.${id}.title`) }))}
        sectionId={sectionId}
      />
      <div class="ura-set-sections ura-set-sections-single">
        <CallError api={props.api} />
        <section
          id={sectionId('connection')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-mcp-connection"
        >
          <h3 id="ura-set-h-mcp-connection" class="ura-set-section-title">
            {t('mcp.connection.title')}
          </h3>
          <PropertyGroup label={t('mcp.connection.title')}>
            <PropertyRow
              label={t('mcp.enabled.label')}
              description={t('mcp.enabled.info')}
              settingId="mcp.server.enabled"
              leading={rowIcon(Power)}
            >
              <OnSwitch api={props.api} server={server()} />
            </PropertyRow>
            <PropertyRow
              label={t('mcp.status.label')}
              description={
                <>
                  <Status api={props.api} server={server()} />
                  <Show
                    when={on() && server().error?.code !== 'not_found' && server().error?.detail}
                  >
                    {(detail) => <code class="ura-set-mcp-detail">{detail()}</code>}
                  </Show>
                </>
              }
              settingId="mcp.server.status"
              leading={rowIcon(Pulse)}
              disabled={!on()}
            >
              <Show when={server().signIn && server().state === 'ready'}>
                <Button
                  variant="ghost"
                  disabled={!on()}
                  onClick={() => void props.api.run('mcp.signOut', { id: server().id })}
                >
                  {t('mcp.signIn.out')}
                </Button>
              </Show>
              <Show
                when={server().state === 'ready' || working()}
                fallback={<FixButton api={props.api} server={server()} />}
              >
                <Button
                  variant="secondary"
                  disabled={!on()}
                  loading={on() && working()}
                  loadingLabel={t('mcp.state.connecting')}
                  onClick={() => void props.api.run('mcp.connect', { id: server().id })}
                >
                  {t('mcp.status.reconnect')}
                </Button>
              </Show>
            </PropertyRow>
            <FieldRow
              label={t('mcp.name.label')}
              description={t('mcp.name.info')}
              settingId="mcp.server.name"
              glyph={Pencil}
              value={server().name}
              validate={(name) => nameProblem(t, props.api.servers(), name, server().id)}
              onSave={(name) => props.api.edit(server().id, { name })}
            />
            <FieldRow
              label={t(web() ? 'mcp.address.label' : 'mcp.command.label')}
              description={t(web() ? 'mcp.address.info' : 'mcp.command.info')}
              settingId="mcp.server.address"
              glyph={web() ? Globe : SquareTerminal}
              monospace={!web()}
              value={server().address}
              validate={(address) => addressProblem(t, address)}
              onSave={(address) => props.api.edit(server().id, { address })}
            />
            <Show
              when={web()}
              fallback={
                <>
                  <RunsInRow
                    value={server().runsIn}
                    onChange={(runsIn) => props.api.edit(server().id, { runsIn })}
                  />
                  <FieldRow
                    label={t('mcp.folder.label')}
                    description={t('mcp.folder.info')}
                    settingId="mcp.server.folder"
                    glyph={Folder}
                    monospace
                    value={server().folder}
                    placeholder={t('mcp.folder.placeholder')}
                    onSave={(folder) => props.api.edit(server().id, { folder })}
                  />
                </>
              }
            >
              <PropertyRow
                label={t('mcp.transport.label')}
                description={t('mcp.transport.info')}
                settingId="mcp.server.transport"
                leading={rowIcon(Plug)}
              >
                <Select
                  label={t('mcp.transport.label')}
                  hideLabel
                  value={server().transport}
                  options={[
                    { value: 'auto', label: t('mcp.transport.auto') },
                    { value: 'http', label: 'Streamable HTTP' },
                    { value: 'sse', label: t('mcp.transport.sse') },
                  ]}
                  onChange={(transport) =>
                    props.api.edit(server().id, { transport: transport as McpServer['transport'] })
                  }
                />
              </PropertyRow>
            </Show>
            <SecretRows
              web={web()}
              names={server().variables}
              onSave={setVariable}
              onRemove={(name) =>
                void props.api.run('mcp.removeVariable', { id: server().id, name })
              }
            />
          </PropertyGroup>
        </section>

        <ToolsSection
          id={sectionId('tools')}
          api={props.api}
          server={server()}
          label={t('mcp.approval.label')}
          options={APPROVALS.map((value) => ({ value, label: t(`mcp.approval.${value}`) }))}
          copy={(approval) => t(`mcp.approval.${approval === 'read' ? 'ask' : approval}Info`)}
          empty={t('mcp.tools.empty')}
        />

        <ResetSection
          id="mcp-server"
          action="remove"
          label={t('mcp.remove.label')}
          description={t(
            server().signIn
              ? 'mcp.remove.signIn'
              : web()
                ? 'mcp.remove.headers'
                : 'mcp.remove.variables',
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

function AddPage(props: {
  readonly api: McpServers;
  readonly onAdded: (id: string) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [name, setName] = createSignal('');
  const [address, setAddress] = createSignal('');
  const [runsIn, setRunsIn] = createSignal<RunsIn>('windows');
  const [variables, setVariables] = createSignal<Readonly<Record<string, string>>>({});
  const [tried, setTried] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const web = () => isWebAddress(address());
  const nameError = () => nameProblem(t, props.api.servers(), name());
  const add = async () => {
    setTried(true);
    if (nameError() || addressProblem(t, address()) || busy()) return;
    setBusy(true);
    const added = await props.api.run('mcp.add', {
      name: name(),
      address: address(),
      runsIn: runsIn(),
      variables: Object.entries(variables()).map(([key, value]) => ({ name: key, value })),
    });
    setBusy(false);
    if (added) props.onAdded(added.id);
  };
  return (
    <div class="ura-set-gallery ura-set-sections-single ura-set-form">
      <PropertyGroup label={t('mcp.add.title')}>
        <FieldRow
          label={t('mcp.name.label')}
          description={t('mcp.name.info')}
          settingId="mcp.new.name"
          glyph={Pencil}
          value=""
          placeholder={t('mcp.name.placeholder')}
          error={tried() ? nameError() : undefined}
          onSave={() => undefined}
          onDraft={setName}
        />
        <FieldRow
          label={t('mcp.new.label')}
          description={t(
            address() === '' ? 'mcp.new.info' : web() ? 'mcp.new.web' : 'mcp.new.command',
          )}
          settingId="mcp.new.address"
          glyph={web() ? Globe : SquareTerminal}
          monospace
          value=""
          placeholder="npx some-mcp-server"
          error={tried() ? addressProblem(t, address()) : undefined}
          onSave={() => undefined}
          onDraft={setAddress}
        />
        <Show when={!web()}>
          <RunsInRow value={runsIn()} onChange={setRunsIn} />
        </Show>
        <SecretRows
          web={web()}
          names={Object.keys(variables())}
          onSave={async ({ from, name: key, value }) => {
            setVariables((now) => {
              const kept = value ?? (from === undefined ? '' : (now[from] ?? ''));
              const { [from ?? key]: _old, ...rest } = now;
              return { ...rest, [key]: kept };
            });
            return null;
          }}
          onRemove={(key) => setVariables(({ [key]: _gone, ...rest }) => rest)}
        />
      </PropertyGroup>
      <footer class="ura-set-kb-footer">
        <p class="ura-set-kb-footer-status" role="status">
          <Show
            when={props.api.error()}
            fallback={t(web() ? 'mcp.add.webNote' : 'mcp.add.commandNote')}
          >
            {(message) => <span class="ura-set-error-text">{message()}</span>}
          </Show>
        </p>
        <Button variant="primary" loading={busy()} onClick={() => void add()}>
          {t('mcp.add.label')}
        </Button>
      </footer>
    </div>
  );
}

type FoundGroup = AppMethodResult<'mcp.found'>['groups'][number];
const PASTED = 'pasted';

function ImportPage(props: {
  readonly api: McpServers;
  readonly servers: readonly McpServer[];
  readonly onDone: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const rpc = useAppRpc();
  const [pasted, setPasted] = createSignal('');
  const [found, setFound] = createSignal<readonly FoundGroup[] | null>(null);
  const [ticks, setTicks] = createSignal<Readonly<Record<string, boolean>>>({});
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string>();
  void rpc.call('mcp.found', {}).then(
    ({ groups }) => setFound(groups),
    () => setFound([]),
  );
  const fromPaste = createMemo((): readonly McpConfigServer[] => parseMcpConfig(pasted()));
  const groups = createMemo((): readonly FoundGroup[] => [
    ...(fromPaste().length > 0
      ? [
          {
            from: PASTED,
            servers: fromPaste().map((server) => ({
              name: server.name,
              address: server.address,
              variables: server.variables.map((variable) => variable.name),
            })),
          },
        ]
      : []),
    ...(found() ?? []),
  ]);
  const have = (server: FoundGroup['servers'][number]) =>
    props.api
      .servers()
      .some(
        (mine) => mine.address === server.address || mcpSlug(mine.name) === mcpSlug(server.name),
      );
  const key = (from: string, name: string) => `${from}/${name}`;
  const ticked = (from: string, server: FoundGroup['servers'][number]) =>
    !have(server) && (ticks()[key(from, server.name)] ?? from === PASTED);
  const chosen = createMemo(() => {
    // The same server can be in two configs; the first one wins.
    const seen = new Set<string>();
    return groups().flatMap(({ from, servers }) =>
      servers
        .filter((server) => ticked(from, server))
        .filter(({ name }) => !seen.has(mcpSlug(name)) && seen.add(mcpSlug(name)))
        .map(({ name }) => ({ from, name })),
    );
  });
  const run = async () => {
    setBusy(true);
    setError(undefined);
    try {
      for (const { from, name } of chosen()) {
        const server = from === PASTED && fromPaste().find((entry) => entry.name === name);
        if (!server) continue;
        await rpc.call('mcp.add', {
          name: server.name,
          address: server.address,
          runsIn: 'windows',
          variables: server.variables.filter((variable) => variable.value !== ''),
        });
      }
      const others = chosen().filter(({ from }) => from !== PASTED);
      if (others.length > 0) await rpc.call('mcp.import', { servers: others });
      props.onDone();
    } catch (cause) {
      setError(callErrorText(t, codeOf(cause)));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="ura-set-gallery ura-set-sections-single">
      <div class="ura-set-mcp-paste">
        <Textarea
          label={t('mcp.paste.label')}
          mono
          spellcheck={false}
          placeholder={'{ "mcpServers": { "notes": { "command": "npx", "args": ["notes-mcp"] } } }'}
          value={pasted()}
          onInput={(text) => setPasted(text)}
        />
        <p class="ura-set-section-note" role="status">
          <Show
            when={pasted().trim() !== '' && fromPaste().length === 0}
            fallback={t('mcp.paste.info')}
          >
            <span class="ura-set-error-text">{t('mcp.paste.none')}</span>
          </Show>
        </p>
      </div>
      <For each={groups()} keyed={(group) => group.from}>
        {(group) => {
          const title = () =>
            group().from === PASTED
              ? t('mcp.paste.group')
              : t('mcp.found.from', { name: group().from });
          return (
            <section class="ura-set-section" aria-label={title()}>
              <h3 class="ura-set-section-title">{title()}</h3>
              <PropertyGroup label={title()}>
                <For each={group().servers} keyed={(server) => server.name}>
                  {(server) => (
                    <PropertyRow
                      label={server().name}
                      description={
                        <span class="ura-set-import-notes">
                          <code>{server().address}</code>
                          <Show when={server().variables.length > 0}>
                            <span>
                              {t('mcp.found.with', { names: server().variables.join(', ') })}
                            </span>
                          </Show>
                          <Show when={have(server())}>
                            <span>{t('mcp.found.have')}</span>
                          </Show>
                        </span>
                      }
                      leading={rowIcon(isWebAddress(server().address) ? Globe : SquareTerminal)}
                    >
                      <Checkbox
                        ariaLabel={t('mcp.import.aria', { name: server().name })}
                        checked={ticked(group().from, server())}
                        disabled={have(server())}
                        onChange={(on) =>
                          setTicks((before) => ({
                            ...before,
                            [key(group().from, server().name)]: on,
                          }))
                        }
                      />
                    </PropertyRow>
                  )}
                </For>
              </PropertyGroup>
            </section>
          );
        }}
      </For>
      <Show when={found()?.length === 0}>
        <p class="ura-set-section-note">{t('mcp.found.none')}</p>
      </Show>
      <footer class="ura-set-kb-footer">
        <p class="ura-set-kb-footer-status" role="status">
          <Show when={error()} fallback={t('mcp.import.note')}>
            {(message) => <span class="ura-set-error-text">{message()}</span>}
          </Show>
        </p>
        <Button
          variant="primary"
          disabled={chosen().length === 0}
          loading={busy()}
          onClick={() => void run()}
        >
          {chosen().length === 0
            ? t('mcp.import.label')
            : t('mcp.import.count', { count: String(chosen().length) })}
        </Button>
      </footer>
    </div>
  );
}
