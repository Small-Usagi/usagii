import type { Plugin } from 'vite';

const CATALOG_RE = /\/i18n\/locales\/(en|ja|zh-Hans|zh-Hant)\.ts$/;
const TEXT_RE = /\/i18n\/locales\/(?:settings\/[^/?]+|thinking-phrases)\.ts\?lang=([\w-]+)$/;

/** Empties the blocks of the other languages in a file that holds all of them side by side. */
export function keepLanguage(source: string, lang: string): string {
  let kept = false;
  const text = source.replace(
    /^ {2}'?(en|ja|zh-Hans|zh-Hant)'?: \{(?:\}|\r?\n[\s\S]*?^ {2}\}),$/gm,
    (block, key: string) => {
      if (key !== lang) return `  '${key}': {},`;
      kept = true;
      return block;
    },
  );
  if (!kept) throw new Error(`no block for the language ${lang}`);
  return text;
}

/**
 * Gives each language a copy of the shared text files with only its own text, so opening the app loads
 * one language instead of four. The files themselves stay as they are, with the languages side by side.
 */
export function localeSplit(): Plugin {
  return {
    name: 'usagii-locale-split',
    enforce: 'pre',
    async resolveId(source, importer) {
      if (!importer || !source.startsWith('./')) return null;
      const from = importer.replaceAll('\\', '/');
      const lang = CATALOG_RE.exec(from)?.[1] ?? TEXT_RE.exec(from)?.[1];
      if (!lang) return null;
      const found = await this.resolve(source, importer, { skipSelf: true });
      if (!found) return null;
      const id = `${found.id.replace(/\?.*$/, '')}?lang=${lang}`;
      return TEXT_RE.test(id.replaceAll('\\', '/')) ? id : null;
    },
    transform(code, id) {
      const path = id.replaceAll('\\', '/');
      const lang = TEXT_RE.exec(path)?.[1];
      // These two export each language by itself, so unused ones drop out on their own.
      if (!lang || /\/(?:index|thinking-phrases)\.ts\?/.test(path)) return null;
      return { code: keepLanguage(code, lang), map: null };
    },
  };
}
