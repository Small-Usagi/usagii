/**
 * Settings → Subagents: the master switch and concurrency, then one page per role built on the existing
 * SubagentProfile store (name, looks, model with backup models, workspace, step limit, instructions, tool rules,
 * hooks, reset/delete and repo import through the existing preview flow).
 */
import type { JSX } from '@solidjs/web';
import {
  AGENT_HOOK_DEFAULT_TIMEOUT_MS,
  AGENT_HOOK_MAX_RULES,
  type AgentHookAction,
  type AgentHookEvent,
  type AgentHookRule,
  isSubagentInheritHarnessId,
  isSubagentProfileEnabled,
  SUBAGENT_COLOR_IDS,
  SUBAGENT_ICON_IDS,
  SUBAGENT_INHERIT_HARNESS_ID,
  SUBAGENT_MAX_DESCRIPTION_CHARS,
  SUBAGENT_MAX_FALLBACK_MODELS,
  SUBAGENT_MAX_INSTRUCTIONS_CHARS,
  SUBAGENT_MAX_SWARM_CONCURRENCY,
  SUBAGENT_MIN_SWARM_CONCURRENCY,
  type SubagentColorId,
  type SubagentIconId,
  type SubagentModelRef,
  type SubagentProfile,
  type SubagentToolPolicy,
  type SubagentWorkspaceMode,
  USAGII_CANONICAL_TOOL_IDS,
} from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show, untrack } from 'solid-js';
import {
  Button,
  SegmentedControl,
  Select,
  Switch,
  Textarea,
  usePrimitiveTranslate,
} from '../../components/primitives';
import type { CatalogKey } from '../../i18n/types';
import type { SubagentSettingsStore } from '../../lib/subagent-settings';
import { isBuiltInSubagentProfileId } from '../../lib/subagent-settings';
import { IconButton, NumberStepper } from '../../primitives/controls';
import { DashedAddButton } from '../../primitives/controls/DashedAddButton';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import {
  Bot,
  ChevronDown,
  Clock,
  Code,
  Cpu,
  FileText,
  Filter,
  FlaskConical,
  Folder,
  FolderTree,
  GitPullRequest,
  Globe,
  Layers,
  ListChecks,
  Palette,
  Pencil,
  PenLine,
  Plus,
  Power,
  QuoteChat,
  RefreshCw,
  Search,
  Terminal,
  Wrench,
  X,
  Zap,
} from '../../primitives/icon';
import { Collapse } from '../../primitives/motion';
import { GlassPopover } from '../../primitives/overlay/GlassPopover';
import { SectionTabs } from '../../primitives/tabs';
import {
  firstHarnessModel,
  HarnessModelField,
  harnessModelLabel,
  useHarnessModels,
} from './shared/HarnessModelField';
import { useSubpage } from './shared/ItemList';
import { ROLE_GLYPHS, RoleTile } from './shared/RoleTile';
import { FieldRow, ResetSection, type RowGlyph, rowIcon } from './shared/SettingsRows';

type Translate = ReturnType<typeof usePrimitiveTranslate>;
type Patch = Parameters<SubagentSettingsStore['updateProfile']>[1];

const MAX_ROLES = 16;

const TABS = [
  { id: 'about', label: 'subagentsPage.tabs.about' },
  { id: 'model', label: 'subagentsPage.tabs.model' },
  { id: 'work', label: 'subagentsPage.tabs.work' },
  { id: 'tools', label: 'subagentsPage.tabs.tools' },
  { id: 'hooks', label: 'subagentsPage.tabs.hooks' },
] as const;

const sectionId = (id: string): string => `ura-set-role-${id}`;

const DEFAULT_WORKSPACE: {
  readonly value: SubagentWorkspaceMode;
  readonly labelKey: CatalogKey;
  readonly infoKey: CatalogKey;
} = {
  value: 'read_only',
  labelKey: 'subagentsPage.workspace.readOnly',
  infoKey: 'subagentsPage.workspace.readOnly.info',
};

const WORKSPACES: readonly {
  value: SubagentWorkspaceMode;
  labelKey: CatalogKey;
  infoKey: CatalogKey;
}[] = [
  DEFAULT_WORKSPACE,
  {
    value: 'worktree',
    labelKey: 'subagentsPage.workspace.worktree',
    infoKey: 'subagentsPage.workspace.worktree.info',
  },
  {
    value: 'inherit',
    labelKey: 'subagentsPage.workspace.inherit',
    infoKey: 'subagentsPage.workspace.inherit.info',
  },
];

const POLICIES: readonly { value: SubagentToolPolicy; labelKey: CatalogKey }[] = [
  { value: 'inherit', labelKey: 'subagentsPage.policy.inherit' },
  { value: 'allow', labelKey: 'subagentsPage.policy.allow' },
  { value: 'ask', labelKey: 'subagentsPage.policy.ask' },
  { value: 'deny', labelKey: 'subagentsPage.policy.deny' },
];

const HOOK_EVENTS: readonly AgentHookEvent[] = [
  'onBeforeToolCall',
  'onFileMutated',
  'onTurnCompleted',
];
const HOOK_ACTIONS: readonly AgentHookAction[] = ['command', 'auto-fix', 'block'];

interface ToolInfo {
  readonly id: string;
  readonly glyph: RowGlyph;
  readonly group: 'reading' | 'changing' | 'running';
}

const TOOL_INFO: readonly ToolInfo[] = [
  { id: 'read_file', glyph: FileText, group: 'reading' },
  { id: 'list_files', glyph: Folder, group: 'reading' },
  { id: 'grep_search', glyph: Search, group: 'reading' },
  { id: 'ast_outline', glyph: Code, group: 'reading' },
  { id: 'git_diff', glyph: GitPullRequest, group: 'reading' },
  { id: 'git_log', glyph: FolderTree, group: 'reading' },
  { id: 'web_fetch', glyph: Globe, group: 'reading' },
  { id: 'edit_file', glyph: Pencil, group: 'changing' },
  { id: 'write_file', glyph: PenLine, group: 'changing' },
  { id: 'run_tests', glyph: FlaskConical, group: 'running' },
  { id: 'typecheck', glyph: ListChecks, group: 'running' },
  { id: 'run_command', glyph: Terminal, group: 'running' },
];
const TOOL_BY_ID = new Map(TOOL_INFO.map((tool) => [tool.id, tool]));
const CANONICAL = new Set<string>(USAGII_CANONICAL_TOOL_IDS);
const CHANGING = new Set<string>(['write_file', 'edit_file', 'run_command']);

function defaultIcon(profile: Pick<SubagentProfile, 'icon' | 'roleKind' | 'id'>): SubagentIconId {
  if (profile.icon) return profile.icon;
  const key = profile.roleKind ?? profile.id;
  if (key === 'explore') return 'compass';
  if (key === 'implement') return 'code';
  if (key === 'review') return 'pr';
  if (key === 'verify') return 'checks';
  return 'bot';
}

function defaultColor(
  profile: Pick<SubagentProfile, 'color' | 'roleKind' | 'id'>,
): SubagentColorId {
  if (profile.color) return profile.color;
  const key = profile.roleKind ?? profile.id;
  if (key === 'explore') return 'honey';
  if (key === 'implement') return 'sky';
  if (key === 'review') return 'violet';
  if (key === 'verify') return 'emerald';
  return 'slate';
}

function restPolicyOf(
  policies: Record<string, SubagentToolPolicy> | undefined,
): SubagentToolPolicy {
  const map = policies ?? {};
  if (!USAGII_CANONICAL_TOOL_IDS.every((id) => map[id] !== undefined)) return 'inherit';
  const counts: Record<SubagentToolPolicy, number> = { inherit: 0, allow: 0, ask: 0, deny: 0 };
  for (const id of USAGII_CANONICAL_TOOL_IDS) {
    const policy = map[id] ?? 'inherit';
    counts[policy] += 1;
  }
  const order: SubagentToolPolicy[] = ['deny', 'allow', 'ask', 'inherit'];
  return order.reduce((best, policy) => (counts[policy] > counts[best] ? policy : best), 'deny');
}

function nextCustomProfile(existing: readonly SubagentProfile[], t: Translate): SubagentProfile {
  const used = new Set(existing.map((profile) => profile.id));
  let seq = 1;
  while (used.has(`custom-${seq}`)) seq += 1;
  const base = t('subagentsPage.newName');
  return {
    id: `custom-${seq}`,
    name: seq === 1 ? base : `${base} ${seq}`,
    role: t('subagentsPage.newDescription'),
    icon: 'sparkles',
    color: 'amber',
    harnessId: SUBAGENT_INHERIT_HARNESS_ID,
    providerId: 'default',
    modelId: 'default',
    reasoningEffort: 'default',
    workspaceMode: 'read_only',
    toolPolicies: { read_file: 'allow', grep_search: 'allow', list_files: 'allow' },
    maxTurns: 10,
  };
}

function modelChoiceOf(profile: SubagentProfile) {
  return {
    harnessId: profile.harnessId,
    providerId: profile.providerId === 'default' ? null : profile.providerId,
    modelId: profile.modelId === 'default' ? null : profile.modelId,
    effort: profile.reasoningEffort,
  };
}

function patchOfModel(choice: {
  readonly harnessId: string;
  readonly providerId: string | null;
  readonly modelId: string | null;
  readonly effort: SubagentProfile['reasoningEffort'];
}): Patch {
  return {
    harnessId: choice.harnessId,
    providerId: choice.providerId ?? 'default',
    modelId: choice.modelId ?? 'default',
    reasoningEffort: choice.effort,
  };
}

function refChoice(ref: SubagentModelRef) {
  return {
    harnessId: ref.harnessId,
    providerId: ref.providerId === 'default' ? null : ref.providerId,
    modelId: ref.modelId === 'default' ? null : ref.modelId,
    effort: ref.reasoningEffort ?? 'default',
  };
}

export interface SubagentsPageProps {
  readonly store: SubagentSettingsStore;
  readonly onImport?: (origin?: Element) => void;
  readonly importing?: boolean;
}

/** Settings → Subagents. */
export function SubagentsPage(props: SubagentsPageProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const store = props.store;
  const settings = () => store.settings();
  const [openId, setOpenId] = createSignal<string>();
  const [actionError, setActionError] = createSignal<CatalogKey | null>(null);

  createEffect(
    () => undefined,
    () => {
      if (!store.hydrated()) void store.syncFromEngine();
    },
  );

  const open = createMemo(() => {
    const id = openId();
    return id === undefined ? undefined : settings().profiles.find((profile) => profile.id === id);
  });

  const back = (): void => {
    setOpenId(undefined);
    setActionError(null);
  };

  useSubpage(
    () => {
      const profile = open();
      if (!profile) return null;
      return {
        title: profile.name,
        description: profile.sourcePath
          ? t('subagentsPage.role.subtitle.imported', {
              source: profile.sourcePath,
              id: profile.id,
            })
          : t('subagentsPage.role.subtitle.own', { id: profile.id }),
      };
    },
    () => back(),
  );

  const track = (result: string): void => {
    if (result === 'invalid') setActionError('subagentsPage.error.invalid');
    else if (result === 'not_ready') setActionError('subagentsPage.error.notReady');
    else if (result === 'save_failed') setActionError('subagentsPage.error.save');
    else setActionError(null);
  };

  const errorKey = (): CatalogKey | null => {
    const local = actionError();
    if (local) return local;
    const error = store.lastError();
    if (error === 'sync_failed') return 'subagentsPage.error.sync';
    if (error === 'write_failed') return 'subagentsPage.error.save';
    return null;
  };

  const patch = (id: string, change: Patch): void => {
    track(store.updateProfile(id, change));
  };

  const addRole = (): void => {
    if (!store.hydrated() || settings().profiles.length >= MAX_ROLES) return;
    const created = nextCustomProfile(settings().profiles, t);
    const result = store.addProfile(created);
    track(result);
    if (result === 'saved') setOpenId(created.id);
  };

  const removeRole = (id: string): void => {
    if (isBuiltInSubagentProfileId(id)) return;
    const result = store.removeProfile(id);
    track(result);
    if (result === 'saved') back();
  };

  return (
    <Show
      when={open()}
      fallback={
        <RoleList
          store={store}
          settings={settings}
          errorKey={errorKey}
          onOpen={setOpenId}
          onAdd={addRole}
          onToggle={(id, on) => patch(id, { enabled: on })}
          onImport={props.onImport}
          importing={props.importing}
        />
      }
    >
      {(profile) => (
        <RoleEditor
          profile={profile()}
          patch={(change) => patch(profile().id, change)}
          errorKey={errorKey}
          onReset={() => {
            const result = store.resetProfile?.(profile().id) ?? 'saved';
            track(result);
          }}
          onDelete={() => removeRole(profile().id)}
        />
      )}
    </Show>
  );
}

function RoleList(props: {
  readonly store: SubagentSettingsStore;
  readonly settings: () => SubagentSettingsStore['settings'] extends () => infer R ? R : never;
  readonly errorKey: () => CatalogKey | null;
  readonly onOpen: (id: string) => void;
  readonly onAdd: () => void;
  readonly onToggle: (id: string, on: boolean) => void;
  readonly onImport?: (origin?: Element) => void;
  readonly importing?: boolean;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const s = () => props.settings();
  const full = (): boolean => s().profiles.length >= MAX_ROLES;
  return (
    <div class="ura-set-sections ura-set-sections-single">
      <section class="ura-set-section" aria-labelledby="ura-set-h-subagents-general">
        <h3 id="ura-set-h-subagents-general" class="ura-set-section-title">
          {t('subagentsPage.general')}
        </h3>
        <PropertyGroup label={t('subagentsPage.general')}>
          <PropertyRow
            label={t('subagentsPage.enabled.label')}
            description={t('subagentsPage.enabled.info')}
            settingId="subagents.enabled"
            leading={rowIcon(Bot)}
          >
            <Switch
              ariaLabel={t('subagentsPage.enabled.label')}
              checked={s().enableSubagents}
              disabled={!props.store.hydrated()}
              onChange={(on) => props.store.setEnabled(on)}
            />
          </PropertyRow>
          <PropertyRow
            label={t('subagentsPage.max.label')}
            description={t('subagentsPage.max.info')}
            settingId="subagents.maxConcurrency"
            leading={rowIcon(Layers)}
            disabled={!s().enableSubagents}
          >
            <NumberStepper
              ariaLabel={t('subagentsPage.max.label')}
              value={s().maxConcurrency}
              min={SUBAGENT_MIN_SWARM_CONCURRENCY}
              max={SUBAGENT_MAX_SWARM_CONCURRENCY}
              defaultValue={SUBAGENT_MAX_SWARM_CONCURRENCY}
              disabled={!props.store.hydrated() || !s().enableSubagents}
              onChange={(limit) => props.store.setMaxConcurrency(limit)}
            />
          </PropertyRow>
        </PropertyGroup>
      </section>

      <Show when={props.errorKey()}>
        {(key) => (
          <p class="ura-set-error-text" role="status">
            {t(key())}
          </p>
        )}
      </Show>
      <Show when={!props.store.hydrated()}>
        <p class="ura-set-section-note" role="status">
          {t('subagentsPage.error.notReady')}
        </p>
      </Show>

      <section class="ura-set-section" aria-labelledby="ura-set-h-roles">
        <div class="ura-set-section-head ura-set-role-head">
          <div>
            <h3 id="ura-set-h-roles" class="ura-set-section-title">
              {t('subagentsPage.roles.title')}
            </h3>
            <p class="ura-set-section-note">
              {t(
                s().enableSubagents ? 'subagentsPage.roles.noteOn' : 'subagentsPage.roles.noteOff',
              )}
            </p>
          </div>
          <span
            data-tooltip={full() ? t('subagentsPage.roles.full', { max: MAX_ROLES }) : undefined}
          >
            <Button
              variant="secondary"
              disabled={!props.store.hydrated() || full()}
              leadingIcon={<Plus class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
              onClick={() => props.onAdd()}
            >
              {t('subagentsPage.roles.new')}
            </Button>
          </span>
        </div>
        <ul
          class="ura-harness-list ura-set-harness-list"
          aria-label={t('subagentsPage.roles.label')}
        >
          <For each={s().profiles} keyed={(profile) => profile.id}>
            {(profile) => (
              <RoleItem
                profile={profile()}
                onOpen={() => props.onOpen(profile().id)}
                onToggle={(on) => props.onToggle(profile().id, on)}
              />
            )}
          </For>
        </ul>
      </section>

      <section class="ura-set-section" aria-labelledby="ura-set-h-roles-more">
        <h3 id="ura-set-h-roles-more" class="ura-set-section-title">
          {t('subagentsPage.addMore')}
        </h3>
        <PropertyGroup label={t('subagentsPage.addMore')}>
          <PropertyRow
            label={t('subagentsPage.import.label')}
            description={t('subagentsPage.import.info')}
            settingId="subagents.import"
            leading={rowIcon(FolderTree)}
          >
            <Button
              variant="secondary"
              ariaLabel={t('subagentsPage.import.aria')}
              loading={props.importing === true}
              trailingIcon={<ChevronDown class="stroke-icon w-4 h-4" aria-hidden="true" />}
              disabled={!props.onImport}
              onClick={(event) => props.onImport?.(event.currentTarget)}
            >
              {t('subagentsPage.import.button')}
            </Button>
          </PropertyRow>
        </PropertyGroup>
      </section>
    </div>
  );
}

function RoleItem(props: {
  readonly profile: SubagentProfile;
  readonly onOpen: () => void;
  readonly onToggle: (on: boolean) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <li class="ura-harness-item" data-setting-id={`subagents.profile.${props.profile.id}`}>
      <div class="ura-harness-card">
        <div class="ura-harness-row-head">
          <RoleTile icon={defaultIcon(props.profile)} color={defaultColor(props.profile)} />
          <div class="ura-set-harness-copy">
            <button type="button" class="ura-set-harness-name" onClick={() => props.onOpen()}>
              {props.profile.name}
              <ChevronDown class="stroke-icon w-3 h-3 ura-harness-chevron" aria-hidden="true" />
            </button>
            <span class="ura-set-harness-note">
              {props.profile.role || t('subagentsPage.role.noDescription')}
            </span>
          </div>
          <div class="ura-harness-row-controls">
            <RoleModelNote profile={props.profile} same={t('subagentsPage.role.sameModel')} />
            <Switch
              ariaLabel={t('subagentsPage.role.useAria', { name: props.profile.name })}
              checked={isSubagentProfileEnabled(props.profile)}
              onChange={(on) => props.onToggle(on)}
            />
          </div>
        </div>
      </div>
    </li>
  );
}

function RoleModelNote(props: {
  readonly profile: SubagentProfile;
  readonly same: string;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const source = useHarnessModels();
  if (isSubagentInheritHarnessId(props.profile.harnessId)) {
    return <span class="ura-set-role-model">{props.same}</span>;
  }
  const label = harnessModelLabel(source, modelChoiceOf(props.profile));
  return (
    <span class="ura-set-role-model">
      <Show
        when={label}
        fallback={<span class="ura-set-error-text">{t('subagentsPage.role.modelGone')}</span>}
      >
        {(text) => text().replace('Default model, ', '')}
      </Show>
    </span>
  );
}

function Section(props: {
  readonly id: string;
  readonly title: string;
  readonly children: JSX.Element;
}): JSX.Element {
  const heading = (): string => `ura-set-h-role-${props.id}`;
  return (
    <section id={sectionId(props.id)} class="ura-set-section" aria-labelledby={heading()}>
      <h3 id={heading()} class="ura-set-section-title">
        {props.title}
      </h3>
      <PropertyGroup label={props.title}>{props.children}</PropertyGroup>
    </section>
  );
}

function RoleEditor(props: {
  readonly profile: SubagentProfile;
  readonly patch: (change: Patch) => void;
  readonly errorKey: () => CatalogKey | null;
  readonly onReset: () => void;
  readonly onDelete: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const source = useHarnessModels();
  const role = (): SubagentProfile => props.profile;
  const builtin = (): boolean => isBuiltInSubagentProfileId(role().id);
  const sameModel = (): boolean => isSubagentInheritHarnessId(role().harnessId);
  const workspace = (): (typeof WORKSPACES)[number] =>
    WORKSPACES.find((entry) => entry.value === role().workspaceMode) ?? DEFAULT_WORKSPACE;

  const addBackup = (): void => {
    const models = role().fallbackModels ?? [];
    if (models.length >= SUBAGENT_MAX_FALLBACK_MODELS) return;
    const first = firstHarnessModel(source);
    const next: SubagentModelRef = first
      ? {
          harnessId: first.harnessId,
          providerId: first.providerId ?? 'default',
          modelId: first.modelId ?? 'default',
          reasoningEffort: first.effort,
        }
      : { harnessId: 'inherit', providerId: 'default', modelId: 'default' };
    props.patch({ fallbackModels: [...models, next] });
  };

  const setBackup = (index: number, change: SubagentModelRef): void => {
    const models = [...(role().fallbackModels ?? [])];
    models[index] = change;
    props.patch({ fallbackModels: models });
  };

  return (
    <div class="ura-set-appearance ura-set-page-in">
      <SectionTabs
        ariaLabel={t('subagentsPage.tabs.label')}
        tabs={TABS.map((tab) => ({ id: tab.id, label: t(tab.label) }))}
        sectionId={sectionId}
      />
      <div class="ura-set-sections ura-set-sections-single">
        <Section id="about" title={t('subagentsPage.about.title')}>
          <PropertyRow
            label={t('subagentsPage.useRole.label')}
            description={t('subagentsPage.useRole.info', { id: role().id })}
            settingId="subagents.role.enabled"
            leading={rowIcon(Power)}
          >
            <Switch
              ariaLabel={t('subagentsPage.useRole.label')}
              checked={isSubagentProfileEnabled(role())}
              onChange={(on) => props.patch({ enabled: on })}
            />
          </PropertyRow>
          <FieldRow
            label={t('subagentsPage.name.label')}
            description={t('subagentsPage.name.info')}
            settingId="subagents.role.name"
            glyph={Pencil}
            value={role().name}
            validate={(value) =>
              value === '' || value.length > 80 ? t('settingsShared.nameError') : undefined
            }
            onSave={(name) => props.patch({ name })}
          />
          <LooksRow
            icon={defaultIcon(role())}
            color={defaultColor(role())}
            onChange={(change) => props.patch(change)}
          />
          <PropertyRow
            label={t('subagentsPage.description.label')}
            description={t('subagentsPage.description.info')}
            settingId="subagents.role.description"
            leading={rowIcon(QuoteChat)}
          >
            {null}
          </PropertyRow>
          <div class="ura-set-repo-body ura-subagent-desc-textarea">
            <Textarea
              label={t('subagentsPage.description.label')}
              hideLabel
              placeholder={t('subagentsPage.description.placeholder')}
              maxLength={SUBAGENT_MAX_DESCRIPTION_CHARS}
              showCountFrom={200}
              value={role().role}
              onInput={(value) => props.patch({ role: value })}
            />
          </div>
        </Section>

        <Section id="model" title={t('subagentsPage.model.title')}>
          <PropertyRow
            label={t('subagentsPage.model.label')}
            description={t(
              sameModel() ? 'subagentsPage.model.sameInfo' : 'subagentsPage.model.ownInfo',
            )}
            settingId="subagents.role.model"
            leading={rowIcon(Cpu)}
          >
            <SegmentedControl<'chat' | 'own'>
              ariaLabel={t('subagentsPage.model.label')}
              value={sameModel() ? 'chat' : 'own'}
              options={[
                { value: 'chat', label: t('subagentsPage.model.same') },
                { value: 'own', label: t('subagentsPage.model.choose') },
              ]}
              onChange={(mode) => {
                if (mode === 'chat') {
                  props.patch({
                    harnessId: SUBAGENT_INHERIT_HARNESS_ID,
                    providerId: 'default',
                    modelId: 'default',
                  });
                } else {
                  const first = firstHarnessModel(source);
                  if (!first) return;
                  props.patch(
                    patchOfModel({
                      harnessId: role().harnessId,
                      providerId: role().providerId === 'default' ? null : role().providerId,
                      modelId: role().modelId === 'default' ? null : role().modelId,
                      effort: role().reasoningEffort,
                    }),
                  );
                  if (isSubagentInheritHarnessId(role().harnessId)) {
                    props.patch(patchOfModel(first));
                  }
                }
              }}
            />
          </PropertyRow>
          <Collapse open={!sameModel()} fade class="ura-set-allo-options">
            <PropertyRow
              label={t('subagentsPage.model.pick.label')}
              description={t('subagentsPage.model.pick.info')}
              settingId="subagents.role.model.pick"
            >
              <HarnessModelField
                value={sameModel() ? firstHarnessModel(source) : modelChoiceOf(role())}
                onChange={(choice) => props.patch(patchOfModel(choice))}
              />
            </PropertyRow>
          </Collapse>
          <PropertyRow
            label={t('subagentsPage.backups.label')}
            description={t(
              (role().fallbackModels?.length ?? 0) >= SUBAGENT_MAX_FALLBACK_MODELS
                ? 'subagentsPage.backups.maxInfo'
                : 'subagentsPage.backups.info',
              { max: SUBAGENT_MAX_FALLBACK_MODELS },
            )}
            settingId="subagents.role.backups"
            leading={rowIcon(Layers)}
          >
            <Button
              variant="secondary"
              disabled={(role().fallbackModels?.length ?? 0) >= SUBAGENT_MAX_FALLBACK_MODELS}
              leadingIcon={<Plus class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
              onClick={() => addBackup()}
            >
              {t('subagentsPage.backups.add')}
            </Button>
          </PropertyRow>
          <Show when={(role().fallbackModels?.length ?? 0) > 0}>
            <div class="ura-set-repo-body">
              <For each={role().fallbackModels ?? []}>
                {(backup, index) => (
                  <div class="ura-subagent-fallback-row">
                    <div class="flex-1 min-w-0">
                      <HarnessModelField
                        surface="row"
                        value={refChoice(backup)}
                        onChange={(choice) =>
                          setBackup(index(), {
                            harnessId: choice.harnessId,
                            providerId: choice.providerId ?? 'default',
                            modelId: choice.modelId ?? 'default',
                            reasoningEffort: choice.effort,
                          })
                        }
                      />
                    </div>
                    <IconButton
                      size="sm"
                      ariaLabel={t('subagentsPage.backups.remove', { index: index() + 1 })}
                      dataTooltip={t('subagentsPage.hooks.removeTip')}
                      icon={<X class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
                      onClick={() => {
                        const models = [...(role().fallbackModels ?? [])];
                        models.splice(index(), 1);
                        props.patch({ fallbackModels: models });
                      }}
                    />
                  </div>
                )}
              </For>
            </div>
          </Show>
        </Section>

        <Section id="work" title={t('subagentsPage.work.title')}>
          <PropertyRow
            label={t('subagentsPage.workspace.label')}
            description={t(workspace().infoKey)}
            settingId="subagents.role.workspace"
            leading={rowIcon(FolderTree)}
          >
            <Select<SubagentWorkspaceMode>
              label={t('subagentsPage.workspace.label')}
              hideLabel
              value={role().workspaceMode}
              options={WORKSPACES.map((entry) => ({
                value: entry.value,
                label: t(entry.labelKey),
              }))}
              onChange={(workspaceMode) => props.patch({ workspaceMode })}
            />
          </PropertyRow>
          <PropertyRow
            label={t('subagentsPage.maxTurns.label')}
            description={t('subagentsPage.maxTurns.info')}
            settingId="subagents.role.maxTurns"
            leading={rowIcon(RefreshCw)}
          >
            <NumberStepper
              ariaLabel={t('subagentsPage.maxTurns.label')}
              value={role().maxTurns}
              min={1}
              max={100}
              onChange={(maxTurns) => props.patch({ maxTurns })}
            />
          </PropertyRow>
          <PropertyRow
            label={t('subagentsPage.instructions.label')}
            description={t('subagentsPage.instructions.info')}
            settingId="subagents.role.instructions"
            leading={rowIcon(FileText)}
          >
            {null}
          </PropertyRow>
          <div class="ura-set-repo-body">
            <Textarea
              label={t('subagentsPage.instructions.label')}
              hideLabel
              mono
              spellcheck={false}
              placeholder={t('subagentsPage.instructions.placeholder')}
              maxLength={SUBAGENT_MAX_INSTRUCTIONS_CHARS}
              showCountFrom={SUBAGENT_MAX_INSTRUCTIONS_CHARS - 1000}
              value={role().instructions ?? ''}
              onInput={(instructions) =>
                props.patch({ instructions: instructions.trim() === '' ? undefined : instructions })
              }
            />
          </div>
        </Section>

        <RoleTools profile={role()} patch={props.patch} />

        <HooksSection profile={role()} patch={props.patch} />

        <Show when={props.errorKey()}>
          {(key) => (
            <p class="ura-set-error-text" role="status">
              {t(key())}
            </p>
          )}
        </Show>

        <Show
          when={builtin()}
          fallback={
            <ResetSection
              id="subagents.role"
              label={t('subagentsPage.delete.label')}
              description={t('subagentsPage.delete.description')}
              action="delete"
              ariaLabel={t('subagentsPage.delete.aria', { name: role().name })}
              onConfirm={() => props.onDelete()}
            />
          }
        >
          <ResetSection
            id="subagents.role"
            label={t('subagentsPage.reset.label')}
            description={t('subagentsPage.reset.description')}
            ariaLabel={t('subagentsPage.reset.aria', { name: role().name })}
            onConfirm={() => props.onReset()}
          />
        </Show>
      </div>
    </div>
  );
}

function LooksRow(props: {
  readonly icon: SubagentIconId;
  readonly color: SubagentColorId;
  readonly onChange: (change: Pick<SubagentProfile, 'icon' | 'color'>) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [open, setOpen] = createSignal(false);
  const [anchor, setAnchor] = createSignal<HTMLButtonElement>();
  return (
    <PropertyRow
      label={t('subagentsPage.looks.label')}
      description={t('subagentsPage.looks.info')}
      settingId="subagents.role.looks"
      leading={rowIcon(Palette)}
    >
      <button
        ref={setAnchor}
        type="button"
        class="ura-subagent-appearance-field-btn"
        aria-label={t('subagentsPage.looks.label')}
        aria-haspopup="dialog"
        aria-expanded={open() ? 'true' : 'false'}
        onClick={() => setOpen(!open())}
      >
        <RoleTile icon={props.icon} color={props.color} />
        <span class="ura-subagent-appearance-color-name">{props.color}</span>
        <ChevronDown
          class="ura-cmp-field-chevron stroke-icon"
          data-open={open() ? 'true' : undefined}
          aria-hidden="true"
        />
      </button>
      <GlassPopover
        open={open()}
        onClose={() => setOpen(false)}
        anchorEl={anchor}
        placement="down"
        align="end"
        role="dialog"
        ariaLabel={t('subagentsPage.looks.label')}
        class="ura-subagent-appearance-pop"
      >
        <div class="ura-subagent-appearance-body">
          <fieldset
            class="ura-subagent-swatch-row border-0 p-0 m-0"
            aria-label={t('subagentsPage.looks.color')}
          >
            <For each={SUBAGENT_COLOR_IDS}>
              {(color) => (
                <button
                  type="button"
                  class="ura-role-tint ura-subagent-swatch"
                  aria-label={color}
                  aria-pressed={props.color === color ? 'true' : 'false'}
                  data-role-color={color}
                  onClick={() => props.onChange({ icon: props.icon, color })}
                />
              )}
            </For>
          </fieldset>
          <fieldset
            class="ura-subagent-icon-grid border-0 p-0 m-0"
            aria-label={t('subagentsPage.looks.icon')}
          >
            <For each={SUBAGENT_ICON_IDS}>
              {(icon) => {
                const Glyph = ROLE_GLYPHS[icon];
                return (
                  <button
                    type="button"
                    class="ura-role-tint ura-subagent-icon-choice"
                    aria-label={icon}
                    aria-pressed={props.icon === icon ? 'true' : 'false'}
                    data-role-color={props.color}
                    onClick={() => props.onChange({ icon, color: props.color })}
                  >
                    <Glyph class="stroke-icon w-4 h-4" aria-hidden="true" />
                  </button>
                );
              }}
            </For>
          </fieldset>
        </div>
      </GlassPopover>
    </PropertyRow>
  );
}

function RoleTools(props: {
  readonly profile: SubagentProfile;
  readonly patch: (change: Patch) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const readOnly = (): boolean => props.profile.workspaceMode === 'read_only';
  const policies = (): Record<string, SubagentToolPolicy> => ({ ...props.profile.toolPolicies });
  const rest = createMemo(() => restPolicyOf(policies()));
  const rules = createMemo(() => {
    const map = policies();
    const base = rest();
    return Object.keys(map).filter((id) => {
      const policy = map[id] ?? 'inherit';
      if (CANONICAL.has(id)) return policy !== base;
      return policy !== base || !CANONICAL.has(id);
    });
  });
  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal('');
  const [anchor, setAnchor] = createSignal<HTMLButtonElement>();
  const [field, setField] = createSignal<HTMLInputElement>();
  createEffect(
    () => open(),
    (isOpen) => {
      if (!isOpen) return;
      requestAnimationFrame(() => field()?.focus({ preventScroll: true }));
    },
  );
  const blocked = (id: string): boolean => readOnly() && CHANGING.has(id);
  const known = (id: string): ToolInfo | undefined => TOOL_BY_ID.get(id);
  const labelOf = (id: string): string => {
    if (known(id)) return t(`subagentsPage.tool.${id}` as CatalogKey);
    return id;
  };
  const setRule = (id: string, policy: SubagentToolPolicy): void => {
    const next = policies();
    next[id] = policy;
    props.patch({ toolPolicies: next });
  };
  const removeRule = (id: string): void => {
    const next = policies();
    if (CANONICAL.has(id)) {
      if (rest() === 'inherit') delete next[id];
      else next[id] = rest();
    } else {
      delete next[id];
    }
    props.patch({ toolPolicies: next });
  };
  const setRest = (policy: SubagentToolPolicy): void => {
    const next = policies();
    for (const id of USAGII_CANONICAL_TOOL_IDS) {
      if (policy === 'inherit') delete next[id];
      else next[id] = policy;
    }
    props.patch({ toolPolicies: next });
  };
  const add = (id: string): void => {
    let policy: SubagentToolPolicy;
    if (rest() === 'allow') policy = 'deny';
    else if (rest() === 'inherit')
      policy = TOOL_BY_ID.get(id)?.group === 'reading' ? 'allow' : 'ask';
    else policy = 'allow';
    setRule(id, policy);
    setOpen(false);
    setQuery('');
  };
  const choices = createMemo(() => {
    const needle = query().trim().toLowerCase();
    const existing = new Set(rules());
    return TOOL_INFO.filter(
      (entry) =>
        !existing.has(entry.id) &&
        !blocked(entry.id) &&
        (needle === '' ||
          entry.id.includes(needle) ||
          t(`subagentsPage.tool.${entry.id}` as CatalogKey)
            .toLowerCase()
            .includes(needle)),
    );
  });
  const custom = createMemo(() => {
    const name = query().trim();
    return /^[\w.:*/~-]+$/.test(name) && !TOOL_BY_ID.has(name) && !rules().includes(name)
      ? name
      : '';
  });
  const restInfo = (): string => t(`subagentsPage.tools.rest.${rest()}.info` as CatalogKey);
  return (
    <section id={sectionId('tools')} class="ura-set-section" aria-labelledby="ura-set-h-role-tools">
      <div class="ura-set-section-head">
        <h3 id="ura-set-h-role-tools" class="ura-set-section-title">
          {t('subagentsPage.tools.title')}
        </h3>
        <p class="ura-set-section-note">{t('subagentsPage.tools.note')}</p>
      </div>
      <PropertyGroup label={t('subagentsPage.tools.title')}>
        <PropertyRow
          label={t('subagentsPage.tools.rest.label')}
          description={`${restInfo()}${
            readOnly() && rest() !== 'deny' ? t('subagentsPage.tools.readOnlyNote') : ''
          }`}
          settingId="subagents.role.tools.rest"
          leading={rowIcon(Wrench)}
        >
          <span class="ura-set-tool-policy" data-lone={rules().length > 0 ? 'true' : undefined}>
            <Select<SubagentToolPolicy>
              label={t('subagentsPage.tools.restAria')}
              hideLabel
              value={rest()}
              options={POLICIES.map((entry) => ({ value: entry.value, label: t(entry.labelKey) }))}
              onChange={(policy) => setRest(policy)}
            />
          </span>
        </PropertyRow>
        <For each={rules()}>
          {(id) => {
            const label = (): string => labelOf(id);
            const isBlocked = (): boolean => blocked(id);
            return (
              <PropertyRow
                label={label()}
                description={
                  isBlocked() ? (
                    t('subagentsPage.tools.blockedNote')
                  ) : known(id) ? (
                    <code>{id}</code>
                  ) : (
                    t('subagentsPage.tools.customNote')
                  )
                }
                leading={rowIcon(known(id)?.glyph ?? Wrench)}
              >
                <span class="ura-set-tool-policy">
                  <Select<SubagentToolPolicy>
                    label={label()}
                    hideLabel
                    value={isBlocked() ? 'deny' : (policies()[id] ?? 'inherit')}
                    disabled={isBlocked()}
                    options={POLICIES.map((entry) => ({
                      value: entry.value,
                      label: t(entry.labelKey),
                    }))}
                    onChange={(policy) => setRule(id, policy)}
                  />
                </span>
                <IconButton
                  ariaLabel={t('subagentsPage.tools.remove', { name: label() })}
                  dataTooltip={t('subagentsPage.tools.removeTip')}
                  icon={<X class="stroke-icon w-4 h-4" aria-hidden="true" />}
                  onClick={() => removeRule(id)}
                />
              </PropertyRow>
            );
          }}
        </For>
        <DashedAddButton
          ref={setAnchor}
          label={t('subagentsPage.tools.add')}
          empty={rules().length === 0}
          emptyTitle={t('subagentsPage.tools.empty')}
          emptyDescription={t('subagentsPage.tools.emptyInfo')}
          onClick={() => {
            setQuery('');
            setOpen(!open());
          }}
        />
      </PropertyGroup>
      <GlassPopover
        open={open()}
        onClose={() => setOpen(false)}
        anchorEl={anchor}
        placement="up"
        align="start"
        role="dialog"
        ariaLabel={t('subagentsPage.tools.menuTitle')}
        class="ura-set-tool-menu"
      >
        <div class="ura-select-search">
          <Search class="ura-select-search-icon stroke-icon" aria-hidden="true" />
          <input
            ref={setField}
            type="search"
            class="ura-select-search-input"
            placeholder={t('subagentsPage.tools.search')}
            aria-label={t('subagentsPage.tools.search')}
            role="combobox"
            aria-expanded="true"
            aria-controls="ura-set-tool-menu-list"
            autocomplete="off"
            spellcheck={false}
            value={query()}
            onInput={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              const first = choices()[0];
              if (event.key === 'Enter' && first) {
                event.preventDefault();
                add(first.id);
              }
            }}
          />
        </div>
        <div
          id="ura-set-tool-menu-list"
          role="listbox"
          aria-label={t('subagentsPage.tools.listLabel')}
          class="ura-select-search-list scrollbar-ura smart-scroll"
        >
          <For each={choices()}>
            {(entry) => (
              <button
                type="button"
                role="option"
                class="ura-set-tool-option"
                aria-selected="false"
                onClick={() => add(entry.id)}
              >
                <entry.glyph class="stroke-icon w-4 h-4" aria-hidden="true" />
                <span class="ura-set-tool-option-name">
                  {t(`subagentsPage.tool.${entry.id}` as CatalogKey)}
                </span>
              </button>
            )}
          </For>
          <Show when={custom()}>
            {(name) => (
              <>
                <span class="ura-set-tool-menu-label" aria-hidden="true">
                  {t('subagentsPage.tools.unknownGroup')}
                </span>
                <button
                  type="button"
                  role="option"
                  class="ura-set-tool-option"
                  aria-selected="false"
                  onClick={() => add(name())}
                >
                  <Wrench class="stroke-icon w-4 h-4" aria-hidden="true" />
                  <span class="ura-set-tool-option-name">
                    <code>{name()}</code>
                  </span>
                </button>
              </>
            )}
          </Show>
          <Show when={choices().length === 0 && !custom()}>
            <p class="ura-set-tool-menu-empty">
              {rules().includes(query().trim())
                ? t('subagentsPage.tools.already')
                : t('subagentsPage.tools.noMatch')}
            </p>
          </Show>
        </div>
        <Show when={query().trim() === ''}>
          <p class="ura-set-tool-menu-hint">{t('subagentsPage.tools.hint')}</p>
        </Show>
      </GlassPopover>
    </section>
  );
}

const newHook = (): AgentHookRule => ({
  event: 'onFileMutated',
  action: 'command',
  matcher: '',
  command: '',
  timeoutMs: AGENT_HOOK_DEFAULT_TIMEOUT_MS,
});

function HooksSection(props: {
  readonly profile: SubagentProfile;
  readonly patch: (change: Patch) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const hooks = (): readonly AgentHookRule[] => props.profile.hooks ?? [];
  const [form, setForm] = createSignal<{
    readonly index: number | null;
    readonly rule: AgentHookRule;
    readonly key: number;
  }>();
  let seq = 0;
  const openForm = (rule: AgentHookRule, index: number | null): void => {
    seq += 1;
    setForm({ rule, index, key: seq });
  };
  const full = (): boolean => hooks().length >= AGENT_HOOK_MAX_RULES;
  const save = (index: number | null, rule: AgentHookRule): void => {
    const next = [...hooks()];
    if (index === null) next.push(rule);
    else next[index] = rule;
    props.patch({ hooks: next });
    setForm(undefined);
  };
  const remove = (index: number): void => {
    const next = [...hooks()];
    next.splice(index, 1);
    props.patch({ hooks: next.length > 0 ? next : undefined });
    if (form()?.index === index) setForm(undefined);
  };
  const actionKey = (action: AgentHookAction): CatalogKey =>
    `subagentsPage.hook.action.${action}` as CatalogKey;
  return (
    <section id={sectionId('hooks')} class="ura-set-section" aria-labelledby="ura-set-h-role-hooks">
      <div class="ura-set-section-head">
        <h3 id="ura-set-h-role-hooks" class="ura-set-section-title">
          {t('subagentsPage.hooks.title')}
        </h3>
        <p class="ura-set-section-note">{t('subagentsPage.hooks.note')}</p>
      </div>
      <Show when={hooks().length > 0 || form() === undefined}>
        <PropertyGroup label={t('subagentsPage.hooks.title')}>
          <For each={hooks()}>
            {(hook, index) => (
              <PropertyRow
                label={t(`subagentsPage.hook.event.${hook.event}` as CatalogKey)}
                description={
                  <span class="ura-set-status-line">
                    <span>{t(actionKey(hook.action))}</span>
                    <Show when={hook.action !== 'block' && hook.command}>
                      <code>{hook.command}</code>
                    </Show>
                    <Show when={hook.matcher}>
                      {(matcher) => (
                        <span>{t('subagentsPage.hooks.onlyFor', { matcher: matcher() })}</span>
                      )}
                    </Show>
                  </span>
                }
                leading={rowIcon(
                  hook.action === 'block' ? X : hook.action === 'auto-fix' ? Wrench : ListChecks,
                )}
              >
                <IconButton
                  ariaLabel={t('subagentsPage.hooks.editAria')}
                  dataTooltip={t('subagentsPage.hooks.editTip')}
                  icon={<Pencil class="stroke-icon w-4 h-4" aria-hidden="true" />}
                  onClick={() => openForm({ ...hook }, index())}
                />
                <IconButton
                  ariaLabel={t('subagentsPage.hooks.removeAria')}
                  dataTooltip={t('subagentsPage.hooks.removeTip')}
                  icon={<X class="stroke-icon w-4 h-4" aria-hidden="true" />}
                  onClick={() => remove(index())}
                />
              </PropertyRow>
            )}
          </For>
          <DashedAddButton
            label={t('subagentsPage.hooks.add')}
            empty={hooks().length === 0}
            emptyTitle={t('subagentsPage.hooks.empty')}
            emptyDescription={t('subagentsPage.hooks.emptyInfo')}
            hidden={form() !== undefined || full()}
            onClick={() => openForm(newHook(), null)}
          />
        </PropertyGroup>
      </Show>
      <Show when={form()} keyed>
        {(state) => (
          <HookForm
            rule={state.rule}
            isNew={state.index === null}
            onCancel={() => setForm(undefined)}
            onSave={(rule) => save(state.index, rule)}
          />
        )}
      </Show>
    </section>
  );
}

function HookForm(props: {
  readonly rule: AgentHookRule;
  readonly isNew: boolean;
  readonly onCancel: () => void;
  readonly onSave: (rule: AgentHookRule) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [event, setEvent] = createSignal<AgentHookEvent>(props.rule.event);
  const [action, setAction] = createSignal<AgentHookAction>(props.rule.action);
  const [matcher, setMatcher] = createSignal(props.rule.matcher ?? '');
  const [command, setCommand] = createSignal(props.rule.command ?? '');
  const [seconds, setSeconds] = createSignal(
    Math.max(1, Math.round((props.rule.timeoutMs ?? AGENT_HOOK_DEFAULT_TIMEOUT_MS) / 1000)),
  );
  const [tried, setTried] = createSignal(false);
  const needsCommand = (): boolean => action() !== 'block';
  const missing = (): boolean => needsCommand() && command().trim() === '';
  const actionInfo = (): string => t(`subagentsPage.hook.action.${action()}.info` as CatalogKey);
  return (
    <div class="ura-set-hook-form ura-set-page-in">
      <PropertyGroup
        label={props.isNew ? t('subagentsPage.hook.new') : t('subagentsPage.hook.edit')}
      >
        <PropertyRow
          label={t('subagentsPage.hook.when')}
          description={t('subagentsPage.hook.when.info')}
          leading={rowIcon(Zap)}
        >
          <Select<AgentHookEvent>
            label={t('subagentsPage.hook.when')}
            hideLabel
            value={event()}
            options={HOOK_EVENTS.map((value) => ({
              value,
              label: t(`subagentsPage.hook.event.${value}` as CatalogKey),
            }))}
            onChange={(next) => setEvent(next)}
          />
        </PropertyRow>
        <Show when={event() !== 'onTurnCompleted'}>
          <FieldRow
            label={t('subagentsPage.hook.matcher.label')}
            description={t(
              event() === 'onFileMutated'
                ? 'subagentsPage.hook.matcher.fileInfo'
                : 'subagentsPage.hook.matcher.toolInfo',
            )}
            settingId="subagents.hook.matcher"
            glyph={Filter}
            monospace
            value={untrack(matcher)}
            placeholder={t(
              event() === 'onFileMutated'
                ? 'subagentsPage.hook.matcher.placeholderFile'
                : 'subagentsPage.hook.matcher.placeholderTool',
            )}
            onSave={() => undefined}
            onDraft={setMatcher}
          />
        </Show>
        <PropertyRow
          label={t('subagentsPage.hook.do')}
          description={actionInfo()}
          leading={rowIcon(Wrench)}
        >
          <SegmentedControl<AgentHookAction>
            ariaLabel={t('subagentsPage.hook.do')}
            value={action()}
            options={HOOK_ACTIONS.map((value) => ({
              value,
              label: t(`subagentsPage.hook.action.${value}` as CatalogKey),
            }))}
            onChange={(next) => setAction(next)}
          />
        </PropertyRow>
        <Show when={needsCommand()}>
          <FieldRow
            label={t('subagentsPage.hook.command.label')}
            description={t('subagentsPage.hook.command.info')}
            settingId="subagents.hook.command"
            glyph={Terminal}
            monospace
            value={untrack(command)}
            placeholder={t('subagentsPage.hook.command.placeholder')}
            error={tried() && missing() ? t('subagentsPage.hook.command.missing') : undefined}
            onSave={() => undefined}
            onDraft={setCommand}
          />
          <PropertyRow
            label={t('subagentsPage.hook.timeout.label')}
            description={t('subagentsPage.hook.timeout.info')}
            leading={rowIcon(Clock)}
          >
            <NumberStepper
              ariaLabel={t('subagentsPage.hook.timeout.label')}
              value={seconds()}
              min={1}
              max={600}
              step={5}
              unit={t('subagentsPage.hook.timeout.unit')}
              onChange={(next) => setSeconds(next)}
            />
          </PropertyRow>
        </Show>
      </PropertyGroup>
      <div class="ura-set-hook-actions">
        <Button variant="ghost" onClick={() => props.onCancel()}>
          {t('subagentsPage.cancel')}
        </Button>
        <Button
          variant="primary"
          onClick={() => {
            setTried(true);
            if (missing()) return;
            const rule: AgentHookRule = {
              event: event(),
              action: action(),
              timeoutMs: seconds() * 1000,
              ...(event() !== 'onTurnCompleted' && matcher().trim() !== ''
                ? { matcher: matcher().trim() }
                : {}),
              ...(needsCommand() ? { command: command().trim() } : {}),
            };
            props.onSave(rule);
          }}
        >
          {props.isNew ? t('subagentsPage.hooks.add') : t('subagentsPage.save')}
        </Button>
      </div>
    </div>
  );
}
