import { type Accessor, createSignal } from 'solid-js';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from '../lib/sync-signal';
import { EN_CATALOG } from './locales/en';
import type { CatalogKey, CatalogParams, SupportedLocale } from './types';

type Catalog = Readonly<Record<CatalogKey, string>>;

/**
 * @primitive createCatalogStore
 * @invariants
 * - English is always there: it is the fallback for every other language. The others load when first used.
 * - `load` asks for a language once; a failed load is asked for again the next time.
 * @consumers `catalogs`
 */
export function createCatalogStore(
  loaders: Readonly<Record<Exclude<SupportedLocale, 'en'>, () => Promise<Catalog>>>,
) {
  const loaded: Partial<Record<SupportedLocale, Catalog>> = { en: EN_CATALOG };
  const loading: Partial<Record<SupportedLocale, Promise<void>>> = {};
  return {
    /** The text of a language, or `undefined` while it is not loaded. */
    get: (locale: SupportedLocale): Catalog | undefined => loaded[locale],
    load(locale: SupportedLocale): Promise<void> {
      if (locale === 'en' || loaded[locale]) return Promise.resolve();
      loading[locale] ??= loaders[locale]()
        .then((catalog) => {
          loaded[locale] = catalog;
        })
        .finally(() => {
          delete loading[locale];
        });
      return loading[locale];
    },
  };
}

const catalogs = createCatalogStore({
  ja: () => import('./locales/ja').then((m) => m.JA_CATALOG),
  'zh-Hans': () => import('./locales/zh-Hans').then((m) => m.ZH_HANS_CATALOG),
  'zh-Hant': () => import('./locales/zh-Hant').then((m) => m.ZH_HANT_CATALOG),
});

/** Gets a language ready before the first paint. Without it, that window starts in English. */
export async function loadCatalog(locale: SupportedLocale): Promise<void> {
  await catalogs.load(locale).catch(() => undefined);
}

export interface I18nInstance {
  locale: Accessor<SupportedLocale>;
  setLocale: (next: SupportedLocale | string) => SupportedLocale;
  t: (key: CatalogKey, params?: CatalogParams) => string;
}

/**
 * Resolves a BCP 47 locale tag to one of the four supported locales, falling back to English.
 */
export function resolveLocale(raw: string | undefined | null): SupportedLocale {
  if (!raw) {
    return 'en';
  }
  const normalized = raw.trim().replace(/_/g, '-');
  if (
    normalized === 'en' ||
    normalized === 'zh-Hans' ||
    normalized === 'zh-Hant' ||
    normalized === 'ja'
  ) {
    return normalized;
  }

  const lower = normalized.toLowerCase();
  if (
    lower.startsWith('zh-hant') ||
    lower.startsWith('zh-tw') ||
    lower.startsWith('zh-hk') ||
    lower.startsWith('zh-mo')
  ) {
    return 'zh-Hant';
  }
  if (lower.startsWith('zh')) {
    return 'zh-Hans';
  }
  if (lower.startsWith('ja')) {
    return 'ja';
  }
  return 'en';
}

/**
 * Looks up a localized catalog entry with English fallback and Intl number interpolation.
 */
export function translate(
  locale: SupportedLocale | string,
  key: CatalogKey,
  params?: CatalogParams,
  catalogsOverride?: Partial<Record<string, Partial<Record<string, string>>>>,
  store = catalogs,
): string {
  const resolvedLocale = resolveLocale(locale);
  const overrideCatalog = catalogsOverride?.[resolvedLocale];
  const candidate = (overrideCatalog ?? store.get(resolvedLocale))?.[key];
  const template = candidate && candidate.length > 0 ? candidate : EN_CATALOG[key];

  if (!params) {
    return template;
  }

  return template.replace(/\{([^{}]+)\}/g, (match, name: string) => {
    if (!Object.hasOwn(params, name)) {
      return match;
    }
    const value = params[name];
    if (value === undefined) {
      return match;
    }
    if (typeof value === 'number') {
      return new Intl.NumberFormat(resolvedLocale).format(value);
    }
    return value;
  });
}

function syncDocumentLang(locale: SupportedLocale): void {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = locale;
  }
}

/**
 * Creates a reactive SolidJS locale signal synced to `document.documentElement.lang`. A language that is
 * not loaded yet takes over once its text is there, unless another one was chosen meanwhile.
 */
export function createI18n(initialLocale: SupportedLocale = 'en', store = catalogs): I18nInstance {
  const initial = resolveLocale(initialLocale);
  const [locale, setLocaleSignal] = createSignal<SupportedLocale>(initial, {
    ...EXTERNAL_STORE_SIGNAL,
    equals: false,
  });
  syncDocumentLang(initial);

  let chosen = initial;
  let shown = initial;
  let shownText = store.get(initial);
  const show = (next: SupportedLocale): void => {
    // The same language is drawn again when its text came only after the first paint.
    if (next === shown && store.get(next) === shownText) return;
    shown = next;
    shownText = store.get(next);
    syncFlush(() => setLocaleSignal(next));
    syncDocumentLang(next);
  };
  const setLocale = (next: SupportedLocale | string): SupportedLocale => {
    const resolved = resolveLocale(next);
    chosen = resolved;
    if (store.get(resolved)) {
      show(resolved);
    } else {
      store.load(resolved).then(
        () => {
          if (chosen === resolved) show(resolved);
        },
        () => console.warn(`the text for ${resolved} could not be loaded`),
      );
    }
    return resolved;
  };

  const t = (key: CatalogKey, params?: CatalogParams): string =>
    translate(locale(), key, params, undefined, store);

  return { locale, setLocale, t };
}
