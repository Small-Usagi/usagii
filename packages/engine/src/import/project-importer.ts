import type { Database } from 'bun:sqlite';
import { importChats, scanChats } from './chat-importer';
import { CHAT_SOURCES } from './chat-sources';

export interface ProjectImportOptions {
  readonly db: Database;
  readonly principalId: string;
  /** The folder that holds `.claude` and `.codex`. */
  readonly home: string;
  readonly now?: () => number;
}

export interface ProjectImportSummary {
  readonly projectsImported: number;
  readonly threadsImported: number;
  readonly turnsImported: number;
  readonly skippedDuplicates: number;
}

/**
 * @primitive importExternalProjects
 * @invariants Brings in everything Claude Code and Codex left on this computer, also from folders that are gone.
 * The work and its guarantees are those of `importChats`.
 * @consumers `SkillsImportService` (`projects.importExternal`)
 */
export async function importExternalProjects(
  options: ProjectImportOptions,
): Promise<ProjectImportSummary> {
  const { db, principalId, home } = options;
  const sources = CHAT_SOURCES.filter(({ id }) => id === 'claude-code' || id === 'codex');
  const scan = await scanChats({ db, principalId, home, sources, now: options.now?.() });
  const result = await importChats({
    db,
    principalId,
    items: scan.projects.flatMap((project) => project.items),
  });
  return {
    projectsImported: result.projects,
    threadsImported: result.chats,
    turnsImported: result.turns,
    skippedDuplicates:
      result.skipped + scan.projects.reduce((sum, project) => sum + project.imported, 0),
  };
}
