import { createFileSource, createFolderSource } from '../composer/mention-resolver';
import type { AppFeatureContext, AppFeatureHandle } from './features';

type ProjectSources = Record<'file' | 'folder', ReturnType<typeof createFileSource>>;

/** One project: finding its files for the composer. */
export function registerProjectFeature(ctx: AppFeatureContext): AppFeatureHandle | undefined {
  // Only the last project is kept: its sources hold the file list for a few seconds of typing.
  let current: { readonly root: string; readonly sources: ProjectSources } | null = null;
  ctx.router.handle('project.search', async ({ chat, kind, query }) => {
    const root = await ctx.chat.chatRoot(chat);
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
  return undefined;
}
