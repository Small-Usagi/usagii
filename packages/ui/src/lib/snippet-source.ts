import type { ChatPlace, Snippet } from '@usagii/shared';
import type { AppRpc } from './app-rpc';

/** While `#name` or `$name` is typed the list is asked for on every key; a repo's files are not watched. */
const FRESH_MS = 2_000;

/** Keeps what `read` gave for one place, until a moment has passed or `drop` is called. A failed read lists nothing. */
function keptFor<Place, Item>(
  place: () => Place,
  read: (place: Place) => Promise<readonly Item[]>,
) {
  let last: { at: number; key: string; list: Promise<readonly Item[]> } | null = null;
  return {
    drop(): void {
      last = null;
    },
    list(): Promise<readonly Item[]> {
      const now = place();
      const key = JSON.stringify(now);
      if (last && last.key === key && Date.now() - last.at < FRESH_MS) return last.list;
      const list = read(now).catch(() => []);
      last = { at: Date.now(), key, list };
      return list;
    },
  };
}

/** The user's snippets and those of the open chat's project, read again after a moment or a change. */
export function createSnippetSource(
  rpc: AppRpc,
  project: () => string | null,
): () => Promise<readonly Snippet[]> {
  const kept = keptFor(
    project,
    async (root) => (await rpc.call('snippets.list', root ? { project: root } : {})).snippets,
  );
  rpc.on('snippets.changed', kept.drop);
  return kept.list;
}

/** The skills that are on for the open chat, read again after a moment or a change. */
export function createSkillSource(rpc: AppRpc, chat: () => ChatPlace) {
  const kept = keptFor(
    chat,
    async (place) => (await rpc.call('skills.forChat', { chat: place })).skills,
  );
  rpc.on('skills.changed', kept.drop);
  return kept.list;
}
