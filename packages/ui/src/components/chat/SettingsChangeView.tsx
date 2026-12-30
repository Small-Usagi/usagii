/** What an agent wants to change in Usagii's settings, inside an approval card. */
import type { JSX } from '@solidjs/web';
import type { AgentSettingsArea, SettingsChange, SettingsChangeRow } from '@usagii/shared';
import { Show } from 'solid-js';
import { EN_CATALOG } from '../../i18n/locales/en';
import type { CatalogKey } from '../../i18n/types';
import { ChangeList } from '../../primitives/display/ChangeList';
import { usePrimitiveTranslate } from '../../primitives/shared';

type Translate = ReturnType<typeof usePrimitiveTranslate>;

const AREA_LABELS: Readonly<Record<AgentSettingsArea, CatalogKey>> = {
  appearance: 'shell.view.appearance',
  notifications: 'notifications.title',
  browser: 'shell.view.browser',
  agents: 'agents.title',
  subagents: 'shell.settings.subagents',
  project: 'shell.settings.project',
  skills: 'skills.title',
  updates: 'updates.title',
  backup: 'backups.title',
  computer: 'computer.title',
  mcp: 'mcp.title',
  plugins: 'plugins.title',
};

/** Fields whose text in Settings is not `<page>.<field>.label`. */
const FIELD_LABELS: Readonly<Record<string, CatalogKey>> = {
  'appearance.codeLightSlot': 'settingsChange.codeLight',
  'appearance.codeDarkSlot': 'settingsChange.codeDark',
  'appearance.alloRoundness': 'appearance.allo.roundness.label',
  'appearance.alloStylisticSets': 'settingsChange.letters',
  'appearance.locale': 'appearance.language.label',
  'agents.defaultId': 'agents.default.label',
  'agents.on': 'agents.enabled.label',
  'agents.description': 'agents.about.label',
  'agents.icon': 'settingsChange.icon',
  'agents.color': 'settingsChange.color',
  'agents.readOnly': 'settingsChange.readOnly',
  'agents.blockedRoles': 'settingsChange.blockedRoles',
  'agents.toolPolicies': 'subagents.settings.tools.groupHeading',
  'subagents.enableSubagents': 'subagents.settings.enabled.label',
  'subagents.maxConcurrency': 'subagents.settings.maxConcurrency.label',
  'subagents.name': 'subagents.settings.about.nameLabel',
  'subagents.role': 'subagents.settings.about.descriptionLabel',
  'subagents.roleKind': 'settingsChange.roleKind',
  'subagents.modelTier': 'settingsChange.modelTier',
  'subagents.sandboxPolicy': 'agents.access.label',
  'subagents.approvalMode': 'projectPage.permission.label',
  'subagents.harnessId': 'subagents.settings.harnessLock.label',
  'subagents.providerId': 'settingsChange.provider',
  'subagents.modelId': 'subagents.settings.model.label',
  'subagents.reasoningEffort': 'subagents.settings.effort.label',
  'subagents.workspaceMode': 'subagents.settings.workspace.label',
  'subagents.maxTurns': 'subagents.settings.maxSteps.label',
  'subagents.hooks': 'subagents.settings.hooks.heading',
  'subagents.instructions': 'subagents.settings.instructions.label',
  'subagents.sourcePath': 'settingsChange.sourcePath',
  'subagents.fallbackModels': 'subagents.settings.fallbacks.label',
  'subagents.enabled': 'subagents.settings.role.enabled.label',
  'subagents.icon': 'settingsChange.icon',
  'subagents.color': 'settingsChange.color',
  'subagents.toolPolicies': 'subagents.settings.tools.groupHeading',
  'project.agent': 'chat.composer.mode.label',
  'project.agents': 'agents.title',
  'project.homepage': 'browserPage.homepage.label',
  'project.screenSize': 'browserPage.screenSize.label',
  'project.switchReplayMode': 'contextPage.switchMode.label',
  'project.switchBudgetTokens': 'contextPage.switchLimit.label',
  'project.compactLimit': 'contextPage.compactBy.label',
  'project.compactionModel': 'contextPage.summaryModel.label',
  'project.backgroundCompactionEnabled': 'contextPage.autoCompact.label',
  'project.autoSpillToolOutputs': 'contextPage.shortenOutput.label',
  'project.collapsePassingChecks': 'contextPage.collapseChecks.label',
  'project.roles': 'shell.settings.subagents',
  'skills.groups': 'settingsShared.group.label',
  'computer.enabled': 'computer.on.label',
  'computer.apps': 'computer.apps.title',
};
const FIELD_PAGES: Partial<Record<AgentSettingsArea, string>> = {
  browser: 'browserPage',
  project: 'projectPage',
  backup: 'backups',
};

/**
 * Fields with fixed choices, and where Settings names those: `<prefix>.<value>`. Any other text is shown as it is, so
 * nothing an agent writes can read as something else.
 */
const CHOICES: Readonly<Record<string, string>> = {
  'appearance.mode': 'appearance.mode',
  'appearance.reduceMotion': 'appearance.reduceMotion',
  'appearance.interfaceFont': 'appearance.interfaceFont',
  'appearance.interfaceFontWeight': 'appearance.interfaceFontWeight',
  'appearance.timeFormat': 'appearance.timeFormat',
  'appearance.weekStartsOn': 'appearance.weekStartsOn',
  'appearance.chatWidth': 'appearance.chatWidth',
  'appearance.chatDetail': 'appearance.chatDetail',
  'appearance.activeTurnSendMode': 'projectPage.sendMode',
  'notifications.when': 'notifications.when',
  'notifications.content': 'notifications.content',
  'notifications.minSeconds': 'notifications.minSeconds',
  'notifications.lowAt': 'notifications.lowAt',
  'notifications.doneSound': 'notifications.sound',
  'notifications.waitingSound': 'notifications.sound',
  'project.permission': 'chat.composer.permission',
  'project.sendMode': 'projectPage.sendMode',
  'project.switchReplayMode': 'contextPage.switchMode',
  'project.compactionModel': 'contextPage.summaryModel',
  'updates.channel': 'updates.channel',
  'updates.install': 'updates.install',
  'backup.every': 'backups.every',
  'computer.rest': 'computer.rest',
  'subagents.sandboxPolicy': 'chat.composer.permission',
  'subagents.reasoningEffort': 'chat.composer.effort.level',
  'subagents.workspaceMode': 'subagents.settings.workspace',
};
/** Choices whose text has another name than the value. */
const CHOICE_NAMES: Readonly<Record<string, string>> = {
  'project.permission.read_only': 'readOnly',
  'subagents.sandboxPolicy.read-only': 'readOnly',
  'subagents.sandboxPolicy.full-access': 'full',
  'subagents.workspaceMode.read_only': 'readOnly',
};

/** The text a chosen value has in Settings, when it has one. */
export function settingsValueKey(
  area: AgentSettingsArea,
  field: string,
  value: string,
): CatalogKey | undefined {
  const id = `${area}.${field}`;
  const key = `${CHOICES[id]}.${CHOICE_NAMES[`${id}.${value}`] ?? value}`;
  return CHOICES[id] && Object.hasOwn(EN_CATALOG, key) ? (key as CatalogKey) : undefined;
}

/** Switches named by what they switch, so the field itself says nothing more. */
const SWITCH_FIELDS: ReadonlySet<string> = new Set(['enabled', 'projectEnabled']);

/** The text a field has in Settings. */
export const settingsFieldKey = (area: AgentSettingsArea, field: string): CatalogKey =>
  FIELD_LABELS[`${area}.${field}`] ?? (`${FIELD_PAGES[area] ?? area}.${field}.label` as CatalogKey);

function rowLabel(t: Translate, area: AgentSettingsArea, { field, name }: SettingsChangeRow) {
  if (area === 'notifications' && field === 'events') {
    return t(`notifications.${name === 'done' ? 'done' : `events.${name}`}.label` as CatalogKey);
  }
  if (name && SWITCH_FIELDS.has(field)) return name;
  const label = t(settingsFieldKey(area, field));
  return name ? `${label}: ${name}` : label;
}

/** The heading of the card, in place of the title the engine wrote for its log. */
export function settingsChangeTitle(t: Translate, change: SettingsChange): string {
  return t(`settingsChange.title.${change.action}`, {
    name: change.item ?? t(AREA_LABELS[change.area]),
  });
}

/** The part of Settings, when the title names an agent or subagent instead. */
export const settingsChangeTag = (t: Translate, change: SettingsChange): string =>
  change.item === undefined ? '' : t(AREA_LABELS[change.area]);

/**
 * @feature SettingsChangeView
 * @invariants Every value an agent wants to change in Settings, before and after, under the names Settings uses; a
 * warning when it decides what agents may do, and whether it is only for this project.
 * @consumers `ApprovalGateBlock`, `ThinkingBlock`, `SideChatPane`
 */
export function SettingsChangeView(props: { readonly change: SettingsChange }): JSX.Element {
  const t = usePrimitiveTranslate();
  const show = (field: string, value: SettingsChangeRow['before']): string | null => {
    if (value === null) return null;
    if (typeof value === 'boolean') return t(value ? 'settingsShared.on' : 'settingsShared.off');
    const key = settingsValueKey(props.change.area, field, value);
    return key ? t(key) : value;
  };
  return (
    <div class="ura-settings-change">
      <Show when={props.change.rows.length > 0}>
        <ChangeList
          ariaLabel={settingsChangeTitle(t, props.change)}
          emptyLabel={t('settingsChange.nothing')}
          beforeLabel={t('settingsChange.before')}
          afterLabel={t('settingsChange.after')}
          items={props.change.rows.map((row) => ({
            label: rowLabel(t, props.change.area, row),
            before: show(row.field, row.before),
            after: show(row.field, row.after),
          }))}
        />
      </Show>
      <Show when={props.change.project}>
        <p class="ura-settings-change-note">{t('settingsChange.project')}</p>
      </Show>
      <Show when={props.change.rows.some((row) => row.access)}>
        <p class="ura-settings-change-note" data-access="true">
          {t('settingsChange.access')}
        </p>
      </Show>
    </div>
  );
}
