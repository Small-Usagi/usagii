import type { I18nInstance } from '../../../i18n/catalog';
import type { SettingsSearchEntry } from '../../../registries';

/** What the Settings search finds on the Project page. */
export function projectSettingsEntries(i18n: I18nInstance): readonly SettingsSearchEntry[] {
  return [
    { id: 'project.model', label: i18n.t('projectPage.model.label') },
    { id: 'project.looks', label: i18n.t('subagentsPage.looks.label') },
    { id: 'project.permission', label: i18n.t('projectPage.permission.label') },
    {
      id: 'project.rules',
      label: i18n.t('projectPage.rules.label'),
      keywords: [i18n.t('projectPage.tab.rules'), 'rules'],
    },
    {
      id: 'project.env',
      label: i18n.t('projectPage.env.label'),
      keywords: ['env', 'dotenv', 'secret'],
    },
    { id: 'project.sendMode', label: i18n.t('projectPage.sendMode.label') },
    { id: 'project.visualResponses', label: i18n.t('projectPage.visualResponses.label') },
    { id: 'project.notifications', label: i18n.t('projectPage.notifications.label') },
    { id: 'project.subagents', label: i18n.t('projectPage.subagents.label') },
    { id: 'project.homepage', label: i18n.t('browserPage.homepage.label') },
    { id: 'project.screenSize', label: i18n.t('browserPage.screenSize.label') },
    { id: 'project.computer', label: i18n.t('projectPage.computer.title') },
    {
      id: 'project.autoVerify.command',
      label: i18n.t('projectPage.command.label'),
      keywords: ['tsc', 'bun test', 'lint', 'verify'],
    },
    {
      id: 'project.autoVerify',
      label: i18n.t('projectPage.checks.label'),
      keywords: ['verify', 'check', 'test'],
    },
    {
      id: 'project.autoVerify.maxRetries',
      label: i18n.t('projectPage.attempts.label'),
      keywords: ['retry', 'self-heal'],
    },
    { id: 'project.autoVerify.timeout', label: i18n.t('projectPage.timeout.label') },
    { id: 'project.reset', label: i18n.t('projectPage.reset.label') },
  ];
}
