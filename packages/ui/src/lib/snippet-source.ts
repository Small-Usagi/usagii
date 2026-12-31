import type { Snippet } from '@usagii/shared';
import type { AppRpc } from './app-rpc';

/** While `#name` is typed the list is asked for on every key; a repo's files are not watched. */
const FRESH_MS = 2_000;

/** The user's snippets and those of the open chat's project, read again after a moment or a change. */
export function createSnippetSource(
  rpc: AppRpc,
  project: () => string | null,
): () => Promise<readonly Snippet[]> {
  let last: { at: number; root: string | null; list: Promise<readonly Snippet[]> } | null = null;
  rpc.on('snippets.changed', () => {
    last = null;
  });
  return () => {
    const root = project();
    if (last && last.root === root && Date.now() - last.at < FRESH_MS) return last.list;
    const list = rpc.call('snippets.list', root ? { project: root } : {}).then(
      ({ snippets }) => snippets,
      () => [],
    );
    last = { at: Date.now(), root, list };
    return list;
  };
}
