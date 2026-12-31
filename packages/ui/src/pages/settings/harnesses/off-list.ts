import { createSignal } from 'solid-js';
import { readSet, writeSet } from '../shared/stored-set';

const OFF_LIST_KEY = 'usagii.harnesses.offList.v1';

/** The harnesses the user took off the page, kept on this computer. */
export function createOffList() {
  const [ids, setIds] = createSignal(readSet(OFF_LIST_KEY));
  return {
    has: (id: string): boolean => ids().has(id),
    set(id: string, off: boolean): void {
      if (ids().has(id) === off) return;
      const next = new Set(ids());
      if (off) next.add(id);
      else next.delete(id);
      setIds(next);
      writeSet(OFF_LIST_KEY, next);
    },
  };
}
