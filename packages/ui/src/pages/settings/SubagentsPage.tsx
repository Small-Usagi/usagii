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
  type HarnessModelChoice,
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
  type SubagentWorkspaceMode,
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
import { HarnessLogo } from '../../lib/HarnessLogo';
import type { SubagentSettingsStore } from '../../lib/subagent-settings';
import { isBuiltInSubagentProfileId } from '../../lib/subagent-settings';
import { IconButton, NumberStepper } from '../../primitives/controls';
import { DashedAddButton } from '../../primitives/controls/DashedAddButton';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import {
  Bot,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  FileText,
  Filter,
  FolderOpen,
  FolderTree,
  Layers,
  ListChecks,
  Lock,
  Palette,
  Pencil,
  Plus,
  Power,
  QuoteChat,
  RefreshCw,
  Terminal,
  Wrench,
  X,
  Zap,
} from '../../primitives/icon';
import { Collapse } from '../../primitives/motion';
import { GlassPopover } from '../../primitives/overlay/GlassPopover';
import { ReorderList } from '../../primitives/reorder';
import { SectionTabs } from '../../primitives/tabs';
import {
  firstHarnessModel,
  HarnessModelField,
  harnessModelLabel,
  useHarnessModels,
} from './shared/HarnessModelField';
import { useSubpage } from './shared/ItemList';
import { ROLE_GLYPHS, RoleTile, roleColor, roleIcon } from './shared/RoleTile';
import { FieldRow, ResetSection, rowIcon } from './shared/SettingsRows';
import { ImportRolesPage, MAX_ROLES, type RepoRoles } from './subagents/ImportRolesPage';
import { RoleTools } from './subagents/RoleTools';

type Translate = ReturnType<typeof usePrimitiveTranslate>;
type Patch = Parameters<SubagentSettingsStore['updateProfile']>[1];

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

const HOOK_EVENTS: readonly AgentHookEvent[] = [
  'onBeforeToolCall',
  'onFileMutated',
  'onTurnCompleted',
];
const HOOK_ACTIONS: readonly AgentHookAction[] = ['command', 'auto-fix', 'block'];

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

interface BackupRow {
  readonly key: string;
  readonly text: string;
  readonly model: SubagentModelRef;
}

const refOfModel = (choice: HarnessModelChoice): SubagentModelRef => ({
  harnessId: choice.harnessId,
  providerId: choice.providerId ?? 'default',
  modelId: choice.modelId ?? 'default',
  reasoningEffort: choice.effort,
});

const backupChoice = (row: BackupRow | undefined): HarnessModelChoice | null =>
  row
    ? {
        harnessId: row.model.harnessId,
        providerId: row.model.providerId === 'default' ? null : row.model.providerId,
        modelId: row.model.modelId === 'default' ? null : row.model.modelId,
        effort: row.model.reasoningEffort ?? 'default',
      }
    : null;

export interface SubagentsPageProps {
  readonly store: SubagentSettingsStore;
  /** Missing when the engine can't look for roles in the repo. */
  readonly repo?: RepoRoles;
}

/** Settings → Subagents. */
export function SubagentsPage(props: SubagentsPageProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const store = props.store;
  const settings = () => store.settings();
  const [openId, setOpenId] = createSignal<string>();
  const [importing, setImporting] = createSignal(false);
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
    setImporting(false);
    setActionError(null);
  };

  useSubpage(
    () => {
      const profile = open();
      if (!profile)
        return importing()
          ? {
              title: t('subagentsPage.import.label'),
              description: t('subagentsPage.import.subtitle'),
            }
          : null;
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
        <Show
          when={importing() && props.repo}
          fallback={
            <RoleList
              store={store}
              settings={settings}
              errorKey={errorKey}
              onOpen={setOpenId}
              onAdd={addRole}
              onToggle={(id, on) => patch(id, { enabled: on })}
              onImport={props.repo && (() => setImporting(true))}
            />
          }
        >
          {(repo) => <ImportRolesPage repo={repo()} saved={settings().profiles} onDone={back} />}
        </Show>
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
  readonly onImport?: () => void;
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
            leading={rowIcon(FolderOpen)}
          >
            <Button
              variant="secondary"
              ariaLabel={t('subagentsPage.import.aria')}
              trailingIcon={<ChevronRight class="stroke-icon w-4 h-4" aria-hidden="true" />}
              disabled={!props.onImport}
              onClick={() => props.onImport?.()}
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
          <RoleTile icon={roleIcon(props.profile)} color={roleColor(props.profile)} />
          <div class="ura-set-harness-copy">
            <button type="button" class="ura-set-harness-name" onClick={() => props.onOpen()}>
              {props.profile.name}
              <ChevronRight class="stroke-icon w-3 h-3" aria-hidden="true" />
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
  const inherits = () => isSubagentInheritHarnessId(props.profile.harnessId);
  const label = () =>
    inherits() ? props.same : harnessModelLabel(source, modelChoiceOf(props.profile));
  return (
    <span class="ura-set-role-model">
      <Show
        when={label()}
        fallback={<span class="ura-set-error-text">{t('subagentsPage.role.modelGone')}</span>}
      >
        {(text) => (
          <>
            <Show when={!inherits()}>
              <HarnessLogo harnessId={props.profile.harnessId} compact />
            </Show>
            {text()}
          </>
        )}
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

  const backups = (): readonly SubagentModelRef[] => role().fallbackModels ?? [];
  const setBackups = (models: readonly SubagentModelRef[]): void =>
    props.patch({ fallbackModels: [...models] });
  const addBackup = (): void => {
    const first = firstHarnessModel(source);
    if (first) setBackups([...backups(), refOfModel(first)]);
  };
  let nextKey = 0;
  /** Backups have no id of their own, so each keeps a key while it moves or changes. */
  const backupRows = createMemo<readonly BackupRow[]>((before = []) => {
    const left = [...before];
    const take = (match: (row: BackupRow) => boolean) => {
      const at = left.findIndex(match);
      return at < 0 ? undefined : left.splice(at, 1)[0]?.key;
    };
    const rows = backups().map((model) => {
      const text = JSON.stringify(model);
      return { text, model, key: take((row) => row.text === text) };
    });
    return rows.map((row, index) => ({
      text: row.text,
      model: row.model,
      key: row.key ?? take((old) => old === before[index]) ?? `backup-${nextKey++}`,
    }));
  });
  const backupAt = (key: string) => backupRows().findIndex((row) => row.key === key);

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
            icon={roleIcon(role())}
            color={roleColor(role())}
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
              !sameModel()
                ? 'subagentsPage.model.ownInfo'
                : firstHarnessModel(source)
                  ? 'subagentsPage.model.sameInfo'
                  : 'subagentsPage.model.noneInfo',
            )}
            settingId="subagents.role.model"
            leading={rowIcon(Cpu)}
          >
            <SegmentedControl<'chat' | 'own'>
              ariaLabel={t('subagentsPage.model.label')}
              value={sameModel() ? 'chat' : 'own'}
              disabled={sameModel() && !firstHarnessModel(source)}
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
                  if (first && sameModel()) props.patch(patchOfModel(first));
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
              backups().length >= SUBAGENT_MAX_FALLBACK_MODELS
                ? 'subagentsPage.backups.maxInfo'
                : 'subagentsPage.backups.info',
              { max: SUBAGENT_MAX_FALLBACK_MODELS },
            )}
            settingId="subagents.role.backups"
            leading={rowIcon(Layers)}
          >
            <Button
              variant="secondary"
              disabled={
                backups().length >= SUBAGENT_MAX_FALLBACK_MODELS || !firstHarnessModel(source)
              }
              leadingIcon={<Plus class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
              onClick={() => addBackup()}
            >
              {t('subagentsPage.backups.add')}
            </Button>
          </PropertyRow>
          <Collapse open={backups().length > 0} fade>
            <div class="ura-set-repo-body">
              <ReorderList<string>
                items={backupRows().map((row) => row.key)}
                getId={(key) => key}
                showMoveButtons={false}
                itemClass="ura-subagent-fallback-row"
                ariaLabel={t('subagentsPage.backups.label')}
                dragHandleLabel={(_key, index) =>
                  t('subagentsPage.backups.move', { index: index + 1 })
                }
                onReorder={(keys) =>
                  setBackups(
                    keys.flatMap((key) => backupRows().find((row) => row.key === key)?.model ?? []),
                  )
                }
                renderItem={(key) => (
                  <div class="flex-1 min-w-0">
                    <HarnessModelField
                      surface="row"
                      value={backupChoice(backupRows()[backupAt(key)])}
                      onChange={(choice) => {
                        const at = backupAt(key);
                        setBackups(
                          backups().map((model, index) =>
                            index === at ? refOfModel(choice) : model,
                          ),
                        );
                      }}
                    />
                  </div>
                )}
                trailing={(key, context) => (
                  <IconButton
                    size="sm"
                    ariaLabel={t('subagentsPage.backups.remove', { index: context.index() + 1 })}
                    dataTooltip={t('subagentsPage.hooks.removeTip')}
                    icon={<X class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
                    onClick={() => {
                      const at = backupAt(key);
                      setBackups(backups().filter((_model, index) => index !== at));
                    }}
                  />
                )}
              />
            </div>
          </Collapse>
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
        <span
          class="ura-role-tint ura-subagent-appearance-preview-tile"
          data-role-color={props.color}
          aria-hidden="true"
        >
          <RoleTile icon={props.icon} color={props.color} />
        </span>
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
                  hook.action === 'block' ? Lock : hook.action === 'auto-fix' ? Wrench : ListChecks,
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
