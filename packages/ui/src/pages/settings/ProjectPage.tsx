/**
 * Settings › Project: what one project does differently. A row shows the app's value until it is changed here; a
 * changed row names the app's value and offers the way back to it. AGENTS.md, environment variables and checks belong
 * to the project alone. Which providers and harnesses exist is up to the profile, not the project.
 */
import type { JSX } from '@solidjs/web';
import {
  type AppearanceSettings,
  type AutoVerifyConfig,
  agentMenu,
  type ChatPermission,
  chatPermission,
  DEFAULT_AUTO_VERIFY_CONFIG,
  type HarnessModelChoice,
  isSubagentProfileEnabled,
  isSwitchedOn,
  type McpServer,
  type PermissionLevel,
  type PluginItem,
  type ProjectOverrides,
  type ProviderRecord,
  projectContextSettings,
  type SkillItem,
  SUBAGENT_MAX_SWARM_CONCURRENCY,
  SUBAGENT_MIN_SWARM_CONCURRENCY,
  startAgent,
} from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from 'solid-js';
import { IconPillMenu } from '../../components/chat/composer/IconPillMenu';
import {
  permissionIcon,
  permissionOptions,
} from '../../components/chat/composer/permission-options';
import { AddProjectPopover } from '../../components/chat/sidebar/AddProjectPopover';
import type { CatalogKey } from '../../i18n/types';
import { useAppRpc } from '../../lib/app-rpc';
import { useAppSetting } from '../../lib/app-settings';
import type { ContextSession } from '../../lib/context-session';
import type { DirectoryPickerFn } from '../../lib/file-picker';
import type { ProjectSettingsStore } from '../../lib/project-settings';
import type { SubagentSettingsStore } from '../../lib/subagent-settings';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { DashedAddButton, NumberStepper } from '../../primitives/controls';
import { Button } from '../../primitives/controls/Button';
import { SegmentedControl } from '../../primitives/controls/SegmentedControl';
import { Select } from '../../primitives/controls/Select';
import { Switch } from '../../primitives/controls/Switch';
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
  Plug,
  ProjectFolder,
  Puzzle,
  QueueList,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Terminal,
  Workflow,
} from '../../primitives/icon';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { SectionTabs } from '../../primitives/tabs';
import { agentAbout } from './AgentsPage';
import { INTEGRATION_MARKS } from './mcp/brand-marks';
import { RulesSection, VariableRows } from './project/ProjectRepo';
import { AgentMenuField } from './shared/AgentMenuField';
import { HomepageRow, screenSizeOptions } from './shared/BrowserRows';
import { type ContextField, ContextRows, contextValueLabel } from './shared/ContextRows';
import { HarnessModelField, harnessModelLabel, useHarnessModels } from './shared/HarnessModelField';
import { RoleTile, roleColor, roleIcon } from './shared/RoleTile';
import { FieldRow, ResetSection, type RowGlyph, rowIcon } from './shared/SettingsRows';

const MS_PER_MINUTE = 60_000;
/** Longer lists show this many until asked for the rest. */
const SHORT_LIST = 6;

const TABS = [
  'sessions',
  'rules',
  'env',
  'chat',
  'context',
  'agents',
  'tools',
  'browser',
  'checks',
];
const sectionId = (id: string): string => `ura-set-project-${id}`;

export interface ProjectPageProps {
  readonly projects: () => readonly {
    readonly projectId: string;
    readonly name: string;
    readonly rootPath: string;
  }[];
  /** Adds the first project from here. */
  readonly workspace: WorkspaceSession;
  readonly pickDirectory?: DirectoryPickerFn;
  /** The project open in the app; the page starts on it. */
  readonly activeProjectId: () => string | null;
  readonly appearance: () => Pick<AppearanceSettings, 'activeTurnSendMode' | 'visualResponses'>;
  /** What new sessions start with when a project does not say. */
  readonly newSession: () => {
    readonly model: HarnessModelChoice | null;
    readonly permission: PermissionLevel;
  };
  readonly homepage: () => string;
  readonly context: ContextSession;
  readonly providers?: () => readonly ProviderRecord[];
  readonly subagents: Pick<SubagentSettingsStore, 'settings'>;
  /** The checks of one project. Called in a component body. */
  readonly checks: (root: () => string | null) => ProjectSettingsStore;
}

/** No project yet: says what the page is for and opens the sidebar's "Add project" menu. */
function NoProject(props: Pick<ProjectPageProps, 'workspace' | 'pickDirectory'>): JSX.Element {
  const t = usePrimitiveTranslate();
  const [open, setOpen] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  let anchor: HTMLButtonElement | undefined;
  return (
    <div class="ura-set-sections ura-set-sections-single">
      <DashedAddButton
        bare
        empty
        ref={(el) => {
          anchor = el;
        }}
        label={t('chat.threads.addProject')}
        emptyDescription={t('projectPage.none')}
        emptyIcon={<ProjectFolder class="stroke-icon w-4 h-4" aria-hidden="true" />}
        disabled={busy()}
        onClick={() => setOpen(true)}
      />
      <AddProjectPopover
        open={open()}
        anchorEl={() => anchor}
        workspaceSession={props.workspace}
        pickDirectory={props.pickDirectory}
        activeProjectId={null}
        hasCreateProjectThread={false}
        onCreateWorktree={() => undefined}
        onBusyChange={setBusy}
        onClose={() => setOpen(false)}
      />
    </div>
  );
}

/** Settings › Project. */
export function ProjectPage(props: ProjectPageProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [picked, setPicked] = createSignal<string | null>(null);
  const project = createMemo(() => {
    const all = props.projects();
    return (
      all.find((item) => item.projectId === picked()) ??
      all.find((item) => item.projectId === props.activeProjectId()) ??
      all[0]
    );
  });
  const rootPath = createMemo(() => project()?.rootPath);
  return (
    <Show
      when={project()}
      fallback={<NoProject workspace={props.workspace} pickDirectory={props.pickDirectory} />}
    >
      <div class="ura-set-appearance">
        {/* The picker shares the sticky strip, so whose settings these are stays in view. */}
        <SectionTabs
          ariaLabel={t('projectPage.sections')}
          tabs={TABS.map((id) => ({ id, label: t(`projectPage.tab.${id}` as CatalogKey) }))}
          sectionId={sectionId}
          trailing={
            <div class="ura-set-kb-tools ura-set-project-tools">
              <Select
                label={t('projectPage.picker')}
                hideLabel
                value={project()?.projectId ?? ''}
                align="end"
                options={props.projects().map((item) => ({
                  value: item.projectId,
                  label: item.name,
                }))}
                onChange={(id) => setPicked(id)}
              />
            </div>
          }
        />
        {/* Keyed: half-typed text belongs to the project it was typed for. */}
        <Show when={rootPath()} keyed>
          {(root) => <ProjectSettings {...props} root={root} name={project()?.name ?? ''} />}
        </Show>
      </div>
    </Show>
  );
}

function ProjectSettings(
  props: ProjectPageProps & { readonly root: string; readonly name: string },
): JSX.Element {
  const t = usePrimitiveTranslate();
  const rpc = useAppRpc();
  const models = useHarnessModels();
  const root = untrack(() => props.root);
  const setting = useAppSetting('project');
  const browser = useAppSetting('browser');
  const computer = useAppSetting('computer');
  const skillSwitches = useAppSetting('skills');
  const pluginSwitches = useAppSetting('plugins');
  const mcpSwitches = useAppSetting('mcp');
  const agentSettings = useAppSetting('agents');
  const checks = untrack(() => props.checks)(() => root);

  const own = createMemo((): ProjectOverrides => setting.value(root));
  const save = (patch: Partial<ProjectOverrides>): void => void setting.save(patch, root);
  const follow = (field: keyof ProjectOverrides): void =>
    void setting.reset({ project: root, fields: [field] });
  const onOff = (on: boolean): string => t(on ? 'settingsShared.on' : 'settingsShared.off');

  createEffect(
    () => undefined,
    () => void untrack(() => props.context).load(),
  );

  const [skills, setSkills] = createSignal<readonly SkillItem[]>([]);
  const [plugins, setPlugins] = createSignal<readonly PluginItem[]>([]);
  const [servers, setServers] = createSignal<readonly McpServer[]>([]);
  let alive = true;
  const loadLists = (): void => {
    void rpc.call('skills.list', { project: root }).then(
      (result) => {
        // Plugin skills follow their plugin.
        if (alive) setSkills(result.skills.filter((skill) => skill.scope !== 'plugin'));
      },
      () => undefined,
    );
    void rpc.call('plugins.list', {}).then(
      (result) => {
        if (alive) setPlugins(result.plugins);
      },
      () => undefined,
    );
  };
  loadLists();
  const loadServers = (): void => {
    void rpc.call('mcp.list', {}).then(
      (result) => {
        // An integration that was never signed in to has nothing to offer yet.
        if (alive) setServers(result.servers.filter((s) => !s.vendor || s.mainId !== null));
      },
      () => undefined,
    );
  };
  loadServers();
  const stops = [
    rpc.on('skills.changed', loadLists),
    rpc.on('plugins.changed', loadLists),
    rpc.on('mcp.changed', loadServers),
  ];
  onCleanup(() => {
    alive = false;
    for (const stop of stops) stop();
  });

  /** Marks a changed row: what the app uses, and the way back to it. */
  const back = (label: string, appValue: string, onClick: () => void): JSX.Element => (
    <span class="ura-set-follow-app">
      <span class="ura-set-follow-app-value">
        {t('settingsShared.followsApp', { value: appValue })}
      </span>
      <button
        type="button"
        class="ura-prop-reset-btn"
        aria-label={`${t('settingsShared.followApp')}: ${label}`}
        data-tooltip={t('settingsShared.followApp')}
        onClick={onClick}
      >
        <RotateCcw class="ura-prop-reset-icon stroke-icon" aria-hidden="true" />
      </button>
    </span>
  );
  const backTo = (field: keyof ProjectOverrides, label: string, appValue: () => string) => (
    <Show when={own()[field] !== null}>{back(label, appValue(), () => follow(field))}</Show>
  );

  const toggle = (row: {
    readonly id: string;
    readonly label: CatalogKey;
    readonly info: CatalogKey;
    readonly glyph: RowGlyph;
    readonly on: () => boolean;
    readonly changed: () => boolean;
    readonly appValue: () => boolean;
    readonly onChange: (on: boolean) => void;
    readonly onFollow: () => void;
    readonly ready?: () => boolean;
    readonly locked?: () => boolean;
  }): JSX.Element => (
    <PropertyRow
      label={t(row.label)}
      description={t(row.info)}
      settingId={`project.${row.id}`}
      leading={rowIcon(row.glyph)}
      disabled={row.locked?.()}
    >
      <Show when={row.changed() && !row.locked?.()}>
        {back(t(row.label), onOff(row.appValue()), row.onFollow)}
      </Show>
      <Switch
        ariaLabel={t(row.label)}
        checked={row.on() && !row.locked?.()}
        disabled={!(row.ready ?? setting.ready)() || row.locked?.()}
        onChange={row.onChange}
      />
    </PropertyRow>
  );
  const ownToggle = (
    field: 'visualResponses' | 'notifications' | 'subagents',
    glyph: RowGlyph,
    appValue: () => boolean,
  ): JSX.Element =>
    toggle({
      id: field,
      label: `projectPage.${field}.label`,
      info: `projectPage.${field}.info`,
      glyph,
      on: () => own()[field] ?? appValue(),
      changed: () => own()[field] !== null,
      appValue,
      onChange: (on) => save({ [field]: on }),
      onFollow: () => follow(field),
    });
  const browserToggle = (
    field: 'agentControl' | 'agentPasswords' | 'agentResize',
    glyph: RowGlyph,
  ): JSX.Element =>
    toggle({
      id: field,
      label: `browserPage.${field}.label`,
      info: `browserPage.${field}.info`,
      glyph,
      ready: browser.ready,
      on: () => browser.value(root)[field],
      changed: () => browser.own(root)[field] !== undefined,
      appValue: () => browser.value()[field],
      onChange: (on) => void browser.save({ [field]: on }, root),
      onFollow: () => void browser.reset({ project: root, fields: [field] }),
      ...(field === 'agentControl' ? {} : { locked: () => !browser.value(root).agentControl }),
    });

  /** One role, skill or plugin this project can switch on or off for itself. */
  const member = (row: {
    readonly id: string;
    readonly name: string;
    readonly description: string;
    readonly leading: JSX.Element;
    readonly ready?: () => boolean;
    readonly on: () => boolean;
    readonly appOn: () => boolean;
    readonly changed: () => boolean;
    readonly locked?: () => boolean;
    /** On, and it can't be switched off here. */
    readonly fixed?: () => boolean;
    readonly onChange: (on: boolean) => void;
    readonly onFollow: () => void;
  }): JSX.Element => (
    <PropertyRow
      label={row.name}
      description={row.description || t('projectPage.member.noDescription')}
      settingId={`project.${row.id}`}
      leading={row.leading}
      disabled={row.locked?.()}
    >
      <Show when={row.changed() && !row.locked?.()}>
        {back(row.name, onOff(row.appOn()), row.onFollow)}
      </Show>
      <Switch
        ariaLabel={t('projectPage.member.use', { name: row.name, project: props.name })}
        checked={row.on() && !row.locked?.()}
        disabled={!(row.ready ?? setting.ready)() || row.locked?.() || row.fixed?.()}
        onChange={row.onChange}
      />
    </PropertyRow>
  );
  const listSwitch = (list: typeof skillSwitches | typeof pluginSwitches | typeof mcpSwitches) => {
    const mine = () => list.own(root).projectEnabled ?? {};
    return {
      ready: list.ready,
      on: (key: string) => isSwitchedOn(list.value(root), key),
      appOn: (key: string) => list.value().enabled[key] ?? true,
      changed: (key: string) => mine()[key] !== undefined,
      count: (keys: readonly string[]) => keys.filter((key) => mine()[key] !== undefined).length,
      set: (key: string, on: boolean) => {
        if (!list.ready()) return;
        void list.save({ projectEnabled: { ...mine(), [key]: on } }, root);
      },
      follow: (key: string) => {
        if (!list.ready()) return;
        const { [key]: _dropped, ...rest } = mine();
        void (Object.keys(rest).length === 0
          ? list.reset({ project: root, fields: ['projectEnabled'] })
          : list.save({ projectEnabled: rest }, root));
      },
    };
  };
  const skillList = listSwitch(skillSwitches);
  const pluginList = listSwitch(pluginSwitches);
  const serverList = listSwitch(mcpSwitches);

  const roles = createMemo(() => props.subagents.settings().profiles);
  const subagentsOn = () => own().subagents ?? props.subagents.settings().enableSubagents;
  const setMember = (field: 'agents' | 'roles', id: string, on: boolean | undefined): void => {
    const { [id]: _dropped, ...rest } = own()[field];
    const next = on === undefined ? rest : { ...rest, [id]: on };
    if (Object.keys(next).length === 0) follow(field);
    else save({ [field]: next });
  };
  /** This project's agent menu; the app's, when hiding agents would leave it empty. */
  const menu = createMemo(() => agentMenu(agentSettings.value(), own()));

  /** Everything here that differs from the app. A role, skill or plugin deleted in the app no longer counts. */
  const changed = createMemo(() => {
    const { roles: ownRoles, agents: ownAgents, ...fields } = own();
    return (
      Object.values(fields).filter((value) => value !== null).length +
      roles().filter((role) => ownRoles[role.id] !== undefined).length +
      agentSettings.value().agents.filter((agent) => ownAgents[agent.id] !== undefined).length +
      serverList.count(servers().map((server) => server.id)) +
      Object.keys(browser.own(root)).length +
      Object.keys(computer.own(root)).length +
      skillList.count([...new Set(skills().map((skill) => skill.key))]) +
      pluginList.count(plugins().map((plugin) => plugin.id))
    );
  });
  const followAll = (): void => {
    for (const list of [setting, browser, computer, skillSwitches, pluginSwitches, mcpSwitches]) {
      void list.reset({ project: root });
    }
  };

  /** Integrations first, then the user's own servers; the first list shown is where the Tools tab leads. */
  const serverSections = createMemo(() => {
    const own = servers().filter((server) => !server.vendor);
    const signedIn = servers().filter((server) => server.vendor);
    return [
      { key: 'integrations', title: t('integrations.title'), items: signedIn },
      { key: 'servers', title: t('mcp.title'), items: own },
    ]
      .filter((section) => section.items.length > 0)
      .map((section, index) => ({ ...section, id: index === 0 ? 'tools' : section.key }));
  });
  const contextSettings = createMemo(() => projectContextSettings(props.context.settings(), own()));
  const saveContext: Parameters<typeof ContextRows>[0]['save'] = (patch) => {
    const { autoCompactThreshold, compactionThresholdTokens, ...rest } = patch;
    save({
      ...rest,
      ...(typeof autoCompactThreshold === 'number'
        ? { compactLimit: { percent: Math.round(autoCompactThreshold * 100) } }
        : compactionThresholdTokens === undefined
          ? {}
          : { compactLimit: { tokens: compactionThresholdTokens } }),
    });
  };
  const contextBack = (field: ContextField, label: string): JSX.Element =>
    backTo(field, label, () => contextValueLabel(t, models, props.context.settings(), field));

  const permissions = createMemo(() => permissionOptions(t));
  const sendModes = createMemo(() => [
    { value: 'steer' as const, label: t('projectPage.sendMode.steer') },
    { value: 'queue' as const, label: t('projectPage.sendMode.queue') },
  ]);
  const labelOf = (options: readonly { value: string; label: string }[], value: string): string =>
    options.find((option) => option.value === value)?.label ?? value;
  const sizes = createMemo(() => screenSizeOptions(t));

  const check = () => checks.autoVerify();
  const [checkFailed, setCheckFailed] = createSignal(false);
  const saveCheck = (patch: Partial<AutoVerifyConfig>): void => {
    void checks.saveAutoVerify({ ...check(), ...patch }).then((result) => {
      if (alive) setCheckFailed(result !== 'saved');
    });
  };
  const hasCommand = () => check().command.trim() !== '';
  const checksOff = () => !hasCommand() || !check().enabled || !checks.hydrated();

  return (
    <div class="ura-set-sections ura-set-sections-single">
      <Show when={setting.error()}>
        <p class="ura-set-error-text" role="status">
          {t(setting.ready() ? 'settingsShared.saveFailed' : 'settingsShared.loadFailed')}
        </p>
      </Show>

      <Section id="sessions" title={t('projectPage.tab.sessions')}>
        <PropertyRow
          label={t('chat.composer.mode.label')}
          description={t('agents.project.default.info')}
          settingId="project.agent"
          leading={rowIcon(Bot)}
        >
          {backTo('agent', t('chat.composer.mode.label'), () => {
            const id = startAgent(agentSettings.value());
            return agentSettings.value().agents.find((agent) => agent.id === id)?.name ?? '';
          })}
          <AgentMenuField
            agents={menu()}
            value={startAgent(agentSettings.value(), own())}
            onChange={(agent) => save({ agent })}
          />
        </PropertyRow>
        <PropertyRow
          label={t('projectPage.model.label')}
          description={t('projectPage.model.info')}
          settingId="project.model"
          leading={rowIcon(Cpu)}
        >
          {backTo('model', t('projectPage.model.label'), () => {
            const model = props.newSession().model;
            return (model && harnessModelLabel(models, model)) ?? t('projectPage.model.lastUsed');
          })}
          <HarnessModelField
            value={own().model ?? props.newSession().model}
            disabled={!setting.ready()}
            onChange={(model) => save({ model })}
          />
        </PropertyRow>
        <PropertyRow
          label={t('projectPage.permission.label')}
          description={t('projectPage.permission.info')}
          settingId="project.permission"
          leading={rowIcon(ShieldCheck)}
        >
          {backTo('permission', t('projectPage.permission.label'), () =>
            labelOf(permissions(), chatPermission(props.newSession().permission)),
          )}
          <IconPillMenu<ChatPermission>
            triggerMode="field"
            icon={permissionIcon}
            label={t('chat.composer.permission.label')}
            sectionLabel={t('chat.composer.permission.label')}
            placement="down"
            align="end"
            value={chatPermission(own().permission ?? props.newSession().permission)}
            options={permissions()}
            onChange={(permission) => save({ permission })}
          />
        </PropertyRow>
      </Section>

      <RulesSection id={sectionId('rules')} title={t('projectPage.tab.rules')} project={root} />

      <Section id="env" title={t('projectPage.tab.env')}>
        <VariableRows project={root} />
      </Section>

      <Section id="chat" title={t('projectPage.tab.chat')}>
        <PropertyRow
          label={t('projectPage.sendMode.label')}
          description={t('projectPage.sendMode.info')}
          settingId="project.sendMode"
          leading={rowIcon(QueueList)}
        >
          {backTo('sendMode', t('projectPage.sendMode.label'), () =>
            labelOf(sendModes(), props.appearance().activeTurnSendMode),
          )}
          <SegmentedControl
            ariaLabel={t('projectPage.sendMode.label')}
            value={own().sendMode ?? props.appearance().activeTurnSendMode}
            options={sendModes()}
            disabled={!setting.ready()}
            onChange={(sendMode) => save({ sendMode })}
          />
        </PropertyRow>
        {ownToggle('visualResponses', LayoutGrid, () => props.appearance().visualResponses)}
        <NotificationsToggle render={(appValue) => ownToggle('notifications', Bell, appValue)} />
      </Section>

      <Section id="context" title={t('projectPage.tab.context')}>
        <For each={['chats', 'switching', 'output'] as const}>
          {(part) => (
            <ContextRows
              part={part}
              idPrefix="project"
              settings={contextSettings()}
              busy={!setting.ready()}
              providers={props.providers}
              save={saveContext}
              back={contextBack}
            />
          )}
        </For>
      </Section>

      <Section id="agents" title={t('agents.title')}>
        <For each={agentSettings.value().agents} keyed={(agent) => agent.id}>
          {(agent) => {
            const on = () => menu().some((entry) => entry.id === agent().id);
            return (
              <>
                {member({
                  id: `agent.${agent().id}`,
                  get name() {
                    return agent().name;
                  },
                  get description() {
                    return on() && menu().length === 1 ? t('agents.last') : agentAbout(t, agent());
                  },
                  get leading() {
                    return <RoleTile icon={agent().icon} color={agent().color} />;
                  },
                  on,
                  appOn: () => agent().on,
                  changed: () => own().agents[agent().id] !== undefined,
                  fixed: () => on() && menu().length === 1,
                  onChange: (next) => setMember('agents', agent().id, next),
                  onFollow: () => setMember('agents', agent().id, undefined),
                })}
              </>
            );
          }}
        </For>
      </Section>

      <Section id="subagents" title={t('projectPage.subagents.title')}>
        {ownToggle('subagents', Workflow, () => props.subagents.settings().enableSubagents)}
        <PropertyRow
          label={t('projectPage.subagentLimit.label')}
          description={t('projectPage.subagentLimit.info')}
          settingId="project.subagentLimit"
          leading={rowIcon(Layers)}
          disabled={!subagentsOn()}
        >
          {backTo('subagentLimit', t('projectPage.subagentLimit.label'), () =>
            String(props.subagents.settings().maxConcurrency),
          )}
          <NumberStepper
            ariaLabel={t('projectPage.subagentLimit.label')}
            value={own().subagentLimit ?? props.subagents.settings().maxConcurrency}
            min={SUBAGENT_MIN_SWARM_CONCURRENCY}
            max={SUBAGENT_MAX_SWARM_CONCURRENCY}
            disabled={!subagentsOn() || !setting.ready()}
            onChange={(subagentLimit) => save({ subagentLimit })}
          />
        </PropertyRow>
        <For each={roles()}>
          {(role) => (
            <>
              {member({
                id: `role.${role.id}`,
                name: role.name,
                description: role.role,
                leading: <RoleTile icon={roleIcon(role)} color={roleColor(role)} />,
                on: () => own().roles[role.id] ?? isSubagentProfileEnabled(role),
                appOn: () => isSubagentProfileEnabled(role),
                changed: () => own().roles[role.id] !== undefined,
                locked: () => !subagentsOn(),
                onChange: (on) => setMember('roles', role.id, on),
                onFollow: () => setMember('roles', role.id, undefined),
              })}
            </>
          )}
        </For>
      </Section>

      <For each={serverSections()}>
        {(section) => (
          <LongSection
            id={section.id}
            title={section.title}
            items={section.items}
            row={(server) =>
              member({
                id: `server.${server.id}`,
                name: server.name,
                description: server.vendor
                  ? t(`integrations.vendor.${server.vendor}`)
                  : server.address,
                leading: rowIcon(server.vendor ? INTEGRATION_MARKS[server.vendor] : Plug),
                ready: serverList.ready,
                on: () => serverList.on(server.id),
                appOn: () => serverList.appOn(server.id),
                changed: () => serverList.changed(server.id),
                onChange: (on) => serverList.set(server.id, on),
                onFollow: () => serverList.follow(server.id),
              })
            }
          />
        )}
      </For>
      <Show when={skills().length > 0}>
        <LongSection
          id={servers().length > 0 ? 'skills' : 'tools'}
          title={t('projectPage.skills.title')}
          items={skills()}
          row={(skill) =>
            member({
              id: `skill.${skill.id}`,
              name: skill.name,
              description:
                skill.scope === 'project'
                  ? t('projectPage.skills.fromRepo', { description: skill.description })
                  : skill.description,
              leading: rowIcon(Sparkles),
              ready: skillList.ready,
              on: () => skillList.on(skill.key),
              appOn: () => skillList.appOn(skill.key),
              changed: () => skillList.changed(skill.key),
              onChange: (on) => skillList.set(skill.key, on),
              onFollow: () => skillList.follow(skill.key),
            })
          }
        />
      </Show>
      <Show when={plugins().length > 0}>
        <LongSection
          id={servers().length + skills().length > 0 ? 'plugins' : 'tools'}
          title={t('projectPage.plugins.title')}
          items={plugins()}
          row={(plugin) =>
            member({
              id: `plugin.${plugin.id}`,
              name: plugin.name,
              description: plugin.description,
              leading: rowIcon(Puzzle),
              ready: pluginList.ready,
              on: () => pluginList.on(plugin.id),
              appOn: () => pluginList.appOn(plugin.id),
              changed: () => pluginList.changed(plugin.id),
              onChange: (on) => pluginList.set(plugin.id, on),
              onFollow: () => pluginList.follow(plugin.id),
            })
          }
        />
      </Show>

      <Section id="browser" title={t('projectPage.tab.browser')}>
        <HomepageRow
          settingId="project.homepage"
          description={t('projectPage.homepage.info')}
          value={own().homepage ?? props.homepage()}
          onSave={(homepage) => {
            save({ homepage });
            return 'saved';
          }}
          back={() =>
            backTo('homepage', t('browserPage.homepage.label'), () => {
              const raw = props.homepage();
              try {
                return new URL(raw).host || raw;
              } catch {
                return raw;
              }
            })
          }
        />
        <PropertyRow
          label={t('browserPage.screenSize.label')}
          description={t('projectPage.screenSize.info')}
          settingId="project.screenSize"
          leading={rowIcon(Monitor)}
        >
          {backTo('screenSize', t('browserPage.screenSize.label'), () =>
            labelOf(sizes(), browser.value().screenSize),
          )}
          <Select
            label={t('browserPage.screenSize.label')}
            hideLabel
            value={own().screenSize ?? browser.value().screenSize}
            options={sizes()}
            menuMinWidth={248}
            disabled={!setting.ready()}
            onChange={(screenSize) => save({ screenSize })}
          />
        </PropertyRow>
        {browserToggle('agentControl', CursorPointer)}
        {browserToggle('agentPasswords', Lock)}
        {browserToggle('agentResize', Smartphone)}
      </Section>

      <Section id="computer" title={t('projectPage.computer.title')}>
        {toggle({
          id: 'computer',
          label: 'projectPage.computer.title',
          info: 'projectPage.computer.info',
          glyph: CursorPointer,
          ready: computer.ready,
          on: () => computer.value(root).enabled,
          changed: () => computer.own(root).enabled !== undefined,
          appValue: () => computer.value().enabled,
          onChange: (enabled) => void computer.save({ enabled }, root),
          onFollow: () => void computer.reset({ project: root, fields: ['enabled'] }),
        })}
      </Section>

      <Section id="checks" title={t('projectPage.tab.checks')}>
        <Show when={checks.loadFailed() || checkFailed()}>
          <p class="ura-set-error-text" role="status">
            {t(checks.loadFailed() ? 'settingsShared.loadFailed' : 'settingsShared.saveFailed')}
          </p>
        </Show>
        {/* Keyed on the stored command: the field keeps what it was mounted with. */}
        <Show when={checks.hydrated() && `:${check().command}`} keyed>
          {(_command) => (
            <FieldRow
              label={t('projectPage.command.label')}
              description={t('projectPage.command.info')}
              settingId="project.autoVerify.command"
              glyph={Terminal}
              monospace
              placeholder={t('projectPage.command.placeholder')}
              value={untrack(() => check().command)}
              validate={(command) =>
                command.length > 1024 ? t('projectPage.command.invalid') : undefined
              }
              onSave={(command) =>
                saveCheck(command === '' ? { command, enabled: false } : { command })
              }
            />
          )}
        </Show>
        <PropertyRow
          label={t('projectPage.checks.label')}
          description={t(
            hasCommand() ? 'projectPage.checks.info' : 'projectPage.checks.needCommand',
          )}
          settingId="project.autoVerify"
          leading={rowIcon(ListChecks)}
          disabled={!hasCommand()}
        >
          <Switch
            ariaLabel={t('projectPage.checks.label')}
            checked={check().enabled}
            disabled={!hasCommand() || !checks.hydrated()}
            onChange={(enabled) => saveCheck({ enabled })}
          />
        </PropertyRow>
        <PropertyRow
          label={t('projectPage.attempts.label')}
          description={t('projectPage.attempts.info')}
          settingId="project.autoVerify.maxRetries"
          leading={rowIcon(RefreshCw)}
          disabled={checksOff()}
        >
          <NumberStepper
            ariaLabel={t('projectPage.attempts.label')}
            value={check().maxRetries}
            min={0}
            max={5}
            defaultValue={DEFAULT_AUTO_VERIFY_CONFIG.maxRetries}
            disabled={checksOff()}
            onChange={(maxRetries) => saveCheck({ maxRetries })}
          />
        </PropertyRow>
        <PropertyRow
          label={t('projectPage.timeout.label')}
          description={t('projectPage.timeout.info')}
          settingId="project.autoVerify.timeout"
          leading={rowIcon(Clock)}
          disabled={checksOff()}
        >
          <NumberStepper
            ariaLabel={t('projectPage.timeout.label')}
            value={Math.min(30, Math.max(1, Math.round(check().timeoutMs / MS_PER_MINUTE)))}
            min={1}
            max={30}
            defaultValue={DEFAULT_AUTO_VERIFY_CONFIG.timeoutMs / MS_PER_MINUTE}
            unit={t('projectPage.timeout.unit')}
            disabled={checksOff()}
            onChange={(minutes) => saveCheck({ timeoutMs: minutes * MS_PER_MINUTE })}
          />
        </PropertyRow>
      </Section>

      <ResetSection
        id="project"
        label={t('projectPage.reset.label')}
        description={
          changed() === 0
            ? t('projectPage.reset.none', { project: props.name })
            : t('projectPage.reset.info', { project: props.name, count: changed() })
        }
        ariaLabel={t('projectPage.reset.aria', { project: props.name })}
        disabled={changed() === 0}
        onConfirm={followAll}
      />
    </div>
  );
}

/** Reads the app's notification setting only for the one row that needs it. */
function NotificationsToggle(props: {
  readonly render: (appValue: () => boolean) => JSX.Element;
}): JSX.Element {
  const notifications = useAppSetting('notifications');
  return untrack(() => props.render)(() => notifications.value().when !== 'never');
}

function Section(props: {
  readonly id: string;
  readonly title: string;
  readonly children: JSX.Element;
}): JSX.Element {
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

/** A list that can hold hundreds of entries: the first few, then a button for the rest. */
function LongSection<T extends { readonly id: string }>(props: {
  readonly id: string;
  readonly title: string;
  readonly items: readonly T[];
  readonly row: (item: T) => JSX.Element;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [all, setAll] = createSignal(false);
  const shown = createMemo(() => (all() ? props.items : props.items.slice(0, SHORT_LIST)));
  return (
    <Section id={props.id} title={props.title}>
      <For each={shown()}>{(item) => <>{props.row(item)}</>}</For>
      <Show when={props.items.length > SHORT_LIST}>
        <div class="ura-set-project-more">
          <Button variant="ghost" aria-expanded={all()} onClick={() => setAll((open) => !open)}>
            {all()
              ? t('projectPage.showLess')
              : t('projectPage.showAll', { count: props.items.length })}
          </Button>
        </div>
      </Show>
    </Section>
  );
}
