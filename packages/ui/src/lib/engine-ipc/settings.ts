import type { AppearanceSessionIpc } from '../appearance-session';
import { type ContextItemsIpc, createContextItemsIpc } from './context-items';
import type { EngineTransport, PayloadOf } from './transport';

/**
 * Shared skills listing and external project import (`skills.list`, `projects.importExternal`).
 * Future consumers: Settings → Skills view, onboarding import step, `$skill` autocomplete index.
 */
export interface SkillsImportSessionIpc {
  /** Deduplicated skills across user roots, plus `worktreeRoot`'s skill folders when given. */
  listSkills(input?: PayloadOf<'skills.list'>): Promise<PayloadOf<'skills.list.result'>>;
  /** Imports `~/.claude` and `~/.codex` projects and threads into the SQLite registry (idempotent). */
  importExternalProjects(): Promise<PayloadOf<'projects.importExternal.result'>>;
}

export interface ContextSessionIpc {
  getContextSettings(): Promise<PayloadOf<'context.settings'>>;
  updateContextSettings(
    settings: PayloadOf<'context.settings.update'>['settings'],
  ): Promise<PayloadOf<'context.settings'>>;
  getContextStats(): Promise<PayloadOf<'context.stats'>>;
  clearContextCache(namespace?: string): Promise<PayloadOf<'context.stats'>>;
  preflightSwitch(
    input: PayloadOf<'context.switch.preflight'>,
  ): Promise<PayloadOf<'context.switch.preflight.result'>>;
  runCompaction(threadId: string): Promise<PayloadOf<'context.compact.result'>>;
  /** Per-item pruning; left out by an engine without it. */
  readonly items?: ContextItemsIpc;
}

export interface OptionalToolsSessionIpc {
  probeOptionalTool(toolId: string): Promise<PayloadOf<'tools.optional.state'>['tool']>;
  installOptionalTool(toolId: string): Promise<PayloadOf<'tools.optional.state'>['tool']>;
  getGatedBrowserToolSchemas(
    input: PayloadOf<'tools.optional.schemas.get'>,
  ): Promise<PayloadOf<'tools.optional.schemas'>['schemas']>;
}

/** Activity-rail usage meter preferences (`usage.settings.*`, SQLite v27). Preferences only, no quota data. */
export interface UsageSettingsIpc {
  getUsageRailSettings(): Promise<PayloadOf<'usage.settings.result'>>;
  setUsageRailSettings(
    settings: PayloadOf<'usage.settings.set'>['settings'],
  ): Promise<PayloadOf<'usage.settings.result'>>;
}

/** User keybinding overrides (`hotkeys.settings.*`, SQLite v37). Never stored in localStorage. */
export interface HotkeySettingsIpc {
  getHotkeySettings(): Promise<PayloadOf<'hotkeys.settings.result'>>;
  setHotkeySettings(
    settings: PayloadOf<'hotkeys.settings.set'>['settings'],
  ): Promise<PayloadOf<'hotkeys.settings.result'>>;
}

/** Per-project settings (`project.settings.*`, SQLite v34): the `Stop` Auto-Verify gate config. */
export interface ProjectSettingsIpc {
  getProjectSettings(rootPath: string): Promise<PayloadOf<'project.settings.result'>>;
  setProjectSettings(
    rootPath: string,
    autoVerify: PayloadOf<'project.settings.set'>['autoVerify'],
  ): Promise<PayloadOf<'project.settings.result'>>;
}

/** Automatic session titles on / off (`titles.settings.*`). */
export interface ThreadTitleSettingsIpc {
  getThreadTitleSettings(): Promise<PayloadOf<'titles.settings.result'>>;
  setThreadTitleSettings(
    settings: PayloadOf<'titles.settings.set'>,
  ): Promise<PayloadOf<'titles.settings.result'>>;
}

export type SettingsBundleIpc = Omit<AppearanceSessionIpc, 'attach'> &
  SkillsImportSessionIpc &
  ContextSessionIpc &
  OptionalToolsSessionIpc &
  UsageSettingsIpc &
  HotkeySettingsIpc &
  ProjectSettingsIpc &
  ThreadTitleSettingsIpc & {
    deleteTheme(themeId: string): Promise<PayloadOf<'appearance.state'>>;
  };

export function createSettingsIpc(transport: EngineTransport): SettingsBundleIpc {
  const { request } = transport;

  return {
    getAppearance(): Promise<PayloadOf<'appearance.state'>> {
      return request('appearance.state.get', {}, 'appearance.state');
    },

    updateSettings(
      settings: PayloadOf<'appearance.settings.update'>['settings'],
    ): Promise<PayloadOf<'appearance.state'>> {
      return request('appearance.settings.update', { settings }, 'appearance.state');
    },

    async scanThemes(): Promise<PayloadOf<'theme.scan.result'>['entries']> {
      return (await request('theme.scan', {}, 'theme.scan.result')).entries;
    },

    async importTheme(
      importRequest: PayloadOf<'theme.import.file'>,
    ): Promise<PayloadOf<'theme.import.result'>['theme']> {
      return (await request('theme.import.file', importRequest, 'theme.import.result')).theme;
    },

    deleteTheme(themeId: string): Promise<PayloadOf<'appearance.state'>> {
      return request('theme.delete', { themeId } as PayloadOf<'theme.delete'>, 'appearance.state');
    },

    listSkills(input: PayloadOf<'skills.list'> = {}): Promise<PayloadOf<'skills.list.result'>> {
      return request('skills.list', input, 'skills.list.result');
    },

    importExternalProjects(): Promise<PayloadOf<'projects.importExternal.result'>> {
      return request('projects.importExternal', {}, 'projects.importExternal.result');
    },

    items: createContextItemsIpc(transport),

    getContextSettings(): Promise<PayloadOf<'context.settings'>> {
      return request('context.settings.get', {}, 'context.settings');
    },

    updateContextSettings(
      settings: PayloadOf<'context.settings.update'>['settings'],
    ): Promise<PayloadOf<'context.settings'>> {
      return request('context.settings.update', { settings }, 'context.settings');
    },

    getContextStats(): Promise<PayloadOf<'context.stats'>> {
      return request('context.stats.get', {}, 'context.stats');
    },

    clearContextCache(namespace?: string): Promise<PayloadOf<'context.stats'>> {
      return request('context.cache.clear', namespace ? { namespace } : {}, 'context.stats');
    },

    preflightSwitch(
      input: PayloadOf<'context.switch.preflight'>,
    ): Promise<PayloadOf<'context.switch.preflight.result'>> {
      return request('context.switch.preflight', input, 'context.switch.preflight.result');
    },

    runCompaction(threadId: string): Promise<PayloadOf<'context.compact.result'>> {
      return request('context.compact.run', { threadId }, 'context.compact.result');
    },

    async probeOptionalTool(toolId: string): Promise<PayloadOf<'tools.optional.state'>['tool']> {
      return (await request('tools.optional.probe', { toolId }, 'tools.optional.state')).tool;
    },

    async installOptionalTool(toolId: string): Promise<PayloadOf<'tools.optional.state'>['tool']> {
      return (await request('tools.optional.install', { toolId }, 'tools.optional.state')).tool;
    },

    async getGatedBrowserToolSchemas(
      input: PayloadOf<'tools.optional.schemas.get'>,
    ): Promise<PayloadOf<'tools.optional.schemas'>['schemas']> {
      return (await request('tools.optional.schemas.get', input, 'tools.optional.schemas')).schemas;
    },

    getUsageRailSettings(): Promise<PayloadOf<'usage.settings.result'>> {
      return request('usage.settings.get', {}, 'usage.settings.result');
    },

    setUsageRailSettings(
      settings: PayloadOf<'usage.settings.set'>['settings'],
    ): Promise<PayloadOf<'usage.settings.result'>> {
      return request('usage.settings.set', { settings }, 'usage.settings.result');
    },

    getHotkeySettings(): Promise<PayloadOf<'hotkeys.settings.result'>> {
      return request('hotkeys.settings.get', {}, 'hotkeys.settings.result');
    },

    setHotkeySettings(
      settings: PayloadOf<'hotkeys.settings.set'>['settings'],
    ): Promise<PayloadOf<'hotkeys.settings.result'>> {
      return request('hotkeys.settings.set', { settings }, 'hotkeys.settings.result');
    },

    getProjectSettings(rootPath: string): Promise<PayloadOf<'project.settings.result'>> {
      return request('project.settings.get', { rootPath }, 'project.settings.result');
    },

    setProjectSettings(
      rootPath: string,
      autoVerify: PayloadOf<'project.settings.set'>['autoVerify'],
    ): Promise<PayloadOf<'project.settings.result'>> {
      return request('project.settings.set', { rootPath, autoVerify }, 'project.settings.result');
    },

    getThreadTitleSettings() {
      return request('titles.settings.get', {}, 'titles.settings.result');
    },

    setThreadTitleSettings(settings) {
      return request('titles.settings.set', settings, 'titles.settings.result');
    },
  };
}
