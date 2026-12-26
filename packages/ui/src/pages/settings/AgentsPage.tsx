/**
 * Settings → Agents: who you talk to, picked under the message box. The list has the menu's order; each agent opens
 * its own page.
 */
import type { JSX } from '@solidjs/web';
import {
  AGENT_NOTE_MAX,
  AGENTS_MAX,
  type Agent,
  agentMenu,
  BUILTIN_AGENTS,
  type ChatPermission,
  type HarnessModelChoice,
  isSubagentProfileEnabled,
  mcpSlug,
  newAgent,
  SUBAGENT_MAX_INSTRUCTIONS_CHARS,
  startAgent,
} from '@usagii/shared';
import { createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { IconPillMenu } from '../../components/chat/composer/IconPillMenu';
import {
  permissionIcon,
  permissionOptions,
} from '../../components/chat/composer/permission-options';
import { useAppRpc } from '../../lib/app-rpc';
import { useAppSetting } from '../../lib/app-settings';
import { HarnessLogo } from '../../lib/HarnessLogo';
import type { SubagentSettingsStore } from '../../lib/subagent-settings';
import { Button } from '../../primitives/controls/Button';
import { SegmentedControl } from '../../primitives/controls/SegmentedControl';
import { Switch } from '../../primitives/controls/Switch';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import {
  Bot,
  ChevronRight,
  Comment,
  Cpu,
  GripVertical,
  Lock,
  Pencil,
  Plus,
  Power,
  QuoteChat,
  ShieldCheck,
  Workflow,
} from '../../primitives/icon';
import { Collapse } from '../../primitives/motion';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { SectionTabs } from '../../primitives/tabs';
import { AgentMenuField } from './shared/AgentMenuField';
import {
  firstHarnessModel,
  HarnessModelField,
  harnessModelLabel,
  useHarnessModels,
} from './shared/HarnessModelField';
import { ItemText } from './shared/ItemEditor';
import { ListHead, useSubpage } from './shared/ItemList';
import { LooksRow } from './shared/LooksRow';
import { createListDrag } from './shared/list-drag';
import { RoleTile, roleColor, roleIcon } from './shared/RoleTile';
import { FieldRow, ResetSection, rowIcon } from './shared/SettingsRows';
import { ListSkeleton } from './shared/Skeletons';
import { RoleTools } from './subagents/RoleTools';

const TABS = ['about', 'model', 'work', 'tools', 'subagents'] as const;
/** `tools` is RoleTools' own section. */
const sectionId = (id: string): string => `ura-set-role-${id}`;

const builtinOf = (id: string): Agent | undefined =>
  BUILTIN_AGENTS.find((agent) => agent.id === id);

export interface AgentsPageProps {
  readonly subagents: Pick<SubagentSettingsStore, 'settings'>;
  /** What new sessions may do without asking, while their project sets nothing else. */
  readonly permission: {
    readonly value: () => ChatPermission;
    readonly set: (permission: ChatPermission) => void;
  };
}

function createAgents() {
  const setting = useAppSetting('agents');
  const agents = (): readonly Agent[] => setting.value().agents;
  const saveAgents = (next: readonly Agent[]): void => void setting.save({ agents: [...next] });
  return {
    agents,
    ready: () => setting.ready(),
    failed: () => setting.error() !== null,
    /** The agents in the menu, in its order. There is always at least one. */
    menu: () => agentMenu(setting.value()),
    startsWith: () => startAgent(setting.value()),
    setDefault: (defaultId: string) => void setting.save({ defaultId }),
    /** The menu can't be empty, so the last agent in it stays on. */
    isLast: (agent: Agent): boolean => {
      const menu = agentMenu(setting.value());
      return menu.length === 1 && menu[0]?.id === agent.id;
    },
    edit: (id: string, patch: Partial<Omit<Agent, 'id'>>) =>
      saveAgents(agents().map((agent) => (agent.id === id ? { ...agent, ...patch } : agent))),
    /** Puts `id` where `target` is. */
    move: (id: string, target: string) => {
      const next = [...agents()];
      const from = next.findIndex((agent) => agent.id === id);
      const to = next.findIndex((agent) => agent.id === target);
      const [agent] = from < 0 || to < 0 ? [] : next.splice(from, 1);
      if (!agent) return;
      next.splice(to, 0, agent);
      saveAgents(next);
    },
    add: (name: string): string => {
      let number = 1;
      while (agents().some((agent) => agent.id === `agent-${number}`)) number += 1;
      const id = `agent-${number}`;
      saveAgents([...agents(), newAgent(id, number === 1 ? name : `${name} ${number}`)]);
      return id;
    },
    remove: (id: string) => saveAgents(agents().filter((agent) => agent.id !== id)),
    /** Keeps it on or off, and where it is in the menu. */
    reset: (id: string) => {
      const fresh = builtinOf(id);
      if (!fresh) return;
      saveAgents(agents().map((agent) => (agent.id === id ? { ...fresh, on: agent.on } : agent)));
    },
  };
}
type Agents = ReturnType<typeof createAgents>;

/** What an agent is for. The two Usagii comes with have a text in the user's language until one is written. */
export function agentAbout(t: ReturnType<typeof usePrimitiveTranslate>, agent: Agent): string {
  if (agent.description) return agent.description;
  if (agent.id === 'builder') return t('agents.builtin.builder');
  if (agent.id === 'reviewer') return t('agents.builtin.reviewer');
  return '';
}

/** Settings → Agents. */
export function AgentsPage(props: AgentsPageProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const api = createAgents();
  const [openId, setOpenId] = createSignal<string>();
  const open = createMemo(() => api.agents().find((agent) => agent.id === openId()));
  const back = (): void => {
    setOpenId(undefined);
  };
  useSubpage(() => {
    const agent = open();
    return agent
      ? { title: agent.name, description: agentAbout(t, agent) || t('agents.own.subtitle') }
      : null;
  }, back);
  return (
    <Show
      when={open()}
      fallback={<AgentList api={api} permission={props.permission} onOpen={setOpenId} />}
    >
      {(agent) => (
        <AgentEditor
          api={api}
          agent={agent()}
          subagents={props.subagents}
          onDelete={() => {
            const { id } = agent();
            back();
            api.remove(id);
          }}
        />
      )}
    </Show>
  );
}

function SaveError(props: { readonly api: Agents }): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <Show when={props.api.failed()}>
      <p class="ura-set-error-text" role="status">
        {t(props.api.ready() ? 'settingsShared.saveFailed' : 'settingsShared.loadFailed')}
      </p>
    </Show>
  );
}

function AgentList(props: {
  readonly api: Agents;
  readonly permission: AgentsPageProps['permission'];
  readonly onOpen: (id: string) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const ids = createMemo(() => props.api.agents().map((agent) => agent.id));
  const drag = createListDrag(ids, (id, target) => props.api.move(id, target));
  const full = () => props.api.agents().length >= AGENTS_MAX;
  return (
    <div class="ura-set-sections ura-set-sections-single">
      <SaveError api={props.api} />
      <section class="ura-set-section" aria-labelledby="ura-set-h-agents-general">
        <ListHead first id="ura-set-h-agents-general" title={t('agents.general')} />
        <PropertyGroup label={t('agents.general')}>
          <PropertyRow
            label={t('agents.default.label')}
            description={t('agents.default.info')}
            settingId="agents.default"
            leading={rowIcon(Bot)}
          >
            <AgentMenuField
              agents={props.api.menu()}
              value={props.api.startsWith()}
              onChange={(id) => props.api.setDefault(id)}
            />
          </PropertyRow>
          <PropertyRow
            label={t('agents.permission.label')}
            description={t('agents.permission.info')}
            settingId="agents.permission"
            leading={rowIcon(ShieldCheck)}
          >
            <IconPillMenu<ChatPermission>
              triggerMode="field"
              icon={permissionIcon}
              label={t('agents.permission.label')}
              sectionLabel={t('chat.composer.permission.label')}
              placement="down"
              align="end"
              value={props.permission.value()}
              options={permissionOptions(t)}
              onChange={(permission) => props.permission.set(permission)}
            />
          </PropertyRow>
        </PropertyGroup>
      </section>

      <section class="ura-set-section" aria-labelledby="ura-set-h-agents">
        <div class="ura-set-section-head ura-set-role-head">
          <div>
            <h3 id="ura-set-h-agents" class="ura-set-section-title">
              {t('agents.title')}
            </h3>
            <p class="ura-set-section-note">{t('agents.list.note')}</p>
          </div>
          <span
            data-setting-id="agents.list"
            data-tooltip={full() ? t('agents.full', { max: AGENTS_MAX }) : undefined}
          >
            <Button
              variant="secondary"
              disabled={!props.api.ready() || full()}
              leadingIcon={<Plus class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
              onClick={() => props.onOpen(props.api.add(t('agents.new')))}
            >
              {t('agents.new')}
            </Button>
          </span>
        </div>
        <Show when={props.api.ready() || props.api.failed()} fallback={<ListSkeleton />}>
          <ol
            ref={drag.ref}
            class="ura-harness-list ura-set-harness-list"
            aria-label={t('agents.title')}
          >
            <For each={props.api.agents()} keyed={(agent) => agent.id}>
              {(agent) => (
                <li
                  class="ura-harness-item"
                  data-flip-item=""
                  data-dragging={drag.dragging() === agent().id ? 'true' : undefined}
                >
                  <div class="ura-harness-card">
                    <div class="ura-harness-row-head">
                      <button
                        type="button"
                        class="ura-harness-drag-handle"
                        aria-label={t('agents.move', { name: agent().name })}
                        data-tooltip={t('agents.drag')}
                        disabled={!props.api.ready()}
                        onPointerDown={(event) => {
                          if (event.button !== 0) return;
                          event.preventDefault();
                          drag.start(agent().id, event.clientY);
                        }}
                        onKeyDown={(event) => {
                          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                          event.preventDefault();
                          drag.step(agent().id, event.key === 'ArrowUp' ? -1 : 1);
                        }}
                      >
                        <GripVertical class="stroke-icon w-4 h-4" aria-hidden="true" />
                      </button>
                      <RoleTile icon={agent().icon} color={agent().color} />
                      <div class="ura-set-harness-copy">
                        <button
                          type="button"
                          class="ura-set-harness-name"
                          onClick={() => props.onOpen(agent().id)}
                        >
                          {agent().name}
                          <ChevronRight class="stroke-icon w-3 h-3" aria-hidden="true" />
                        </button>
                        <span class="ura-set-harness-note">
                          {agentAbout(t, agent()) || t('projectPage.member.noDescription')}
                        </span>
                      </div>
                      <div class="ura-harness-row-controls">
                        <ModelNote agent={agent()} />
                        <OnSwitch api={props.api} agent={agent()} />
                      </div>
                    </div>
                  </div>
                </li>
              )}
            </For>
          </ol>
        </Show>
      </section>
    </div>
  );
}

/** The agent's own model, or that it only reads. */
function ModelNote(props: { readonly agent: Agent }): JSX.Element {
  const t = usePrimitiveTranslate();
  const source = useHarnessModels();
  return (
    <span class="ura-set-role-model">
      <Show
        when={props.agent.model}
        fallback={props.agent.readOnly ? t('agents.access.read') : null}
      >
        {(model) => (
          <Show
            when={harnessModelLabel(source, model())}
            fallback={<span class="ura-set-error-text">{t('subagentsPage.role.modelGone')}</span>}
          >
            {(label) => (
              <>
                <HarnessLogo harnessId={model().harnessId} compact />
                {label()}
              </>
            )}
          </Show>
        )}
      </Show>
    </span>
  );
}

function OnSwitch(props: { readonly api: Agents; readonly agent: Agent }): JSX.Element {
  const t = usePrimitiveTranslate();
  const last = () => props.api.isLast(props.agent);
  return (
    <span data-tooltip={last() ? t('agents.last') : undefined}>
      <Switch
        ariaLabel={t('agents.show', { name: props.agent.name })}
        checked={props.agent.on || last()}
        disabled={last() || !props.api.ready()}
        onChange={(on) => props.api.edit(props.agent.id, { on })}
      />
    </span>
  );
}

function Section(props: {
  readonly id: (typeof TABS)[number];
  readonly children: JSX.Element;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const heading = () => `ura-set-h-role-${props.id}`;
  return (
    <section id={sectionId(props.id)} class="ura-set-section" aria-labelledby={heading()}>
      <h3 id={heading()} class="ura-set-section-title">
        {t(`agents.tab.${props.id}`)}
      </h3>
      <PropertyGroup label={t(`agents.tab.${props.id}`)}>{props.children}</PropertyGroup>
    </section>
  );
}

/** The user's MCP servers and integrations, as rules that cover all tools of one. */
function useServers(): () => readonly { id: string; name: string }[] {
  const rpc = useAppRpc();
  const [servers, setServers] = createSignal<readonly { id: string; name: string }[]>([]);
  let alive = true;
  const load = (): void => {
    void rpc.call('mcp.list', {}).then(
      (list) => {
        if (!alive) return;
        setServers(list.servers.map(({ name }) => ({ id: `mcp__${mcpSlug(name)}__*`, name })));
      },
      () => undefined,
    );
  };
  const stop = rpc.on('mcp.changed', load);
  load();
  onCleanup(() => {
    alive = false;
    stop();
  });
  return servers;
}

function AgentEditor(props: {
  readonly api: Agents;
  readonly agent: Agent;
  readonly subagents: AgentsPageProps['subagents'];
  readonly onDelete: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const source = useHarnessModels();
  const servers = useServers();
  const agent = () => props.agent;
  const edit = (patch: Partial<Omit<Agent, 'id'>>): void => props.api.edit(props.agent.id, patch);
  const last = () => props.api.isLast(agent());
  const helpers = () => props.subagents.settings();
  const delegates = () => helpers().enableSubagents && agent().subagents;
  const own = (): HarnessModelChoice | null => agent().model;
  // Goes up on a reset, so the fields drop what was being typed.
  const [revision, setRevision] = createSignal(1);
  return (
    <div class="ura-set-appearance">
      <SectionTabs
        ariaLabel={t('agents.sections')}
        tabs={TABS.map((id) => ({ id, label: t(`agents.tab.${id}`) }))}
        sectionId={sectionId}
      />
      <div class="ura-set-sections ura-set-sections-single">
        <SaveError api={props.api} />
        <Section id="about">
          <PropertyRow
            label={t('agents.enabled.label')}
            description={t(last() ? 'agents.last' : 'agents.enabled.info')}
            settingId="agents.agent.enabled"
            leading={rowIcon(Power)}
          >
            <OnSwitch api={props.api} agent={agent()} />
          </PropertyRow>
          <Show when={revision()} keyed>
            {(_revision) => (
              <>
                <FieldRow
                  label={t('agents.name.label')}
                  description={t('agents.name.info')}
                  settingId="agents.agent.name"
                  glyph={Pencil}
                  value={agent().name}
                  validate={(name) =>
                    name === '' || name.length > 80 ? t('settingsShared.nameError') : undefined
                  }
                  onSave={(name) => edit({ name })}
                />
                <FieldRow
                  label={t('agents.note.label')}
                  description={t('agents.note.info')}
                  settingId="agents.agent.note"
                  glyph={Comment}
                  value={agent().note}
                  placeholder={t('agents.note.placeholder')}
                  validate={(note) =>
                    note.length > AGENT_NOTE_MAX
                      ? t('agents.note.error', { max: AGENT_NOTE_MAX })
                      : undefined
                  }
                  onSave={(note) => edit({ note })}
                />
                <FieldRow
                  label={t('agents.about.label')}
                  description={t('agents.about.info')}
                  settingId="agents.agent.description"
                  glyph={QuoteChat}
                  value={agent().description}
                  placeholder={agentAbout(t, agent()) || t('agents.about.placeholder')}
                  validate={(text) =>
                    text.length > 400 ? t('agents.note.error', { max: 400 }) : undefined
                  }
                  onSave={(description) => edit({ description })}
                />
              </>
            )}
          </Show>
          <LooksRow
            icon={agent().icon}
            color={agent().color}
            description={t('agents.looks.info')}
            onChange={(looks) => edit(looks)}
          />
        </Section>

        <Section id="model">
          <PropertyRow
            label={t('agents.model.label')}
            description={t(
              own()
                ? 'agents.model.ownInfo'
                : firstHarnessModel(source)
                  ? 'agents.model.sameInfo'
                  : 'subagentsPage.model.noneInfo',
            )}
            settingId="agents.agent.model"
            leading={rowIcon(Cpu)}
          >
            <SegmentedControl<'chat' | 'own'>
              ariaLabel={t('agents.model.label')}
              value={own() ? 'own' : 'chat'}
              disabled={!own() && !firstHarnessModel(source)}
              options={[
                { value: 'chat', label: t('agents.model.same') },
                { value: 'own', label: t('subagentsPage.model.choose') },
              ]}
              onChange={(mode) =>
                edit({ model: mode === 'chat' ? null : firstHarnessModel(source) })
              }
            />
          </PropertyRow>
          <Collapse open={own() !== null} fade class="ura-set-allo-options">
            <PropertyRow
              label={t('subagentsPage.model.pick.label')}
              description={t('subagentsPage.model.pick.info')}
              settingId="agents.agent.model.pick"
            >
              <HarnessModelField
                value={own() ?? firstHarnessModel(source)}
                onChange={(model) => edit({ model })}
              />
            </PropertyRow>
          </Collapse>
        </Section>

        <Section id="work">
          <PropertyRow
            label={t('agents.access.label')}
            description={t(agent().readOnly ? 'agents.access.readInfo' : 'agents.access.chatInfo')}
            settingId="agents.agent.access"
            leading={rowIcon(Lock)}
          >
            <SegmentedControl<'chat' | 'read'>
              ariaLabel={t('agents.access.label')}
              value={agent().readOnly ? 'read' : 'chat'}
              options={[
                { value: 'chat', label: t('subagentsPage.policy.inherit') },
                { value: 'read', label: t('agents.access.read') },
              ]}
              onChange={(access) => edit({ readOnly: access === 'read' })}
            />
          </PropertyRow>
        </Section>

        <ItemText
          settingId="agents.agent.instructions"
          field={{
            label: t('agents.instructions.label'),
            info: t('agents.instructions.info'),
            value: agent().instructions,
            placeholder: t('agents.instructions.placeholder'),
            maxLength: SUBAGENT_MAX_INSTRUCTIONS_CHARS,
            onInput: (instructions) => edit({ instructions }),
          }}
        />

        <RoleTools
          profile={{
            workspaceMode: agent().readOnly ? 'read_only' : 'inherit',
            toolPolicies: agent().toolPolicies,
          }}
          servers={servers()}
          note={t('agents.tools.note')}
          patch={(change) => edit(change)}
        />

        <Section id="subagents">
          <PropertyRow
            label={t('agents.subagents.label')}
            description={t(
              helpers().enableSubagents ? 'agents.subagents.info' : 'agents.subagents.off',
            )}
            settingId="agents.agent.subagents"
            leading={rowIcon(Workflow)}
            disabled={!helpers().enableSubagents}
          >
            <Switch
              ariaLabel={t('agents.subagents.label')}
              checked={delegates()}
              disabled={!helpers().enableSubagents}
              onChange={(subagents) => edit({ subagents })}
            />
          </PropertyRow>
          <For each={helpers().profiles} keyed={(role) => role.id}>
            {(role) => {
              // The engine refuses these too: a read-only chat can't change files through a helper.
              const blocked = () => agent().readOnly && role().workspaceMode !== 'read_only';
              const roleOn = () => isSubagentProfileEnabled(role());
              const off = () => !delegates() || !roleOn() || blocked();
              return (
                <PropertyRow
                  label={role().name}
                  description={
                    !roleOn()
                      ? t('agents.subagents.roleOff')
                      : blocked()
                        ? t('agents.subagents.roleWrites')
                        : role().role || t('projectPage.member.noDescription')
                  }
                  settingId={`agents.agent.role.${role().id}`}
                  leading={<RoleTile icon={roleIcon(role())} color={roleColor(role())} />}
                  disabled={off()}
                >
                  <Switch
                    ariaLabel={t('agents.subagents.allow', { name: role().name })}
                    checked={!off() && !agent().blockedRoles.includes(role().id)}
                    disabled={off()}
                    onChange={(on) => {
                      const rest = agent().blockedRoles.filter((id) => id !== role().id);
                      edit({ blockedRoles: on ? rest : [...rest, role().id] });
                    }}
                  />
                </PropertyRow>
              );
            }}
          </For>
        </Section>

        <Show
          when={builtinOf(agent().id)}
          fallback={
            <ResetSection
              id="agents.agent"
              action="delete"
              label={t('agents.delete.label')}
              description={t(last() ? 'agents.delete.last' : 'agents.delete.info')}
              disabled={last()}
              ariaLabel={t('agents.delete.aria', { name: agent().name })}
              onConfirm={() => props.onDelete()}
            />
          }
        >
          <ResetSection
            id="agents.agent"
            label={t('agents.reset.label')}
            description={t('subagentsPage.reset.description')}
            ariaLabel={t('subagentsPage.reset.aria', { name: agent().name })}
            onConfirm={() => {
              props.api.reset(props.agent.id);
              setRevision((count) => count + 1);
            }}
          />
        </Show>
      </div>
    </div>
  );
}
