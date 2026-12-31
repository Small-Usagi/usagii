import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { createFileSource, createFolderSource } from '../src/composer/mention-resolver';

afterEach(() => {
  setSystemTime();
});

describe.each([
  ['file', createFileSource, ['src/a.ts'], ['lib/b.ts']],
  ['folder', createFolderSource, ['src/'], ['lib/']],
] as const)('%s search list', (_kind, create, first, second) => {
  test('is reused for 5 s of typing and then read again', async () => {
    let reads = 0;
    const source = create({
      root: '.',
      listFiles: async () => (++reads === 1 ? ['src/a.ts'] : ['lib/b.ts']),
    });
    const labels = async () => (await source.search('')).map((item) => item.label);
    setSystemTime(new Date(1_700_000_000_000));
    expect(await labels()).toEqual([...first]);
    setSystemTime(new Date(1_700_000_004_999));
    expect(await labels()).toEqual([...first]);
    expect(reads).toBe(1);
    setSystemTime(new Date(1_700_000_005_000));
    expect(await labels()).toEqual([...second]);
    expect(reads).toBe(2);
  });

  test('searches that overlap share one read', async () => {
    let reads = 0;
    const source = create({
      root: '.',
      listFiles: async () => {
        reads += 1;
        await Bun.sleep(5);
        return ['src/a.ts'];
      },
    });
    const found = await Promise.all([source.search(''), source.search('a'), source.search('')]);
    expect(found[0]).toHaveLength(1);
    expect(reads).toBe(1);
  });

  test('a read that throws at once is tried again', async () => {
    let reads = 0;
    const source = create({
      root: '.',
      listFiles: () => {
        reads += 1;
        if (reads === 1) throw new Error('busy');
        return Promise.resolve(['src/a.ts']);
      },
    });
    await expect(Promise.resolve(source.search(''))).rejects.toThrow('busy');
    expect(await source.search('')).toHaveLength(1);
  });

  test('a failed read is not kept', async () => {
    let reads = 0;
    const source = create({
      root: '.',
      listFiles: async () => {
        reads += 1;
        if (reads === 1) throw new Error('busy');
        return ['src/a.ts'];
      },
    });
    await expect(Promise.resolve(source.search(''))).rejects.toThrow('busy');
    expect(await source.search('')).toHaveLength(1);
  });
});
