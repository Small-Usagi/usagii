import { describe, expect, test } from 'bun:test';
import {
  forgetProfileStorage,
  openProfileStorage,
  storageProfile,
} from '../src/lib/profile-storage';

function memoryStorage(start: Record<string, string> = {}, failAfter = Number.POSITIVE_INFINITY) {
  const entries = new Map(Object.entries(start));
  let writes = 0;
  return {
    entries,
    failAfter: (count: number) => {
      failAfter = count;
      writes = 0;
    },
    get length() {
      return entries.size;
    },
    key: (index: number) => [...entries.keys()][index] ?? null,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (writes >= failAfter) throw new Error('stopped');
      writes += 1;
      entries.set(key, value);
    },
    removeItem: (key: string) => {
      entries.delete(key);
    },
  };
}

const START = {
  'usagii.sidebarLayout': 'default groups',
  'preview-history:p1': 'default pages',
  'ura.terminal.keyRow': 'true',
  'uraura.layout.v1': 'from before the rename',
  'usagii.theme.mode.v1': 'dark',
};

describe('profile storage', () => {
  test('with only Default nothing changes', () => {
    const storage = memoryStorage(START);
    openProfileStorage(storage, 'default');
    expect(Object.fromEntries(storage.entries)).toEqual(START);
    expect(storageProfile(storage)).toBeUndefined();
  });

  test('a new profile starts empty, and each one finds its own state again', () => {
    const storage = memoryStorage(START);
    openProfileStorage(storage, 'work');
    expect(storageProfile(storage)).toBe('work');
    for (const key of Object.keys(START)) {
      expect(storage.getItem(key)).toBe(key === 'usagii.theme.mode.v1' ? 'dark' : null);
    }
    storage.setItem('usagii.sidebarLayout', 'work groups');
    storage.setItem('some.new.key', 'work');

    openProfileStorage(storage, 'default');
    for (const [key, value] of Object.entries(START)) expect(storage.getItem(key)).toBe(value);
    expect(storage.getItem('some.new.key')).toBeNull();

    openProfileStorage(storage, 'work');
    expect(storage.getItem('usagii.sidebarLayout')).toBe('work groups');
    expect(storage.getItem('some.new.key')).toBe('work');
    expect(storage.getItem('preview-history:p1')).toBeNull();
  });

  test('an exchange that stops anywhere loses nothing and mixes nothing', () => {
    for (let stop = 0; stop < 8; stop += 1) {
      const storage = memoryStorage(START);
      openProfileStorage(storage, 'work');
      storage.setItem('usagii.sidebarLayout', 'work groups');
      storage.failAfter(stop);
      try {
        openProfileStorage(storage, 'default');
      } catch {
        // Interrupted; the next start finishes it.
      }
      storage.failAfter(Number.POSITIVE_INFINITY);
      openProfileStorage(storage, 'default');
      for (const [key, value] of Object.entries(START)) expect(storage.getItem(key)).toBe(value);
      openProfileStorage(storage, 'work');
      expect(storage.getItem('usagii.sidebarLayout')).toBe('work groups');
      expect(storage.getItem('preview-history:p1')).toBeNull();
    }
  });

  test('a deleted profile leaves nothing behind', () => {
    const storage = memoryStorage(START);
    openProfileStorage(storage, 'work');
    openProfileStorage(storage, 'default');
    forgetProfileStorage(storage, ['default', 'work']);
    expect(storage.getItem('usagii.storageOf:work')).not.toBeNull();
    forgetProfileStorage(storage, ['default']);
    expect(storage.getItem('usagii.storageOf:work')).toBeNull();
    expect(storage.getItem('usagii.sidebarLayout')).toBe('default groups');
  });
});
