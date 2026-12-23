/**
 * Project redesign mock: settings for one chosen project. Overridable rows show the app's value until they are changed
 * here; a changed row names the app's value and offers the way back to it. App values are read live from the other mock
 * pages, so changing one there moves every project that has not overridden it. AGENTS.md, environment variables and
 * checks have no app-wide counterpart. Which providers and harnesses exist is up to the profile, not the project.
 * Mock state only. Seeds: `&project=<id>`, `&projects=none`.
 */
import type { JSX } from '@solidjs/web';
import {
  type AutoVerifyConfig,
  browserSettingsSchema,
  DEFAULT_AUTO_VERIFY_CONFIG,
  type PermissionLevel,
  SUBAGENT_MAX_SWARM_CONCURRENCY,
  SUBAGENT_MIN_SWARM_CONCURRENCY,
} from '@usagii/shared';
import { createMemo, createSignal, createStore, For, Show } from 'solid-js';
import { IconPillMenu } from '../../components/chat/composer/IconPillMenu';
import { Input, SegmentedControl, Select, Switch } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { NumberStepper } from '../../primitives/controls';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import {
  Bell,
  Bot,
  Clock,
  Cpu,
  CursorPointer,
  Layers,
  LayoutGrid,
  ListChecks,
  Lock,
  Monitor,
  Puzzle,
  QueueList,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Terminal,
  Workflow,
} from '../../primitives/icon';
import { AgentMenuField } from './AgentMenuField';
import { AnchorTabs } from './AnchorTabs';
import type { AgentMockApi } from './agent-mock';
import { type BrowserMockApi, HomepageRow, SCREEN_SIZES } from './BrowserPage';
import type { ComputerMockApi } from './ComputerPage';
import {
  type ContextMockApi,
  ContextRows,
  type ContextRowsProps,
  type ContextValues,
  contextValueLabel,
} from './ContextPage';
import { appModel, HarnessModelField, harnessModelLabel } from './HarnessModelField';
import type { HarnessMockApi } from './harness-mock';
import { isWebAddress, type McpMockApi, type MockServer, serverGlyph } from './mcp-mock';
import { MOCK_PARAMS, type MockSettingsApi } from './mock-state';
import type { NotificationMockApi } from './NotificationsPage';
import type { PluginMockApi } from './PluginsPage';
import { type EnvVariable, type RulesFile, RulesRows, VariableRows } from './ProjectRepo';
import type { ProviderMockApi } from './provider-mock';
import { ResetSection } from './ResetSection';
import { RoleTile } from './RoleTile';
import { type RowGlyph, rowIcon } from './row-icon';
import type { SkillMockApi } from './SkillsPage';
import type { Looks, SubagentMockApi } from './subagent-mock';

const MS_PER_MINUTE = 60_000;

const PROJECTS = [
  { id: 'usagii', name: 'usagii', path: 'C:\\Code\\usagii', env: 'Windows' },
  { id: 'shop-web', name: 'shop-web', path: '/home/me/shop-web', env: 'WSL' },
  { id: 'notes-api', name: 'notes-api', path: 'C:\\Code\\notes-api', env: 'Windows' },
] as const;

const PERMISSIONS = [
  { value: 'full', key: 'full', tone: 'amber' },
  { value: 'ask', key: 'ask', tone: 'sky' },
  { value: 'read_only', key: 'readOnly', tone: 'emerald' },
] as const;

const SEND_MODES = [
  { value: 'steer', label: 'Steer' },
  { value: 'queue', label: 'Queue' },
] as const;

/** Everything a project may override. A missing key means "follow the app". */
interface Overridable extends ContextValues {
  /** The agent new sessions start with. */
  agent: string;
  model: string;
  permission: PermissionLevel;
  sendMode: 'steer' | 'queue';
  visualResponses: boolean;
  notifications: boolean;
  homepage: string;
  screenSize: string;
  agentControl: boolean;
  agentPasswords: boolean;
  computerUse: boolean;
  subagents: boolean;
  subagentLimit: number;
}

type MemberKind = 'agents' | 'roles' | 'servers' | 'skills' | 'plugins';

interface ProjectState {
  overrides: Partial<Overridable>;
  /** On/off per agent, subagent role and MCP server; a missing one follows the app. */
  agents: Record<string, boolean>;
  roles: Record<string, boolean>;
  servers: Record<string, boolean>;
  skills: Record<string, boolean>;
  plugins: Record<string, boolean>;
  /** The account used here, per integration with more than one. */
  accounts: Record<string, string>;
  rules: RulesFile;
  variables: EnvVariable[];
  checks: AutoVerifyConfig;
}

const labelOf = (options: readonly { value: string; label: string }[], value: string): string =>
  options.find((option) => option.value === value)?.label ?? value;
const onOff = (on: boolean): string => (on ? 'On' : 'Off');

const SAMPLE_RULES = `# Working in this repo

- Use bun, not npm.
- Run \`bun test\` on the files you touched before you finish.
- Never push to main. Open a pull request against dev.
`;

/** Lives in the mock root, so values survive switching sections. */
export function createProjectMock() {
  const fresh = (
    overrides: Partial<Overridable> = {},
    rules: string | null = null,
    variables: EnvVariable[] = [],
  ): ProjectState => ({
    overrides,
    agents: {},
    roles: {},
    servers: {},
    skills: {},
    plugins: {},
    accounts: {},
    rules: { saved: rules, draft: rules },
    variables,
    checks: { ...DEFAULT_AUTO_VERIFY_CONFIG },
  });
  const [projects, setProjects] = createStore<Record<string, ProjectState>>({
    usagii: fresh({ permission: 'full', homepage: 'http://localhost:3000/' }, SAMPLE_RULES, [
      { id: 'a', name: 'DATABASE_URL', value: 'postgres://localhost:5432/dev' },
      { id: 'b', name: 'LOG_LEVEL', value: 'debug' },
    ]),
    'shop-web': fresh({}, '# Shop\n\n- Prices are stored in cents.\n'),
    'notes-api': fresh(),
  });
  const seed = MOCK_PARAMS.get('project');
  const [projectId, setProjectId] = createSignal<string>(
    PROJECTS.some((project) => project.id === seed) ? (seed as string) : PROJECTS[0].id,
  );
  return {
    projects,
    projectId,
    setProjectId,
    override: <K extends keyof Overridable>(id: string, key: K, value: Overridable[K]) =>
      setProjects((draft) => {
        const project = draft[id];
        if (project) project.overrides[key] = value;
      }),
    follow: (id: string, key: keyof Overridable) =>
      setProjects((draft) => {
        delete draft[id]?.overrides[key];
      }),
    followAll: (id: string) =>
      setProjects((draft) => {
        const project = draft[id];
        if (!project) return;
        project.overrides = {};
        project.agents = {};
        project.roles = {};
        project.servers = {};
        project.skills = {};
        project.plugins = {};
        project.accounts = {};
      }),
    /** `undefined` goes back to following the app. */
    setMember: (id: string, kind: MemberKind, member: string, on: boolean | undefined) =>
      setProjects((draft) => {
        const project = draft[id];
        if (!project) return;
        if (on === undefined) delete project[kind][member];
        else project[kind][member] = on;
      }),
    setAccount: (id: string, server: string, account: string | undefined) =>
      setProjects((draft) => {
        const project = draft[id];
        if (!project) return;
        if (account === undefined) delete project.accounts[server];
        else project.accounts[server] = account;
      }),
    draftRules: (id: string, text: string | null) =>
      setProjects((draft) => {
        const project = draft[id];
        if (project) project.rules.draft = text;
      }),
    saveRules: (id: string) =>
      setProjects((draft) => {
        const project = draft[id];
        if (project) project.rules.saved = project.rules.draft;
      }),
    setVariables: (id: string, variables: EnvVariable[]) =>
      setProjects((draft) => {
        const project = draft[id];
        if (project) project.variables = variables;
      }),
    setChecks: (id: string, patch: Partial<AutoVerifyConfig>) =>
      setProjects((draft) => {
        const project = draft[id];
        if (project) Object.assign(project.checks, patch);
      }),
  };
}

export type ProjectMockApi = ReturnType<typeof createProjectMock>;

/** The user's own skills, plus the ones in the project's repo. */
const skillsFor = (api: SkillMockApi, project: string) =>
  api.skills.filter((skill) => !skill.project || skill.project === project);

interface PageProps {
  readonly api: ProjectMockApi;
  readonly app: MockSettingsApi;
  readonly browser: BrowserMockApi;
  readonly providers: ProviderMockApi;
  readonly harnesses: HarnessMockApi;
  readonly context: ContextMockApi;
  readonly agents: AgentMockApi;
  readonly subagents: SubagentMockApi;
  readonly mcp: McpMockApi;
  readonly notifications: NotificationMockApi;
  readonly computer: ComputerMockApi;
  readonly plugins: PluginMockApi;
  readonly skills: SkillMockApi;
  readonly integrations: McpMockApi;
}

export function ProjectPage(props: PageProps) {
  const hasTools = () =>
    props.integrations.connected().length +
      props.mcp.servers.length +
      props.plugins.plugins.length +
      skillsFor(props.skills, props.api.projectId()).length >
    0;
  const tabs = createMemo(() => TABS.filter((tab) => tab.id !== 'tools' || hasTools()));
  return (
    <Show
      when={MOCK_PARAMS.get('projects') !== 'none'}
      fallback={
        <p class="ura-set-gallery-note">Add a project from the sidebar to give it settings.</p>
      }
    >
      <div class="ura-set-appearance">
        {/* The picker shares the sticky strip, so whose settings these are stays in view. */}
        <AnchorTabs
          ariaLabel="Project sections"
          tabs={tabs()}
          sectionId={sectionId}
          trailing={
            <div class="ura-set-kb-tools ura-set-project-tools">
              <Select
                label="Project"
                hideLabel
                value={props.api.projectId()}
                align="end"
                options={PROJECTS.map((project) => ({
                  value: project.id as string,
                  label: project.name,
                }))}
                onChange={(id) => props.api.setProjectId(id)}
              />
            </div>
          }
        />
        {/* Keyed: half-typed text belongs to the project it was typed for. */}
        <Show when={props.api.projectId()} keyed>
          {(id) => (
            <ProjectSettings
              id={id}
              name={labelOf(
                PROJECTS.map((project) => ({ value: project.id, label: project.name })),
                id,
              )}
              {...props}
            />
          )}
        </Show>
      </div>
    </Show>
  );
}

/** Nine is what fits beside the project picker: Agents includes Subagents, Tools is Integrations and MCP servers. */
const TABS = [
  { id: 'sessions', label: 'New sessions' },
  { id: 'rules', label: 'Instructions' },
  { id: 'env', label: 'Environment' },
  { id: 'chat', label: 'Chat' },
  { id: 'context', label: 'Context' },
  { id: 'agents', label: 'Agents' },
  { id: 'tools', label: 'Tools' },
  { id: 'browser', label: 'Browser' },
  { id: 'checks', label: 'Checks' },
] as const;

const sectionId = (id: string) => `ura-set-project-${id}`;

function ProjectSettings(props: PageProps & { readonly id: string; readonly name: string }) {
  const t = usePrimitiveTranslate();
  const project = () => props.api.projects[props.id] as ProjectState;
  const connected = createMemo(() => props.integrations.connected());
  const overrides = () => project().overrides;
  const skills = createMemo(() => skillsFor(props.skills, props.id));
  /** The first section with something in it is where the Tools tab goes. */
  const toolsAt = () =>
    connected().length > 0
      ? 'integrations'
      : props.mcp.servers.length > 0
        ? 'servers'
        : skills().length > 0
          ? 'skills'
          : 'plugins';
  const toolId = (id: string) => (toolsAt() === id ? 'tools' : id);

  /** The app's current values, which every project follows until it overrides them. */
  const app = createMemo(
    (): Overridable => ({
      agent: props.agents.startsWith(),
      model: appModel(props.harnesses),
      permission: 'ask',
      sendMode: props.app.state.activeTurnSendMode,
      visualResponses: props.app.state.visualResponses,
      notifications: props.notifications.state.when !== 'never',
      homepage: props.browser.settings.homepage(),
      screenSize: props.browser.screenSize(),
      agentControl: props.browser.agentControl(),
      agentPasswords: props.browser.agentPasswords(),
      computerUse: props.computer.state.on,
      subagents: props.subagents.state.on,
      subagentLimit: props.subagents.state.limit,
      ...props.context.values,
    }),
  );
  const value = <K extends keyof Overridable>(key: K): Overridable[K] =>
    (overrides()[key] as Overridable[K] | undefined) ?? app()[key];
  const isOverridden = (key: keyof Overridable) => overrides()[key] !== undefined;
  const set = <K extends keyof Overridable>(key: K, next: Overridable[K]) =>
    props.api.override(props.id, key, next);
  /** The account this project picked; one removed in the app no longer counts. */
  const ownAccount = (server: MockServer) =>
    server.accounts.find((account) => account.id === project().accounts[server.id]);
  const changed = () =>
    Object.values(overrides()).filter((entry) => entry !== undefined).length +
    // An agent, role or server deleted in the app no longer counts.
    props.agents.state.agents.filter((agent) => project().agents[agent.id] !== undefined).length +
    props.subagents.state.roles.filter((role) => project().roles[role.id] !== undefined).length +
    props.skills.skills.filter((skill) => project().skills[skill.id] !== undefined).length +
    props.plugins.plugins.filter((plugin) => project().plugins[plugin.id] !== undefined).length +
    [...props.integrations.servers, ...props.mcp.servers].filter(
      (server) => project().servers[server.id] !== undefined || ownAccount(server) !== undefined,
    ).length;

  /** This project's agent menu. When the app's changes would leave it empty, it is the app's menu. */
  const agentMenu = createMemo(() => {
    const own = props.agents.state.agents.filter((agent) => project().agents[agent.id] ?? agent.on);
    return own.length > 0 ? own : props.agents.active();
  });

  const back = (key: keyof Overridable, label: string, appValue: string) => (
    <Show when={isOverridden(key)}>
      <FollowApp
        label={label}
        appValue={appValue}
        onClick={() => props.api.follow(props.id, key)}
      />
    </Show>
  );

  const toggle = (row: {
    readonly key:
      | 'visualResponses'
      | 'notifications'
      | 'agentControl'
      | 'agentPasswords'
      | 'computerUse'
      | 'subagents';
    readonly label: string;
    readonly description: string;
    readonly glyph: RowGlyph;
    readonly locked?: () => boolean;
  }) => (
    <PropertyRow
      label={row.label}
      description={row.description}
      settingId={`project.${row.key}`}
      leading={rowIcon(row.glyph)}
      disabled={row.locked?.()}
    >
      <Show when={!row.locked?.()}>{back(row.key, row.label, onOff(app()[row.key]))}</Show>
      <Switch
        ariaLabel={row.label}
        checked={value(row.key) && !row.locked?.()}
        disabled={row.locked?.()}
        onChange={(on) => set(row.key, on)}
      />
    </PropertyRow>
  );

  /** One agent, subagent role or MCP server this project can switch on or off for itself. */
  const member = (
    kind: MemberKind,
    entry: () => { readonly id: string; readonly name: string; readonly on: boolean },
    about: () => { readonly description: string; readonly leading: JSX.Element },
    on: () => boolean,
    locked: () => boolean,
    lockedNote?: string,
  ) => (
    <PropertyRow
      label={entry().name}
      description={(locked() && lockedNote) || about().description}
      settingId={`project.${kind}.${entry().id}`}
      leading={about().leading}
      disabled={locked() && !lockedNote}
    >
      <Show when={project()[kind][entry().id] !== undefined}>
        <FollowApp
          label={entry().name}
          appValue={onOff(entry().on)}
          onClick={() => props.api.setMember(props.id, kind, entry().id, undefined)}
        />
      </Show>
      <Switch
        ariaLabel={`Use ${entry().name} in ${props.name}`}
        checked={on()}
        disabled={locked()}
        onChange={(next) => props.api.setMember(props.id, kind, entry().id, next)}
      />
    </PropertyRow>
  );

  const aboutRole = (entry: Looks & { readonly description: string }) => ({
    description: entry.description || 'No description',
    leading: <RoleTile icon={entry.icon} color={entry.color} />,
  });

  const permissions = createMemo(() =>
    PERMISSIONS.map(({ value, key, tone }) => ({
      value,
      tone,
      label: t(`chat.composer.permission.${key}`),
      description: t(`chat.composer.permission.${key}Description`),
    })),
  );

  const checks = () => project().checks;
  const hasCommand = () => checks().command.trim() !== '';
  const checksOff = () => !hasCommand() || !checks().enabled;

  return (
    <div class="ura-set-sections ura-set-sections-single">
      <Section id="sessions" title="New sessions">
        <PropertyRow
          label="Agent"
          description="The agent new sessions in this project start with."
          settingId="project.agent"
          leading={rowIcon(Bot)}
        >
          {back(
            'agent',
            'Agent',
            props.agents.state.agents.find((agent) => agent.id === app().agent)?.name ?? '',
          )}
          <AgentMenuField
            api={props.agents}
            agents={agentMenu()}
            value={props.agents.startsWith(overrides().agent, agentMenu())}
            onChange={(next) => set('agent', next)}
          />
        </PropertyRow>
        <PropertyRow
          label="Model"
          description="The model new sessions in this project start with."
          settingId="project.model"
          leading={rowIcon(Cpu)}
        >
          {back(
            'model',
            'Model',
            harnessModelLabel(props.harnesses, app().model) ?? 'Not available',
          )}
          <HarnessModelField
            harnesses={props.harnesses}
            value={value('model')}
            onChange={(next) => set('model', next)}
          />
        </PropertyRow>
        <PropertyRow
          label="Permissions"
          description="What agents may do before they have to ask you."
          settingId="project.permission"
          leading={rowIcon(ShieldCheck)}
        >
          {back('permission', 'Permissions', labelOf(permissions(), app().permission))}
          <IconPillMenu<PermissionLevel>
            triggerMode="field"
            icon={<ShieldCheck aria-hidden="true" />}
            label={t('chat.composer.permission.label')}
            sectionLabel={t('chat.composer.permission.label')}
            placement="down"
            align="end"
            value={value('permission')}
            options={permissions()}
            onChange={(next) => set('permission', next)}
          />
        </PropertyRow>
      </Section>

      <Section id="rules" title="Instructions">
        <RulesRows
          file={project().rules}
          onDraft={(text) => props.api.draftRules(props.id, text)}
          onSave={() => props.api.saveRules(props.id)}
        />
      </Section>

      <Section id="env" title="Environment">
        <VariableRows
          variables={project().variables}
          onChange={(variables) => props.api.setVariables(props.id, variables)}
        />
      </Section>

      <Section id="chat" title="Chat">
        <PropertyRow
          label="When agent is busy"
          description="Steer sends your message at its next step. Queue holds it until the agent is done."
          settingId="project.sendMode"
          leading={rowIcon(QueueList)}
        >
          {back('sendMode', 'When agent is busy', labelOf(SEND_MODES, app().sendMode))}
          <SegmentedControl
            ariaLabel="When agent is busy"
            value={value('sendMode')}
            options={SEND_MODES}
            onChange={(next) => set('sendMode', next)}
          />
        </PropertyRow>
        {toggle({
          key: 'visualResponses',
          label: 'Visual replies',
          description: 'Prefer interactive blocks (steps, tables, choices) in replies.',
          glyph: LayoutGrid,
        })}
        {toggle({
          key: 'notifications',
          label: 'Notifications',
          description: 'Pop-ups from chats in this project.',
          glyph: Bell,
        })}
      </Section>

      <Section id="context" title="Context">
        <For each={['chats', 'switching', 'output'] as const}>
          {(part) => (
            <ContextRows
              part={part}
              providers={props.providers}
              harnesses={props.harnesses}
              idPrefix="project"
              value={value}
              set={set as ContextRowsProps['set']}
              back={(key, label) =>
                back(key, label, contextValueLabel(key, app()[key], props.harnesses))
              }
            />
          )}
        </For>
      </Section>

      <Section id="agents" title="Agents">
        <For each={props.agents.state.agents} keyed={(agent) => agent.id}>
          {(agent) => {
            const on = () => agentMenu().some((entry) => entry.id === agent().id);
            return member(
              'agents',
              agent,
              () => aboutRole(agent()),
              on,
              () => on() && agentMenu().length === 1,
              'The menu needs at least one agent.',
            );
          }}
        </For>
      </Section>

      <Section id="subagents" title="Subagents">
        {toggle({
          key: 'subagents',
          label: 'Use subagents',
          description: 'Lets the main agent hand smaller tasks to helpers.',
          glyph: Workflow,
        })}
        <PropertyRow
          label="At the same time"
          description="How many may run at once."
          settingId="project.subagentLimit"
          leading={rowIcon(Layers)}
          disabled={!value('subagents')}
        >
          {back('subagentLimit', 'At the same time', String(app().subagentLimit))}
          <NumberStepper
            ariaLabel="At the same time"
            value={value('subagentLimit')}
            min={SUBAGENT_MIN_SWARM_CONCURRENCY}
            max={SUBAGENT_MAX_SWARM_CONCURRENCY}
            disabled={!value('subagents')}
            onChange={(limit) => set('subagentLimit', limit)}
          />
        </PropertyRow>
        <For each={props.subagents.state.roles} keyed={(role) => role.id}>
          {(role) =>
            member(
              'roles',
              role,
              () => aboutRole(role()),
              () => project().roles[role().id] ?? role().on,
              () => !value('subagents'),
            )
          }
        </For>
      </Section>

      <Show when={connected().length > 0}>
        <Section id={toolId('integrations')} title="Integrations">
          <For each={connected()} keyed={(server) => server.id}>
            {(server) => {
              const accounts = () => server().accounts.filter((account) => account.login !== '');
              const account = () => ownAccount(server());
              const switched = () => project().servers[server().id];
              const on = () => switched() ?? server().on;
              return (
                <PropertyRow
                  label={server().name}
                  description={
                    accounts().length > 1
                      ? 'The account chats in this project use.'
                      : (server().account ?? '')
                  }
                  settingId={`project.integrations.${server().vendor}`}
                  leading={rowIcon(serverGlyph(server()))}
                >
                  <Show when={switched() !== undefined || account()}>
                    <FollowApp
                      label={server().name}
                      appValue={[
                        switched() === undefined ? null : onOff(server().on),
                        account() ? server().account : null,
                      ]
                        .filter((part) => part !== null)
                        .join(', ')}
                      onClick={() => {
                        const { id } = server();
                        props.api.setMember(props.id, 'servers', id, undefined);
                        props.api.setAccount(props.id, id, undefined);
                      }}
                    />
                  </Show>
                  <Show when={accounts().length > 1}>
                    <Select
                      label={`${server().name} account`}
                      hideLabel
                      disabled={!on()}
                      value={account()?.id ?? server().mainId ?? ''}
                      options={accounts().map((entry) => ({ value: entry.id, label: entry.login }))}
                      onChange={(id) => props.api.setAccount(props.id, server().id, id)}
                    />
                  </Show>
                  <Switch
                    ariaLabel={`Use ${server().name} in ${props.name}`}
                    checked={on()}
                    onChange={(next) => props.api.setMember(props.id, 'servers', server().id, next)}
                  />
                </PropertyRow>
              );
            }}
          </For>
        </Section>
      </Show>

      <Show when={props.mcp.servers.length > 0}>
        <Section id={toolId('servers')} title="MCP servers">
          <For each={props.mcp.servers} keyed={(server) => server.id}>
            {(server) =>
              member(
                'servers',
                server,
                () => ({
                  description: isWebAddress(server().address)
                    ? new URL(server().address).host
                    : 'Runs on this computer',
                  leading: rowIcon(serverGlyph(server())),
                }),
                () => project().servers[server().id] ?? server().on,
                () => false,
              )
            }
          </For>
        </Section>
      </Show>

      <Show when={skills().length > 0}>
        <Section id={toolId('skills')} title="Skills">
          <For each={skills()} keyed={(skill) => skill.id}>
            {(skill) =>
              member(
                'skills',
                skill,
                () => ({
                  description: `${skill().description}${skill().project ? ' From this repo.' : ''}`,
                  leading: rowIcon(Sparkles),
                }),
                () => project().skills[skill().id] ?? skill().on,
                () => false,
              )
            }
          </For>
        </Section>
      </Show>

      <Show when={props.plugins.plugins.length > 0}>
        <Section id={toolId('plugins')} title="Plugins">
          <For each={props.plugins.plugins} keyed={(plugin) => plugin.id}>
            {(plugin) =>
              member(
                'plugins',
                plugin,
                () => ({ description: plugin().description, leading: rowIcon(Puzzle) }),
                () => project().plugins[plugin().id] ?? plugin().on,
                () => false,
              )
            }
          </For>
        </Section>
      </Show>

      <Section id="browser" title="Browser">
        <HomepageRow
          settingId="project.homepage"
          description="The page new browser tabs open."
          value={value('homepage')}
          resettable={isOverridden('homepage')}
          reset={(revert) => (
            <FollowApp
              label="Homepage"
              appValue={isOverridden('homepage') ? new URL(app().homepage).host : undefined}
              onClick={() => {
                props.api.follow(props.id, 'homepage');
                revert(app().homepage);
              }}
            />
          )}
          onSave={(raw) => {
            if (raw === '') {
              props.api.follow(props.id, 'homepage');
              return { homepage: app().homepage };
            }
            const parsed = browserSettingsSchema.safeParse({ homepage: raw });
            if (!parsed.success) return 'invalid';
            set('homepage', parsed.data.homepage);
            return { homepage: parsed.data.homepage };
          }}
        />
        <PropertyRow
          label="Screen size"
          description="The device size new tabs start with."
          settingId="project.screenSize"
          leading={rowIcon(Monitor)}
        >
          {back('screenSize', 'Screen size', labelOf(SCREEN_SIZES, app().screenSize))}
          <Select
            label="Screen size"
            hideLabel
            value={value('screenSize')}
            options={SCREEN_SIZES}
            menuMinWidth={248}
            onChange={(next) => set('screenSize', next)}
          />
        </PropertyRow>
        {toggle({
          key: 'agentControl',
          label: 'Browser control',
          description: 'Agents can open pages, click and type in your tabs.',
          glyph: CursorPointer,
        })}
        {toggle({
          key: 'agentPasswords',
          label: 'Password requests',
          description: 'Agents can ask for one. Usagii fills it in, and they never see it.',
          glyph: Lock,
          locked: () => !value('agentControl'),
        })}
      </Section>

      <Section id="computer" title="Computer use">
        {toggle({
          key: 'computerUse',
          label: 'Computer use',
          description: 'Lets agents work in other apps on this computer.',
          glyph: CursorPointer,
        })}
      </Section>

      <Section id="checks" title="Checks">
        <PropertyRow
          label="Check command"
          description="Runs in the project folder."
          settingId="project.autoVerify.command"
          leading={rowIcon(Terminal)}
        >
          <CommandField
            value={checks().command}
            onSave={(command) =>
              props.api.setChecks(
                props.id,
                command === '' ? { command, enabled: false } : { command },
              )
            }
          />
        </PropertyRow>
        <PropertyRow
          label="Check after edits"
          description={
            hasCommand()
              ? 'When an agent changes files, run the command and send failures back to it.'
              : 'Add a check command first.'
          }
          settingId="project.autoVerify"
          leading={rowIcon(ListChecks)}
          disabled={!hasCommand()}
        >
          <Switch
            ariaLabel="Check after edits"
            checked={checks().enabled}
            disabled={!hasCommand()}
            onChange={(enabled) => props.api.setChecks(props.id, { enabled })}
          />
        </PropertyRow>
        <PropertyRow
          label="Fix attempts"
          description="How often the agent may try to fix a failing check before it needs you."
          settingId="project.autoVerify.maxRetries"
          leading={rowIcon(RefreshCw)}
          disabled={checksOff()}
        >
          <NumberStepper
            ariaLabel="Fix attempts"
            value={checks().maxRetries}
            min={0}
            max={5}
            defaultValue={DEFAULT_AUTO_VERIFY_CONFIG.maxRetries}
            disabled={checksOff()}
            onChange={(maxRetries) => props.api.setChecks(props.id, { maxRetries })}
          />
        </PropertyRow>
        <PropertyRow
          label="Time limit"
          description="Stop a check that runs longer than this."
          settingId="project.autoVerify.timeout"
          leading={rowIcon(Clock)}
          disabled={checksOff()}
        >
          <NumberStepper
            ariaLabel="Time limit"
            value={Math.round(checks().timeoutMs / MS_PER_MINUTE)}
            min={1}
            max={30}
            defaultValue={DEFAULT_AUTO_VERIFY_CONFIG.timeoutMs / MS_PER_MINUTE}
            unit="min"
            disabled={checksOff()}
            onChange={(minutes) =>
              props.api.setChecks(props.id, { timeoutMs: minutes * MS_PER_MINUTE })
            }
          />
        </PropertyRow>
      </Section>

      <ResetSection
        id="project"
        label="Follow the app again"
        description={
          changed() === 0
            ? `${props.name} follows all your app settings.`
            : `Drops the ${changed()} app ${changed() === 1 ? 'setting' : 'settings'} ${props.name} overrides. Instructions, environment and checks stay.`
        }
        ariaLabel={`Hold to reset ${props.name} to your app settings`}
        disabled={changed() === 0}
        onConfirm={() => props.api.followAll(props.id)}
      />
    </div>
  );
}

function Section(props: {
  readonly id: string;
  readonly title: string;
  readonly children: JSX.Element;
}) {
  const heading = () => `ura-set-h-project-${props.id}`;
  return (
    <section id={sectionId(props.id)} class="ura-set-section" aria-labelledby={heading()}>
      <h3 id={heading()} class="ura-set-section-title">
        {props.title}
      </h3>
      <PropertyGroup label={props.title}>{props.children}</PropertyGroup>
    </section>
  );
}

/** Marks an overridden row: what the app uses, and the way back to it. */
function FollowApp(props: {
  readonly label: string;
  readonly appValue: string | undefined;
  readonly onClick: () => void;
}) {
  return (
    <span class="ura-set-follow-app">
      <Show when={props.appValue}>
        <span class="ura-set-follow-app-value">App: {props.appValue}</span>
      </Show>
      <button
        type="button"
        class="ura-prop-reset-btn"
        aria-label={`Use the app setting for ${props.label}`}
        data-tooltip="Use app setting"
        onClick={() => props.onClick()}
      >
        <RotateCcw class="ura-prop-reset-icon stroke-icon" aria-hidden="true" />
      </button>
    </span>
  );
}

/** Saves on Enter or on leaving the field, like the homepage. */
function CommandField(props: {
  readonly value: string;
  readonly onSave: (command: string) => void;
}) {
  const save = (event: Event) => props.onSave((event.target as HTMLInputElement).value.trim());
  return (
    <div class="ura-set-homepage-field" onFocusOut={save}>
      <Input
        label="Check command"
        hideLabel
        monospace
        spellcheck={false}
        autocomplete="off"
        placeholder="e.g. bun test"
        value={props.value}
        onInput={() => {}}
        onKeyDown={(event) => {
          if (event.key === 'Enter') save(event);
        }}
      />
    </div>
  );
}
