/**
 * Shared tab-ownership ledger for sibling tab sessions on one native tab host.
 *
 * Every session that holds a tab claims it; siblings ignore events, list entries and bounds for tabs
 * another session claimed. Opens are registered while in flight because native `tab_opened` can arrive
 * before `openTab` resolves with the id: a session that adopts unknown tabs defers them until no sibling
 * open is pending, then drops the ones a sibling claimed.
 */
export interface PreviewTabOwnership {
  ownerOf(tabId: string): object | undefined;
  /** Claims an unowned tab; a tab already owned by another session stays with it. */
  claim(owner: object, tabId: string): boolean;
  release(owner: object, tabId: string): void;
  /** Marks an `openTab` in flight for `owner`; call the returned function once it settles. */
  beginOpen(owner: object): () => void;
  hasOpenInFlightExcept(owner: object): boolean;
  /** Notified whenever an in-flight open settles. */
  subscribe(listener: () => void): () => void;
}

export function createPreviewTabOwnership(): PreviewTabOwnership {
  const owners = new Map<string, object>();
  const inFlight = new Map<object, number>();
  const listeners = new Set<() => void>();
  return {
    ownerOf: (tabId) => owners.get(tabId),
    claim(owner, tabId) {
      const current = owners.get(tabId);
      if (current !== undefined && current !== owner) return false;
      owners.set(tabId, owner);
      return true;
    },
    release(owner, tabId) {
      if (owners.get(tabId) === owner) owners.delete(tabId);
    },
    beginOpen(owner) {
      inFlight.set(owner, (inFlight.get(owner) ?? 0) + 1);
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        const left = (inFlight.get(owner) ?? 1) - 1;
        if (left > 0) inFlight.set(owner, left);
        else inFlight.delete(owner);
        for (const listener of [...listeners]) listener();
      };
    },
    hasOpenInFlightExcept(owner) {
      for (const [key, count] of inFlight) {
        if (key !== owner && count > 0) return true;
      }
      return false;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
