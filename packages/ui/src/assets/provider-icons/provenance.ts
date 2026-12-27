import {
  ICON_MANIFEST,
  type IconManifestEntry,
  type IconUpstream,
  LOBE_ICONS,
  manifestAssetFiles,
} from './manifest';

/**
 * Renders `PROVENANCE.md` from the icon manifest. Pure (no file IO) so the generator script
 * (`bun scripts/gen-icon-provenance.ts`) and the drift test share one implementation.
 */

const SAFETY_NOTE =
  'Files were downloaded or adapted verbatim as monochrome `currentColor` SVGs. Each was checked for `<script>`, event-handler attributes, `href`/`src`/`url()` external references, `<!ENTITY>` declarations, `<style>`, `<image>` and `<foreignObject>`; none were found. `xiaomimimo.svg` is cropped to its first two letters, so it stays readable at small sizes.';

const WRAP_WIDTH = 80;

function baseName(file: string): string {
  return file.replace(/\.svg$/i, '');
}

function baseOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function upstreamFileLabel(upstream: IconUpstream, file: string): string {
  if (upstream.kind === 'orca') return 'orca agent-icon-glyphs';
  if (upstream.kind === 'acp-registry') return `${baseName(file)}/icon.svg`;
  // The whole path is in the list above the table.
  return upstream.kind === 'vendor' ? baseOf(upstream.path) : `icons/${file}`;
}

function joinWithAnd(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}

function wrap(text: string, width = WRAP_WIDTH): string {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines.join('\n');
}

function unique<T>(items: readonly T[]): T[] {
  return [...new Set(items)];
}

interface AssetRow {
  readonly file: string;
  readonly upstream: IconUpstream;
  readonly ids: string;
}

function assetRows(manifest: readonly IconManifestEntry[]): AssetRow[] {
  return manifestAssetFiles(manifest)
    .sort((a, b) => (baseName(a) < baseName(b) ? -1 : baseName(a) > baseName(b) ? 1 : 0))
    .map((file) => {
      const mono = manifest.filter((entry) => entry.file === file);
      const color = manifest.filter((entry) => entry.colorFile === file);
      const owner = mono[0] ?? color[0];
      if (!owner) throw new Error(`no manifest entry references ${file}`);
      const ids = [
        ...(mono.length ? [mono.map((entry) => entry.id).join(', ')] : []),
        ...(color.length ? [`${color.map((entry) => entry.id).join(', ')} (color)`] : []),
      ].join(', ');
      return { file, upstream: owner.upstream, ids };
    });
}

function renderTable(header: readonly string[], rows: readonly (readonly string[])[]): string {
  const widths = header.map((cell, col) =>
    Math.max(cell.length, ...rows.map((row) => (row[col] ?? '').length)),
  );
  const line = (cells: readonly string[]) =>
    `| ${cells.map((cell, col) => cell.padEnd(widths[col] ?? 0)).join(' | ')} |`;
  return [line(header), line(widths.map((w) => '-'.repeat(w))), ...rows.map(line)].join('\n');
}

function renderPrimarySource(upstream: IconUpstream): string {
  const fetched = [upstream.ref && `${upstream.ref} at fetch time`, upstream.fetchedAt]
    .filter(Boolean)
    .join(', ');
  const copyright = upstream.copyright ? `, copyright ${upstream.copyright}` : '';
  return [
    `Source: ${upstream.repo}`,
    `Upstream commit: \`${upstream.commit ?? 'not recorded'}\`${fetched ? ` (${fetched})` : ''}`,
    `Upstream path: \`${upstream.path}\``,
    `License: ${upstream.license}${copyright}. Full text in [LICENSE](./LICENSE).`,
  ].join('\n');
}

function renderAdditionalSources(
  rows: readonly AssetRow[],
  manifest: readonly IconManifestEntry[],
): string[] {
  const others = unique(rows.map((row) => row.upstream)).filter((up) => up !== LOBE_ICONS);
  if (others.length === 0) return [];
  const kinds = unique(
    manifest.filter((entry) => entry.upstream !== LOBE_ICONS).map((entry) => entry.kind),
  );
  const licenses = unique(others.flatMap((up) => up.license ?? [])).join('/');
  const heading = `Additional ${licenses}-licensed monochrome ${kinds.join(' / ')} marks:`;
  const bullets = others.map((up) => {
    // Manifest order, so the list reads like the catalog.
    const files = unique(
      manifest
        .filter((entry) => entry.upstream === up)
        .flatMap((entry) => [entry.file, ...(entry.colorFile ? [entry.colorFile] : [])]),
    );
    const commit = up.commit ? `, commit \`${up.commit}\`` : '';
    if (!up.license)
      return `- ${files.map((f) => `\`${f}\``).join(', ')}: ${up.name}'s own mark, reduced to one color, from its website (\`${up.repo}\`, ${up.path}, ${up.fetchedAt}). Published without a license; see the trademark notice.`;
    return `- ${files.map((f) => `\`${f}\``).join(', ')}: adapted from ${up.name} (\`${up.repo}\`, \`${up.path}\`${commit}, ${up.license} License).`;
  });
  return [heading, '', ...bullets, ''];
}

function renderTrademarkNotice(manifest: readonly IconManifestEntry[]): string {
  const owners = joinWithAnd(unique(manifest.map((entry) => entry.owner)));
  const licensed = manifest.map((entry) => entry.upstream).filter((up) => up.license);
  const sources = unique(licensed.map((up) => up.shortName)).join(' / ');
  const licenses = unique(licensed.map((up) => up.license)).join(' and ');
  return wrap(
    `The marks are trademarks or registered trademarks of their respective owners (${owners}). The ${licenses} licenses cover the ${sources} icon files and do not grant any rights in these marks. They are shown only to identify the provider or coding CLI a user configures; no endorsement or affiliation is implied.`,
  );
}

export function renderProvenance(manifest: readonly IconManifestEntry[] = ICON_MANIFEST): string {
  const rows = assetRows(manifest);
  const table = renderTable(
    ['Asset file', 'Upstream file', 'Catalog provider / harness ids'],
    rows.map((row) => [row.file, upstreamFileLabel(row.upstream, row.file), row.ids]),
  );
  return [
    '# Provider icon provenance',
    '',
    renderPrimarySource(LOBE_ICONS),
    '',
    ...renderAdditionalSources(rows, manifest),
    SAFETY_NOTE,
    '',
    table,
    '',
    '## Trademark notice',
    '',
    renderTrademarkNotice(manifest),
    '',
  ].join('\n');
}
