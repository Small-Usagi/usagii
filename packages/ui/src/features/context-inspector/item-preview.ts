import type { ContextItem, ContextItemPreview } from '@usagii/shared';
import { createSignal, untrack } from 'solid-js';
import type { ContextItemsIpc } from '../../lib/engine-ipc';
import { itemKey } from './context-items-store';

/** Previews kept at once; reading one again costs little. */
const KEPT = 40;

/**
 * @feature createItemPreviews
 * @invariants One item is open at a time. Its text is read when it is opened, never with the list, and
 * read again each time, since a reply still being written grows; until then the last text stays.
 * `null` means it could not be read.
 * @consumers `ContextInspectorPane`
 */
export function createItemPreviews(deps: {
  readonly ipc: () => ContextItemsIpc | undefined;
  readonly threadId: () => string | null;
}) {
  const [opened, setOpened] = createSignal<string | null>(null);
  const [texts, setTexts] = createSignal<ReadonlyMap<string, ContextItemPreview | null>>(new Map());
  const keep = (key: string, preview: ContextItemPreview | null): void => {
    setTexts((known) => {
      const rest = [...known].filter(([other]) => other !== key).slice(1 - KEPT);
      return new Map([...rest, [key, preview]]);
    });
  };
  return {
    isOpen: (key: string): boolean => opened() === key,
    of: (key: string): ContextItemPreview | null | undefined => texts().get(key),
    toggle: async (item: ContextItem): Promise<void> => {
      const key = itemKey(item);
      if (untrack(opened) === key) {
        setOpened(null);
        return;
      }
      setOpened(key);
      const ipc = untrack(deps.ipc);
      const threadId = untrack(deps.threadId);
      if (!ipc || !threadId) return;
      const { eventId, partKey } = item;
      try {
        keep(key, await ipc.previewItem({ threadId, eventId, partKey }));
      } catch {
        if (!untrack(texts).get(key)) keep(key, null);
      }
    },
  };
}
export type ItemPreviews = ReturnType<typeof createItemPreviews>;
