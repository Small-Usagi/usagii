import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createEffect, createRoot, flush } from 'solid-js';
import { createCatalogStore, createI18n } from '../src/i18n/catalog';
import { SUPPORTED_LOCALES } from '../src/i18n/types';
import { keepLanguage } from '../vite-locale-split';
import { CATALOGS } from './helpers/catalogs';

const deferred = <T>() => {
  let resolve: (value: T) => void = () => {};
  let reject: (error: Error) => void = () => {};
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('loading languages', () => {
  test('switches once the text is there, and the last choice wins', async () => {
    const ja = deferred<typeof CATALOGS.ja>();
    const hans = deferred<typeof CATALOGS.ja>();
    const store = createCatalogStore({
      ja: () => ja.promise,
      'zh-Hans': () => hans.promise,
      'zh-Hant': async () => CATALOGS['zh-Hant'],
    });
    const i18n = createI18n('en', store);

    i18n.setLocale('ja');
    expect(i18n.locale()).toBe('en');
    i18n.setLocale('zh-Hans');
    hans.resolve(CATALOGS['zh-Hans']);
    await settle();
    expect(i18n.t('appearance.title')).toBe(CATALOGS['zh-Hans']['appearance.title']);
    ja.resolve(CATALOGS.ja);
    await settle();
    expect(i18n.locale()).toBe('zh-Hans');

    i18n.setLocale('ja');
    expect(i18n.locale()).toBe('ja');
    i18n.setLocale('en');
    expect(i18n.locale()).toBe('en');
  });

  test('a language that cannot be loaded leaves the current one, and can be tried again', async () => {
    let fail = true;
    const store = createCatalogStore({
      ja: async () => {
        if (fail) throw new Error('gone');
        return CATALOGS.ja;
      },
      'zh-Hans': async () => CATALOGS['zh-Hans'],
      'zh-Hant': async () => CATALOGS['zh-Hant'],
    });
    const i18n = createI18n('en', store);
    i18n.setLocale('ja');
    await settle();
    expect(i18n.locale()).toBe('en');
    fail = false;
    i18n.setLocale('ja');
    await settle();
    expect(i18n.locale()).toBe('ja');
  });

  test('text that comes after the first paint replaces the English that stood in for it', async () => {
    const ja = deferred<typeof CATALOGS.ja>();
    const store = createCatalogStore({
      ja: () => ja.promise,
      'zh-Hans': async () => CATALOGS['zh-Hans'],
      'zh-Hant': async () => CATALOGS['zh-Hant'],
    });
    const drawn: string[] = [];
    const [i18n, dispose] = createRoot((end) => {
      const made = createI18n('ja', store);
      createEffect(
        () => made.t('appearance.title'),
        (text) => {
          drawn.push(text);
        },
      );
      return [made, end] as const;
    });
    flush();
    i18n.setLocale('ja');
    ja.resolve(CATALOGS.ja);
    await settle();
    expect(drawn).toEqual([CATALOGS.en['appearance.title'], CATALOGS.ja['appearance.title']]);
    dispose();
  });
});

describe('keepLanguage', () => {
  const dir = join(import.meta.dir, '../src/i18n/locales/settings');
  const files = readdirSync(dir).filter((name) => name !== 'index.ts');

  test.each(files)('leaves exactly one language of %s', async (name) => {
    const source = readFileSync(join(dir, name), 'utf8');
    const [whole] = Object.values(await import(join(dir, name))) as [Record<string, object>];
    for (const lang of SUPPORTED_LOCALES) {
      const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(keepLanguage(source, lang));
      const url = `data:text/javascript;base64,${Buffer.from(js).toString('base64')}`;
      const [cut] = Object.values(await import(url)) as [Record<string, object>];
      for (const other of SUPPORTED_LOCALES) {
        expect(cut[other]).toEqual(other === lang ? (whole[lang] as object) : {});
      }
    }
  });
});
