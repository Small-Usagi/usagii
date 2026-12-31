import { homedir } from 'node:os';
import { join } from 'node:path';
import { SNIPPET_LIST_MAX } from '@usagii/shared';
import { loadSnippets } from '../composer/command-loader';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import type { AppRouter } from './router';
import { watchFolder } from './watch-folder';

/** `snippets.list` over the files on disk, read on every call. */
export function attachSnippets(router: AppRouter, home: string): void {
  router.handle('snippets.list', ({ project }) => ({
    snippets: loadSnippets({
      ...(project ? { worktreeRoot: project } : {}),
      userHomeDir: home,
    }).slice(0, SNIPPET_LIST_MAX),
  }));
}

/**
 * @primitive registerSnippetsFeature (`#snippets` of the composer)
 * @invariants Read only: snippets are files the user writes in `~/.usagii/snippets` or that come with the repo.
 * A change in the user's own folder is announced as `snippets.changed`; a repo is read again when `#` is typed.
 * @consumers `features.ts`, `packages/ui/src/features/composer/snippet-provider.ts`
 */
export function registerSnippetsFeature(ctx: AppFeatureContext): AppFeatureHandle {
  const home = homedir();
  attachSnippets(ctx.router, home);
  const folder = join(home, '.usagii', 'snippets');
  return { dispose: watchFolder(folder, () => ctx.router.emit('snippets.changed', {})) };
}
