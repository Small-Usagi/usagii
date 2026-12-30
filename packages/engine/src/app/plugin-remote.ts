import { AppError } from './router';

const PLUGIN_MANIFEST_NAME = 'plugin.json';
const REMOTE_TEXT_MAX = 262_144;

/** The raw manifest URL for a direct link or a GitHub page (repo root, blob, raw, or tree). */
export function manifestAddress(address: string): string | null {
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const path = url.pathname.replace(/\/+$/, '');
  const parts = path.split('/').filter(Boolean);
  if (host === 'github.com') {
    if (parts.length === 2) {
      return `https://raw.githubusercontent.com/${parts[0]}/${parts[1]?.replace(/\.git$/i, '')}/HEAD/${PLUGIN_MANIFEST_NAME}`;
    }
    if (parts.length >= 4 && (parts[2] === 'blob' || parts[2] === 'raw' || parts[2] === 'tree')) {
      const rest = parts.slice(4).join('/');
      if (!rest) {
        return `https://raw.githubusercontent.com/${parts[0]}/${parts[1]}/${parts[3]}/${PLUGIN_MANIFEST_NAME}`;
      }
      return `https://raw.githubusercontent.com/${parts[0]}/${parts[1]}/${parts[3]}/${rest.endsWith('.json') ? rest : `${rest}/${PLUGIN_MANIFEST_NAME}`}`;
    }
    return null;
  }
  return url.toString();
}

export type FetchPluginText = (url: string, signal: AbortSignal) => Promise<string>;

export const defaultFetchPluginText: FetchPluginText = async (target, signal) => {
  const response = await fetch(target, { signal });
  if (response.status === 404) throw new AppError('not_found');
  if (!response.ok) throw new AppError('network');
  const text = await response.text();
  if (text.length > REMOTE_TEXT_MAX) throw new AppError('invalid_manifest');
  return text;
};

/**
 * Fetches a remote plugin manifest and resolves any external `commands/<name>.md` or
 * `skills/<name>/SKILL.md` references relative to the manifest URL, inlining their text so
 * `parsePluginManifest` can validate and install folder-structured remote plugins.
 */
export async function fetchRemoteManifestWithFiles(
  manifestUrl: string,
  fetchText: FetchPluginText,
): Promise<string> {
  const text = await fetchText(manifestUrl, AbortSignal.timeout(8_000));
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return text;
  const record = { ...(parsed as Record<string, unknown>) };
  const baseUrl = manifestUrl.slice(0, manifestUrl.lastIndexOf('/') + 1);
  let mutated = false;

  if (Array.isArray(record.commands)) {
    const resolved: unknown[] = [];
    for (const entry of record.commands) {
      if (typeof entry === 'string') {
        const md = await fetchText(
          new URL(`commands/${entry}.md`, baseUrl).toString(),
          AbortSignal.timeout(8_000),
        );
        resolved.push({ name: entry, prompt: md });
        mutated = true;
      } else if (
        entry &&
        typeof entry === 'object' &&
        !Array.isArray(entry) &&
        typeof (entry as Record<string, unknown>).name === 'string' &&
        typeof (entry as Record<string, unknown>).prompt !== 'string'
      ) {
        const obj = entry as Record<string, unknown>;
        const md = await fetchText(
          new URL(`commands/${String(obj.name)}.md`, baseUrl).toString(),
          AbortSignal.timeout(8_000),
        );
        resolved.push({ ...obj, prompt: md });
        mutated = true;
      } else {
        resolved.push(entry);
      }
    }
    record.commands = resolved;
  }

  if (Array.isArray(record.skills)) {
    const resolved: unknown[] = [];
    for (const entry of record.skills) {
      if (typeof entry === 'string') {
        const md = await fetchText(
          new URL(`skills/${entry}/SKILL.md`, baseUrl).toString(),
          AbortSignal.timeout(8_000),
        );
        resolved.push({ name: entry, instructions: md });
        mutated = true;
      } else if (
        entry &&
        typeof entry === 'object' &&
        !Array.isArray(entry) &&
        typeof (entry as Record<string, unknown>).name === 'string' &&
        typeof (entry as Record<string, unknown>).instructions !== 'string'
      ) {
        const obj = entry as Record<string, unknown>;
        const md = await fetchText(
          new URL(`skills/${String(obj.name)}/SKILL.md`, baseUrl).toString(),
          AbortSignal.timeout(8_000),
        );
        resolved.push({ ...obj, instructions: md });
        mutated = true;
      } else {
        resolved.push(entry);
      }
    }
    record.skills = resolved;
  }

  return mutated ? JSON.stringify(record) : text;
}
