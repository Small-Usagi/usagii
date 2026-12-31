import { loadCatalog } from '../../src/i18n/catalog';
import { EN_CATALOG } from '../../src/i18n/locales/en';
import { JA_CATALOG } from '../../src/i18n/locales/ja';
import { ZH_HANS_CATALOG } from '../../src/i18n/locales/zh-Hans';
import { ZH_HANT_CATALOG } from '../../src/i18n/locales/zh-Hant';
import { type CatalogKey, SUPPORTED_LOCALES, type SupportedLocale } from '../../src/i18n/types';

// The app loads only the language in use; importing this file makes all of them ready at once.
await Promise.all(SUPPORTED_LOCALES.map(loadCatalog));

/** The text of every language. */
export const CATALOGS: Readonly<Record<SupportedLocale, Readonly<Record<CatalogKey, string>>>> = {
  en: EN_CATALOG,
  'zh-Hans': ZH_HANS_CATALOG,
  'zh-Hant': ZH_HANT_CATALOG,
  ja: JA_CATALOG,
};
