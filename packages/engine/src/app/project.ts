import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import type { ProjectRecord } from '@usagii/shared';
import { createFileSource, createFolderSource } from '../composer/mention-resolver';
import type { SharedSettings } from '../profiles/shared-settings';
import type { DurableChatService } from '../turns/durable-chat';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import {
  folderKey,
  isFolder,
  type ProjectOverridesService,
  projectFolder,
} from './project-overrides';
import { AppError, type AppRouter } from './router';

type ProjectSources = Record<'file' | 'folder', ReturnType<typeof createFileSource>>;

const RULES_FILE = 'AGENTS.md';
const RULES_MAX_BYTES = 65_536;
/** A chip's preview shows a few lines; the rest stays in the engine. */
const CONTEXT_PREVIEW_CHARS = 2_000;
const revisionOf = (text: string | null): string =>
  text === null ? 'none' : createHash('sha256').update(text).digest('hex');

interface RulesFile {
  readonly text: string | null;
  readonly revision: string;
}

function resolveRulesPath(folder: string): string {
  const link = join(folder, RULES_FILE);
  const target = existsSync(link) ? realpathSync(link) : link;
  if (target !== link && !target.startsWith(`${realpathSync(folder)}${sep}`)) {
    throw new AppError('outside_project');
  }
  return target;
}

async function readRules(folder: string): Promise<RulesFile & { readonly crlf: boolean }> {
  let raw: string;
  try {
    const target = resolveRulesPath(folder);
    const bytes = await readFile(target);
    if (bytes.byteLength > RULES_MAX_BYTES) throw new AppError('rules_too_long');
    raw = bytes.toString('utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { text: null, revision: revisionOf(null), crlf: false };
  }
  const text = raw.replaceAll('\r\n', '\n');
  return { text, revision: revisionOf(raw), crlf: raw.includes('\r\n') };
}

export interface AttachProjectDeps {
  readonly router: AppRouter;
  readonly chat: Pick<DurableChatService, 'chatRoot' | 'previewContext'>;
  readonly projects: () => Promise<readonly ProjectRecord[]>;
  readonly overrides: Pick<ProjectOverridesService, 'envNames' | 'setEnv' | 'removeEnv' | 'owner'>;
  /** For projects all profiles have. */
  readonly shared?: Pick<SharedSettings, 'missingEnv' | 'noteEnv'>;
}

/**
 * @primitive attachProject
 * @invariants
 * - Rules and variables can be read and changed only for a project in the sidebar (`unknown_project` otherwise).
 * - `AGENTS.md` is written through a temporary file, keeps its line endings, and only when the file still says what
 *   the editor read (`changed_on_disk`). A link that leads out of the project is refused.
 * - Values of environment variables are accepted and never sent back. For a shared project `missing` names the ones
 *   other profiles set; removing one of those only stops asking for it.
 * - `project.context` reads what a chip would send with the same resolver as a real send; the text it answers with is
 *   masked first and cut to its start.
 * @consumers `registerProjectFeature`, `packages/engine/test/app-project.test.ts`
 */
export function attachProject(deps: AttachProjectDeps): void {
  const { router, overrides } = deps;
  // Only the last project is kept: its sources hold the file list for a few seconds of typing.
  let current: { readonly root: string; readonly sources: ProjectSources } | null = null;
  router.handle('project.search', async ({ chat, kind, query }) => {
    const root = await deps.chat.chatRoot(chat);
    if (!root) return { paths: [] };
    if (current?.root !== root) {
      current = {
        root,
        sources: { file: createFileSource({ root }), folder: createFolderSource({ root }) },
      };
    }
    const found = await current.sources[kind].search(query);
    return { paths: found.map((item) => item.label.replace(/\/$/, '')) };
  });

  router.handle('project.context', async ({ chat, ...source }) => {
    const found = await deps.chat.previewContext(chat, source);
    if (!found) return { context: null };
    const text = found.text.slice(0, CONTEXT_PREVIEW_CHARS);
    return {
      context: {
        tokens: found.tokens,
        secrets: found.secrets,
        text,
        truncated: text.length < found.text.length,
      },
    };
  });

  const known = async (project: string): Promise<ProjectRecord> => {
    const record = (await deps.projects()).find((item) => item.rootPath === project);
    if (!record) throw new AppError('unknown_project');
    return record;
  };
  const folderOf = async (project: string): Promise<string> => {
    const record = await known(project);
    const folder = projectFolder(record.rootPath, record.distro);
    if (!isFolder(folder)) throw new AppError('folder_missing');
    return folder;
  };

  router.handle('project.ofChat', async ({ chat }) => {
    const root = await deps.chat.chatRoot(chat);
    if (!root) return { project: null, folder: null };
    const owner = await overrides.owner(root);
    const isProject = (await deps.projects()).some((item) => item.rootPath === owner);
    if (!isProject) return { project: null, folder: null };
    // The project's own spelling of its folder, so the window can compare the two.
    return { project: owner, folder: folderKey(root) === folderKey(owner) ? owner : root };
  });
  router.handle('project.rules', async ({ project }) => {
    const { text, revision } = await readRules(await folderOf(project));
    return { text, revision };
  });
  router.handle('project.saveRules', async ({ project, text, revision }) => {
    const folder = await folderOf(project);
    const before = await readRules(folder);
    if (before.revision !== revision) throw new AppError('changed_on_disk');
    const body = before.crlf ? text.replaceAll('\n', '\r\n') : text;
    if (Buffer.byteLength(body) > RULES_MAX_BYTES) throw new AppError('rules_too_long');
    // Write through a link to the file it names, but only inside the project.
    const target = resolveRulesPath(folder);
    const draft = join(dirname(target), `.${basename(target)}.${crypto.randomUUID()}.tmp`);
    try {
      await writeFile(draft, body, { flag: 'wx' });
      await rename(draft, target);
    } catch (error) {
      await rm(draft, { force: true }).catch(() => undefined);
      throw error;
    }
    return { text, revision: revisionOf(body) };
  });

  /** Never fails over the shared part: the change itself is already saved. */
  const envAnswer = async (
    project: string,
    names: string[],
    change?: { readonly add?: string; readonly remove?: string | undefined },
  ) => {
    try {
      if (change) await deps.shared?.noteEnv(project, change);
      return { names, missing: (await deps.shared?.missingEnv(project, names)) ?? [] };
    } catch (error) {
      console.warn(
        `usagii-engine: shared variable names unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { names, missing: [] };
    }
  };
  router.handle('project.env', async ({ project }) => {
    await known(project);
    return envAnswer(project, await overrides.envNames(project));
  });
  router.handle('project.setEnv', async ({ project, ...change }) => {
    await known(project);
    return envAnswer(project, await overrides.setEnv(project, change), {
      add: change.name,
      remove: change.from,
    });
  });
  router.handle('project.removeEnv', async ({ project, name }) => {
    await known(project);
    return envAnswer(project, await overrides.removeEnv(project, name), { remove: name });
  });
}

/** One project: finding its files for the composer, its rules file and its environment variables. */
export function registerProjectFeature(ctx: AppFeatureContext): AppFeatureHandle | undefined {
  attachProject({
    router: ctx.router,
    chat: ctx.chat,
    projects: () => ctx.worker.projectOp<ProjectRecord[]>('listProjects', undefined),
    overrides: ctx.projectOverrides,
    shared: ctx.sharedSettings,
  });
  return undefined;
}
