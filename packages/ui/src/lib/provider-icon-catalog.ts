import { ICON_MANIFEST, type IconManifestEntry } from '../assets/provider-icons/manifest';
import { ICON_ASSET_URLS } from '../assets/provider-icons/urls';

export interface ProviderIconEntry {
  /** File name inside `src/assets/provider-icons/`. */
  readonly assetPath: string;
  /** Optional full-color SVG file name inside `src/assets/provider-icons/`. */
  readonly colorAssetPath?: string;
  /** Monochrome `#rrggbb` tint applied to the mark (SVGs use `currentColor`). */
  readonly tint: string;
  readonly label: string;
}

const ICON_DIR = 'assets/provider-icons/';

function toProviderIconEntry(entry: IconManifestEntry): ProviderIconEntry {
  return {
    assetPath: entry.file,
    ...(entry.colorFile ? { colorAssetPath: entry.colorFile } : {}),
    tint: entry.tint,
    label: entry.label,
  };
}

const catalogOf = (kind: IconManifestEntry['kind']): Record<string, ProviderIconEntry> =>
  Object.fromEntries(
    ICON_MANIFEST.filter((entry) => entry.kind === kind).map((entry) => [
      entry.id,
      toProviderIconEntry(entry),
    ]),
  );

/**
 * Keyed by the shared `BUILTIN_PROVIDERS` ids, derived from the provider entries of
 * `assets/provider-icons/manifest.ts`. Unknown and custom endpoints have no entry; the UI shows its
 * generic Plug glyph for them, unless `ENDPOINT_ICON_CATALOG` knows their host.
 */
export const PROVIDER_ICON_CATALOG: Readonly<Record<string, ProviderIconEntry>> =
  catalogOf('provider');

/** Marks for custom endpoints, by host name. */
export const ENDPOINT_ICON_CATALOG: Readonly<Record<string, ProviderIconEntry>> =
  catalogOf('endpoint');

/** By a provider id, or by what `providerIconId` returned. */
export function getProviderIcon(iconId: string): ProviderIconEntry | null {
  for (const catalog of [PROVIDER_ICON_CATALOG, ENDPOINT_ICON_CATALOG]) {
    if (Object.hasOwn(catalog, iconId)) return catalog[iconId] ?? null;
  }
  return null;
}

function urlHostname(raw: string): string {
  try {
    return new URL(raw).hostname;
  } catch {
    return '';
  }
}

/** What to look a provider's mark up by: its id or, for a custom endpoint at a service we have a mark for, the host. */
export function providerIconId(record: {
  readonly providerId: string;
  readonly baseUrl?: string | null;
}): string {
  if (!record.baseUrl || Object.hasOwn(PROVIDER_ICON_CATALOG, record.providerId)) {
    return record.providerId;
  }
  const host = urlHostname(record.baseUrl);
  const known = Object.keys(ENDPOINT_ICON_CATALOG).find(
    (name) => host === name || host.endsWith(`.${name}`),
  );
  return known ?? record.providerId;
}

/** The mark of a provider record, custom endpoints included. */
export function getRecordIcon(
  record: Parameters<typeof providerIconId>[0],
): ProviderIconEntry | null {
  return getProviderIcon(providerIconId(record));
}

/** Hosted URL of any bundled SVG icon asset, from the Vite glob in `assets/provider-icons/urls.ts`. */
export function resolveIconAssetUrl(assetPath: string): string {
  const url = Object.hasOwn(ICON_ASSET_URLS, assetPath) ? ICON_ASSET_URLS[assetPath] : undefined;
  if (url === undefined) throw new Error(`no emitted URL for ${ICON_DIR}${assetPath}`);
  return url;
}

/** Hosted URL of a catalog mark. */
export function providerIconUrl(entry: ProviderIconEntry): string {
  return resolveIconAssetUrl(entry.assetPath);
}

/** Hosted URL of the full-color catalog mark when available, or `null` if only monochrome exists. */
export function providerColorIconUrl(entry: ProviderIconEntry): string | null {
  if (!entry.colorAssetPath) return null;
  return resolveIconAssetUrl(entry.colorAssetPath);
}

const NEUTRAL_TINTS: ReadonlySet<string> = new Set(['#e6e6e6', '#eceae4', '#ffffff']);

/**
 * CSS colour for a monochrome SVG mark. Near-white marks (xAI, Ollama, Codex, OpenCode, Pi, Copilot, Cursor, etc.)
 * resolve to the theme's primary foreground so they remain crisp on both Light and Dark surfaces.
 */
export function resolveBrandIconTint(tint: string): string {
  return NEUTRAL_TINTS.has(tint.toLowerCase()) ? 'var(--ura-fg-primary)' : tint;
}

/**
 * CSS colour for the mark. Near-white marks (xAI, Ollama) take the theme's foreground so they stay visible on a
 * light surface.
 */
export function providerIconTint(entry: ProviderIconEntry): string {
  return resolveBrandIconTint(entry.tint);
}
