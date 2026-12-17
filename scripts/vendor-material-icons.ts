/**
 * Vendors the Material Icon Theme (MIT) file and folder icons into
 * `packages/ui/src/primitives/icon/material/` as one generated module `FileTypeIcon` loads lazily.
 *
 * The icons are the solid Material shapes, recolored to the app's Catppuccin palette:
 * - file icons use `--ura-ctp-*` accent tokens and the neutral `--ura-ctp-text` / `--ura-ctp-overlay1`;
 * - folder bodies use `--ura-ctp-folder-<color>` and their glyphs `--ura-ctp-folder-<color>-glyph`
 *   (defined per theme in `styles/tokens.css`).
 * Clone icons are resolved from their base SVG, and the generic `file` / `folder` / `folder-open`
 * icons are built from upstream's own templates (upstream generates them at build time).
 *
 * Run: `bun scripts/vendor-material-icons.ts` (network). Bump `REF` to update, then review the diff.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO = 'PKief/vscode-material-icon-theme';
const REF = '8d12ab25bf8ba6ba0de82496c8e0462f3538875c';
const OUT_DIR = resolve(import.meta.dir, '../packages/ui/src/primitives/icon/material');
const RAW = `https://raw.githubusercontent.com/${REPO}/${REF}`;

type CloneOptions = { base: string; color: string };
type FileIcon = {
  name: string;
  fileExtensions?: string[];
  fileNames?: string[];
  disabled?: boolean;
  enabledFor?: string[];
  clone?: CloneOptions;
};
type FolderIcon = {
  name: string;
  folderNames?: string[];
  disabled?: boolean;
  enabledFor?: string[];
  clone?: CloneOptions;
};

async function text(path: string): Promise<string> {
  const res = await fetch(`${RAW}/${path}`);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return await res.text();
}

/** The upstream definitions are TypeScript modules; import them from a temp copy of the needed files. */
async function importDefinitions(): Promise<{
  fileIcons: { defaultIcon: { name: string }; icons: FileIcon[] };
  folderIcons: { name: string; defaultIcon: { name: string }; icons?: FolderIcon[] }[];
}> {
  const dir = mkdtempSync(join(tmpdir(), 'mti-icons-'));
  const files = [
    'src/core/icons/fileIcons.ts',
    'src/core/icons/folderIcons.ts',
    'src/core/models/icons/iconPack.ts',
    'src/core/models/icons/patterns/patterns.ts',
    'src/core/patterns/patterns.ts',
  ];
  try {
    await Promise.all(
      files.map(async (file) => {
        const target = join(dir, file);
        mkdirSync(join(target, '..'), { recursive: true });
        writeFileSync(target, await text(file));
      }),
    );
    const fileModule = await import(pathToFileURL(join(dir, 'src/core/icons/fileIcons.ts')).href);
    const folderModule = await import(
      pathToFileURL(join(dir, 'src/core/icons/folderIcons.ts')).href
    );
    return { fileIcons: fileModule.fileIcons, folderIcons: folderModule.folderIcons };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- Catppuccin palette -----------------------------------------------------------------------
const TOKENS = {
  rosewater: '#f5e0dc',
  flamingo: '#f2cdcd',
  pink: '#f5c2e7',
  mauve: '#cba6f7',
  red: '#f38ba8',
  maroon: '#eba0ac',
  peach: '#fab387',
  yellow: '#f9e2af',
  green: '#a6e3a1',
  teal: '#94e2d5',
  sky: '#89dceb',
  sapphire: '#74c7ec',
  blue: '#89b4fa',
  lavender: '#b4befe',
} as const;
type TokenName = keyof typeof TOKENS;

const hexRgb = (hex: string): [number, number, number] => {
  const h = hex.replace('#', '');
  const f =
    h.length === 3
      ? h
          .split('')
          .map((c) => c + c)
          .join('')
      : h;
  return [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16)) as [number, number, number];
};
const fullHex = (raw: string): string => {
  const hex = raw.toLowerCase();
  return hex.length === 4 ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}` : hex;
};
const lab = (hex: string): [number, number, number] => {
  const [r0, g0, b0] = hexRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const x = (r0 * 0.4124 + g0 * 0.3576 + b0 * 0.1805) / 0.95047;
  const y = r0 * 0.2126 + g0 * 0.7152 + b0 * 0.0722;
  const z = (r0 * 0.0193 + g0 * 0.1192 + b0 * 0.9505) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
};
const tokenLab = Object.fromEntries(
  Object.entries(TOKENS).map(([name, value]) => [name, lab(value)]),
) as Record<TokenName, [number, number, number]>;
const luminance = (hex: string): number => {
  const [r, g, b] = hexRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const nearestToken = (hex: string): TokenName => {
  const [L, a, b] = lab(hex);
  let best: TokenName = 'blue';
  let bestD = Infinity;
  for (const name of Object.keys(TOKENS) as TokenName[]) {
    const [tL, ta, tb] = tokenLab[name];
    const d = ((L - tL) * 0.5) ** 2 + (a - ta) ** 2 + (b - tb) ** 2;
    if (d < bestD) {
      bestD = d;
      best = name;
    }
  }
  return best;
};
const isGrayHex = (hex: string): boolean => {
  const [r, g, b] = hexRgb(hex);
  return Math.max(r, g, b) - Math.min(r, g, b) < 14;
};

const FAMILY_TOKEN: Record<string, string> = {
  red: 'red',
  pink: 'pink',
  purple: 'mauve',
  'deep purple': 'mauve',
  indigo: 'lavender',
  blue: 'blue',
  'light blue': 'sapphire',
  cyan: 'sky',
  teal: 'teal',
  green: 'green',
  'light green': 'green',
  lime: 'green',
  yellow: 'yellow',
  amber: 'yellow',
  orange: 'peach',
  'deep orange': 'peach',
  brown: 'rosewater',
  gray: 'neutral',
  'blue gray': 'neutral',
};

/** Brand colors that are not in Material's palette (Jenkins, Travis, Vue, Minecraft Fabric, ...). */
const BRAND_OVERRIDES: Record<string, string> = {
  '#41b883': 'green',
  '#35495e': 'neutral',
  '#0d3858': 'blue',
  '#e78724': 'peach',
  '#f0d6b7': 'yellow',
  '#335061': 'blue',
  '#6d6b6d': 'neutral',
  '#dcd9d8': 'neutral',
  '#f7e4cd': 'yellow',
  '#49728b': 'blue',
  '#d33833': 'red',
  '#ef3d3a': 'red',
  '#231f20': 'neutral',
  '#81b0c4': 'sky',
  '#1d1919': 'neutral',
  '#50c5ef': 'sky',
  '#38342a': 'neutral',
  '#dbd0b4': 'yellow',
  '#bcb29c': 'rosewater',
  '#807a6d': 'rosewater',
  '#aea694': 'rosewater',
  '#9a927e': 'rosewater',
  '#c6bca5': 'rosewater',
  '#cb3349': 'red',
  '#f4edae': 'yellow',
  '#e6ccad': 'yellow',
  '#656c67': 'neutral',
  '#e5caa3': 'yellow',
  '#c7b39a': 'rosewater',
  '#ebd599': 'yellow',
  '#2d3136': 'neutral',
  '#edf6fa': 'neutral',
};

const usedColors = new Map<string, string>();

/** Returns an accent token name, `neutral`, or `gray` (folder bodies only). */
function colorCategory(raw: string, colorFamily: Map<string, string>): string {
  const hex = fullHex(raw);
  const override = BRAND_OVERRIDES[hex];
  if (override) return override;
  const family = colorFamily.get(hex);
  const token = family ? FAMILY_TOKEN[family] : undefined;
  if (token === 'neutral' || (!token && isGrayHex(hex))) return 'neutral';
  if (token) return token;
  return nearestToken(hex);
}

function mapFileColor(raw: string, colorFamily: Map<string, string>): string {
  const hex = fullHex(raw);
  const family = colorFamily.get(hex);
  const cat = colorCategory(raw, colorFamily);
  if (cat === 'neutral') {
    const result = luminance(hex) > 0.45 ? 'var(--ura-ctp-text)' : 'var(--ura-ctp-overlay1)';
    usedColors.set(hex, `${family ?? 'gray'} -> ${result}`);
    return result;
  }
  usedColors.set(hex, `${family ?? `?${hex}`} -> ${cat}`);
  return `var(--ura-ctp-${cat})`;
}

// --- Templates (upstream generates these at build time) --------------------------------------
const FILE_TEMPLATE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#90a4ae" d="m8.668 6h3.6641l-3.6641-3.668v3.668m-4.668-4.668h5.332l4 4v8c0 0.73828-0.59375 1.3359-1.332 1.3359h-8c-0.73828 0-1.332-0.59766-1.332-1.3359v-10.664c0-0.74219 0.59375-1.3359 1.332-1.3359m3.332 1.3359h-3.332v10.664h8v-6h-4.668z"/></svg>`;
const FOLDER_TEMPLATE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path id="folder" fill="#90a4ae" d="m6.922 3.768-.644-.536A1 1 0 0 0 5.638 3H2a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V5a1 1 0 0 0-1-1H7.562a1 1 0 0 1-.64-.232"/></svg>`;
const FOLDER_OPEN_TEMPLATE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path id="folder" fill="#90a4ae" d="M14.483 6H4.721a1 1 0 0 0-.949.684L2 12V5h12a1 1 0 0 0-1-1H7.562a1 1 0 0 1-.64-.232l-.644-.536A1 1 0 0 0 5.638 3H2a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h11l2.403-5.606A1 1 0 0 0 14.483 6"/></svg>`;

const sorted = <T>(record: Record<string, T>): Record<string, T> =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

const yml = await text('material-colors.yml');
const colorFamily = new Map<string, string>();
const colorByKey = new Map<string, string>();
for (const line of yml.split('\n')) {
  const match = line.match(/'(#[0-9a-fA-F]{6})'\s*#\s*(.+)/);
  if (!match) continue;
  const hex = (match[1] ?? '').toLowerCase();
  const fm = (match[2] ?? '').trim().match(/^([a-z ]+?)\s+([a-z]?\d+)$/i);
  if (!fm) continue;
  const family = (fm[1] ?? '').trim().toLowerCase();
  colorFamily.set(hex, family);
  colorByKey.set(`${family.replace(/\s+/g, '-')}-${(fm[2] ?? '').toLowerCase()}`, hex);
}
const resolveMaterialColor = (key: string): string | null =>
  key.startsWith('#') ? key.toLowerCase() : (colorByKey.get(key.toLowerCase()) ?? null);

const definitions = await importDefinitions();
const fileNames: Record<string, string> = {};
const fileExtensions: Record<string, string> = {};
const folderNames: Record<string, string> = {};
const clones: Record<string, CloneOptions> = {};
const wanted = new Set<string>(['file', 'folder', 'folder-open']);
const hasPack = (icon: { enabledFor?: string[] }) =>
  !icon.enabledFor || icon.enabledFor.includes('angular');
const noteClone = (name: string, clone?: CloneOptions) => {
  if (!clone) return;
  clones[name] = clone;
  wanted.add(clone.base);
};
for (const icon of definitions.fileIcons.icons) {
  if (icon.disabled || !hasPack(icon)) continue;
  wanted.add(icon.name);
  noteClone(icon.name, icon.clone);
  for (const name of icon.fileNames ?? []) fileNames[name.toLowerCase()] = icon.name;
  for (const ext of icon.fileExtensions ?? []) fileExtensions[ext.toLowerCase()] = icon.name;
}
wanted.add(definitions.fileIcons.defaultIcon.name);
const specific = definitions.folderIcons.find((theme) => theme.name === 'specific');
if (!specific) throw new Error('no specific folder theme');
wanted.add(specific.defaultIcon.name);
const folderStyles = ['', '.', '_', '-'] as const;
for (const icon of specific.icons ?? []) {
  if (icon.disabled || !hasPack(icon)) continue;
  wanted.add(icon.name);
  noteClone(icon.name, icon.clone);
  for (const name of icon.folderNames ?? []) {
    if (name.includes('/')) continue;
    const lower = name.toLowerCase();
    folderNames[lower] = icon.name;
    for (const style of folderStyles) folderNames[`${style}${lower}`] = icon.name;
    folderNames[`__${lower}__`] = icon.name;
  }
}

// Fetch every distinct SVG body needed (clones read their base's SVG).
const sourceNames = new Set<string>();
for (const name of wanted) {
  const base = clones[name]?.base ?? name;
  if (base !== 'file' && base !== 'folder' && base !== 'folder-open') sourceNames.add(base);
}
const rawSvgs: Record<string, string> = {};
const BATCH = 24;
const allSources = [...sourceNames].sort();
for (let i = 0; i < allSources.length; i += BATCH) {
  const batch = allSources.slice(i, i + BATCH);
  const bodies = await Promise.all(batch.map((name) => text(`icons/${name}.svg`)));
  batch.forEach((name, j) => {
    rawSvgs[name] = bodies[j] ?? '';
  });
}

const hexRe = /#[0-9a-fA-F]{3,8}/;
const bodyFamilies = new Set<string>();
const svgs: Record<string, string> = {};
for (const name of [...wanted].sort()) {
  const isFolder = name === 'folder' || name.startsWith('folder-');
  const clone = clones[name];
  let svg: string;
  if (name === 'file') svg = FILE_TEMPLATE;
  else if (name === 'folder') svg = FOLDER_TEMPLATE;
  else if (name === 'folder-open') svg = FOLDER_OPEN_TEMPLATE;
  else svg = rawSvgs[clone?.base ?? name] ?? '';
  if (!svg) throw new Error(`${name}: missing SVG`);
  svg = svg.replace(/<\?xml[^>]*>/g, '').trim();
  svg = svg.replace(/xlink:href=/g, 'href=');
  svg = svg.replace(/\s+style="[^"]*font-feature-settings[^"]*"/g, '');
  svg = svg.replace(/\s+style="-inkscape-stroke:none"/g, '');
  svg = svg.replace(/\s+color="#[^"]*"/g, '');

  if (isFolder) {
    const cloneHex = clone ? resolveMaterialColor(clone.color) : null;
    if (clone && !cloneHex) throw new Error(`${name}: unknown clone color ${clone.color}`);
    let family = 'gray';
    svg = svg.replace(/<path\b[^>]*\bid="folder"[^>]*>/, (tag) => {
      const fill = tag.match(/\bfill="(#[0-9a-fA-F]{3,8})"/)?.[1];
      if (!fill && !cloneHex) throw new Error(`${name}: folder body without hex fill`);
      const cat = colorCategory(cloneHex ?? fill ?? '', colorFamily);
      family = cat === 'neutral' ? 'gray' : cat;
      return tag.replace(/\bfill="[^"]+"/, `fill="var(--ura-ctp-folder-${family})"`);
    });
    bodyFamilies.add(family);
    svg = svg.replace(
      /\b(fill|stroke|stop-color)="(#[0-9a-fA-F]{3,8})"/g,
      (_m, attr) => `${attr}="var(--ura-ctp-folder-${family}-glyph)"`,
    );
  } else if (clone) {
    const cloneHex = resolveMaterialColor(clone.color);
    if (!cloneHex) throw new Error(`${name}: unknown clone color ${clone.color}`);
    const paint = mapFileColor(cloneHex, colorFamily);
    svg = svg.replace(
      /\b(fill|stroke|stop-color)="(#[0-9a-fA-F]{3,8})"/g,
      (_m, attr) => `${attr}="${paint}"`,
    );
  } else {
    svg = svg.replace(
      /\b(fill|stroke|stop-color)="(#[0-9a-fA-F]{3,8})"/g,
      (_m, attr, color) => `${attr}="${mapFileColor(color, colorFamily)}"`,
    );
  }

  // Ids (clip paths, masks, gradients) are document-global once inlined: prefix them per icon.
  const prefix = `mti-${name}-`;
  svg = svg
    .replace(/\bid="([^"]+)"/g, (_m, id) => `id="${prefix}${id}"`)
    .replace(/url\(#([^)]+)\)/g, (_m, id) => `url(#${prefix}${id})`)
    .replace(/\bhref="#([^"]+)"/g, (_m, id) => `href="#${prefix}${id}"`)
    .replace(/\s+data-mit-no-recolor="true"/g, '')
    .replace(/\s+width="[^"]*"/g, '')
    .replace(/\s+height="[^"]*"/g, '')
    .replace(/\s+xmlns:xlink="[^"]*"/g, '')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/>\s+</g, '><')
    .trim();
  if (!/^<svg\b[^>]*\sxmlns=/.test(svg)) {
    svg = svg.replace(/<svg\b/, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  if (hexRe.test(svg)) throw new Error(`${name}: leftover color ${svg.match(hexRe)?.[0]}`);
  svgs[name] = svg;
}

const keep = <T extends Record<string, string>>(map: T): Record<string, string> =>
  sorted(Object.fromEntries(Object.entries(map).filter(([, icon]) => icon in svgs)));

const colors = [...usedColors.entries()]
  .filter(([, mapped]) => mapped.includes('->'))
  .map(([hex, mapped]) => `${hex}=${mapped.split(' -> ')[1]}`)
  .sort();
const header = `// Generated by scripts/vendor-material-icons.ts from ${REPO}@${REF}.
// Material Icon Theme, MIT License (see ./LICENSE). Do not edit by hand.
// Solid shapes recolored to the app's Catppuccin palette: file icons use --ura-ctp-* accent tokens
// and --ura-ctp-text / --ura-ctp-overlay1; folders use --ura-ctp-folder-<color> for the body and
// --ura-ctp-folder-<color>-glyph for the glyph (defined per theme in styles/tokens.css).
// Folder colors used: ${[...bodyFamilies].sort().join(', ')}.
`;
const moduleSource = `${header}
/** Icon name -> inline SVG markup (solid, colored only through --ura-ctp-* variables). */
export const MATERIAL_SVGS: Readonly<Record<string, string>> = ${JSON.stringify(sorted(svgs), null, 1)};

/** Lowercase file name -> icon name (wins over the extension). */
export const MATERIAL_FILE_NAMES: Readonly<Record<string, string>> = ${JSON.stringify(keep(fileNames), null, 1)};

/** Lowercase extension without the leading dot (may be compound, e.g. "d.ts") -> icon name. */
export const MATERIAL_FILE_EXTENSIONS: Readonly<Record<string, string>> = ${JSON.stringify(keep(fileExtensions), null, 1)};

/** Lowercase folder name -> closed folder icon name ("folder-open" is the generic open one). */
export const MATERIAL_FOLDER_NAMES: Readonly<Record<string, string>> = ${JSON.stringify(keep(folderNames), null, 1)};
`;
mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(join(OUT_DIR, 'icons.generated.ts'), moduleSource);
writeFileSync(join(OUT_DIR, 'LICENSE'), await text('LICENSE'));
console.log(
  `${Object.keys(svgs).length} icons, ${Object.keys(fileNames).length} file names, ` +
    `${Object.keys(fileExtensions).length} extensions, ${Object.keys(folderNames).length} folder names; ` +
    `folder families: ${[...bodyFamilies].sort().join(', ')}; ${colors.length} colors mapped; ` +
    `module ${(moduleSource.length / 1024).toFixed(0)} KB`,
);
