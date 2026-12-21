import { registerCustomTheme } from '@pierre/diffs';
import { createSyncedSignal } from './sync-signal';

/** Maximum line length tokenized by Shiki before falling back to plain text for that line. */
export const MAX_SYNTAX_LINE_LENGTH = 1000;

/** Single TextMate token color rule compatible with VS Code themes and Shiki `ThemeRegistration`. */
export interface SyntaxTokenColorRule {
  readonly name?: string;
  readonly scope?: string | readonly string[];
  readonly settings: {
    readonly foreground?: string;
    readonly background?: string;
    readonly fontStyle?: string;
  };
}

/** Serializable Shiki TextMate theme registration for imported VS Code JSONC themes. */
export interface SyntaxThemeRegistration {
  readonly name: string;
  readonly type: 'light' | 'dark';
  readonly colors: Readonly<Record<string, string>>;
  readonly tokenColors: readonly SyntaxTokenColorRule[];
}

/** Serializable syntax theme descriptor passed to the Shiki Web Worker and `@pierre/diffs`. */
export interface SyntaxThemeSpec {
  readonly themeId: string;
  readonly themeDigest: string;
  readonly revision: number;
  readonly cacheKey: string;
  readonly shikiThemeName: string;
  readonly themeType: 'light' | 'dark';
  readonly registration: SyntaxThemeRegistration | null;
}

/** Structural input matching `ResolvedAppearance` without coupling to domain schemas. */
export interface SyntaxThemeSource {
  readonly mode: 'light' | 'dark' | 'hc';
  readonly underlyingPolarity: 'light' | 'dark';
  readonly activeTheme: {
    readonly themeId: string;
    readonly digest: string;
    readonly slotKind: 'light' | 'dark' | 'hc-light' | 'hc-dark';
    readonly tokens: Readonly<Record<string, string>>;
    readonly tokenColors: readonly SyntaxTokenColorRule[];
  } | null;
}

/** Single structured syntax token returned by the Shiki Web Worker (never raw HTML). */
export interface SyntaxToken {
  readonly content: string;
  readonly color?: string;
  readonly fontStyle?: number;
}

/** One physical line of structured syntax tokens. */
export type SyntaxTokenLine = readonly SyntaxToken[];

const PLAIN_TEXT_LANGS = new Set(['', 'text', 'txt', 'plain', 'plaintext', 'none', 'raw']);

const LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  typescript: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  javascript: 'javascript',
  jsx: 'jsx',
  rs: 'rust',
  rust: 'rust',
  py: 'python',
  pyw: 'python',
  pyi: 'python',
  python: 'python',
  yml: 'yaml',
  yaml: 'yaml',
  md: 'markdown',
  markdown: 'markdown',
  mdx: 'mdx',
  sh: 'shellscript',
  bash: 'shellscript',
  zsh: 'shellscript',
  shell: 'shellscript',
  shellscript: 'shellscript',
  ps1: 'powershell',
  psm1: 'powershell',
  pwsh: 'powershell',
  powershell: 'powershell',
  bat: 'bat',
  cmd: 'bat',
  json: 'json',
  jsonc: 'jsonc',
  json5: 'json5',
  toml: 'toml',
  ini: 'ini',
  env: 'dotenv',
  dotenv: 'dotenv',
  css: 'css',
  scss: 'scss',
  sass: 'sass',
  less: 'less',
  html: 'html',
  htm: 'html',
  xml: 'xml',
  svg: 'xml',
  sql: 'sql',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  kotlin: 'kotlin',
  swift: 'swift',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hxx: 'cpp',
  'c++': 'cpp',
  cs: 'csharp',
  csharp: 'csharp',
  rb: 'ruby',
  ruby: 'ruby',
  php: 'php',
  lua: 'lua',
  zig: 'zig',
  dockerfile: 'dockerfile',
  docker: 'dockerfile',
  makefile: 'makefile',
  make: 'makefile',
  mk: 'makefile',
  diff: 'diff',
  patch: 'diff',
  graphql: 'graphql',
  gql: 'graphql',
  prisma: 'prisma',
  vue: 'vue',
  svelte: 'svelte',
  astro: 'astro',
  nix: 'nix',
  r: 'r',
  scala: 'scala',
  dart: 'dart',
  ex: 'elixir',
  exs: 'elixir',
  elixir: 'elixir',
  erl: 'erlang',
  erlang: 'erlang',
  hs: 'haskell',
  haskell: 'haskell',
  ml: 'ocaml',
  ocaml: 'ocaml',
  clj: 'clojure',
  clojure: 'clojure',
  tf: 'terraform',
  hcl: 'hcl',
  proto: 'proto',
  protobuf: 'proto',
  regex: 'regexp',
  regexp: 'regexp',
  wasm: 'wasm',
  wat: 'wasm',
};

const SPECIAL_FILENAMES: Readonly<Record<string, string>> = {
  dockerfile: 'dockerfile',
  makefile: 'makefile',
  gnumakefile: 'makefile',
  cmakelists: 'cmake',
  '.env': 'dotenv',
  '.bashrc': 'shellscript',
  '.zshrc': 'shellscript',
  '.gitignore': 'ini',
  '.gitattributes': 'ini',
  '.editorconfig': 'ini',
  'cargo.lock': 'toml',
  'bun.lock': 'jsonc',
  'tsconfig.json': 'jsonc',
  'jsconfig.json': 'jsonc',
};

/**
 * Normalizes a fence language tag or file extension into a canonical Shiki language ID.
 * Returns `null` for untagged fences or explicit plain text (`txt`, `plaintext`, etc.).
 */
export function normalizeSyntaxLanguage(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let cleaned = raw.trim().toLowerCase();
  if (!cleaned) return null;
  if (cleaned.startsWith('language-')) cleaned = cleaned.slice('language-'.length);
  if (cleaned.startsWith('.')) cleaned = cleaned.slice(1);
  // Strip optional fence metadata after whitespace/braces (e.g. `ts title="foo.ts"`).
  const sepIdx = cleaned.search(/[\s{:,]/);
  if (sepIdx !== -1) cleaned = cleaned.slice(0, sepIdx);
  if (PLAIN_TEXT_LANGS.has(cleaned)) return null;
  if (!/^[a-z0-9_+.-]{1,32}$/.test(cleaned)) return null;
  return LANGUAGE_ALIASES[cleaned] ?? cleaned;
}

/** Infers a canonical Shiki language ID from a file path or filename. */
export function inferSyntaxLanguageFromPath(filePath: string | null | undefined): string | null {
  if (!filePath) return null;
  const normalized = filePath.replaceAll('\\', '/');
  const slash = normalized.lastIndexOf('/');
  const base = (slash === -1 ? normalized : normalized.slice(slash + 1)).toLowerCase();
  if (!base) return null;
  const special = SPECIAL_FILENAMES[base];
  if (special) return special;
  if (base.startsWith('.env.')) return 'dotenv';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return null;
  return normalizeSyntaxLanguage(base.slice(dot + 1));
}

/** Returns `true` when `filePath` is a Markdown document (`.md` or `.markdown`). */
export function isMarkdownFilePath(filePath: string | null | undefined): boolean {
  if (!filePath) return false;
  const lower = filePath.trim().toLowerCase();
  return lower.endsWith('.md') || lower.endsWith('.markdown');
}

function sanitizeThemeSegment(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .slice(0, 48) || 'theme'
  );
}

function buildBuiltinSyntaxTheme(
  mode: 'light' | 'dark' | 'hc',
  underlyingPolarity: 'light' | 'dark',
  revision: number,
): SyntaxThemeSpec {
  if (mode === 'hc') {
    const themeType = underlyingPolarity;
    const themeId = 'high-contrast';
    const themeDigest = `builtin-hc-${themeType}`;
    const shikiThemeName =
      themeType === 'light' ? 'github-light-high-contrast' : 'github-dark-high-contrast';
    return {
      themeId,
      themeDigest,
      revision,
      cacheKey: `${themeId}:${themeDigest}:${revision}`,
      shikiThemeName,
      themeType,
      registration: null,
    };
  }
  if (mode === 'light') {
    const themeId = 'usagii-warm-light';
    const themeDigest = 'builtin-light';
    return {
      themeId,
      themeDigest,
      revision,
      cacheKey: `${themeId}:${themeDigest}:${revision}`,
      shikiThemeName: 'vitesse-light',
      themeType: 'light',
      registration: null,
    };
  }
  const themeId = 'usagii-dark';
  const themeDigest = 'builtin-dark';
  return {
    themeId,
    themeDigest,
    revision,
    cacheKey: `${themeId}:${themeDigest}:${revision}`,
    shikiThemeName: 'vitesse-dark',
    themeType: 'dark',
    registration: null,
  };
}

/**
 * Derives a single {@link SyntaxThemeSpec} from the resolved app appearance.
 * Imported VS Code JSONC themes preserve their TextMate `tokenColors` and mapped editor
 * foreground/background in a custom Shiki registration keyed by `(themeId, digest)`.
 */
export function resolveSyntaxThemeSpec(
  source: SyntaxThemeSource | null,
  revision = 0,
): SyntaxThemeSpec {
  if (!source) {
    return buildBuiltinSyntaxTheme('light', 'light', revision);
  }
  const { activeTheme } = source;
  if (!activeTheme) {
    return buildBuiltinSyntaxTheme(source.mode, source.underlyingPolarity, revision);
  }
  const themeType: 'light' | 'dark' =
    activeTheme.slotKind === 'light' || activeTheme.slotKind === 'hc-light' ? 'light' : 'dark';
  const digestSlice = activeTheme.digest.slice(0, 12) || 'custom';
  const shikiThemeName = `usagii-custom-${sanitizeThemeSegment(activeTheme.themeId)}-${digestSlice}`;
  const colors: Record<string, string> = {};
  const editorBg = activeTheme.tokens['--ura-bg-surface'] ?? activeTheme.tokens['--ura-bg-canvas'];
  const editorFg = activeTheme.tokens['--ura-fg-primary'];
  if (editorBg) colors['editor.background'] = editorBg;
  if (editorFg) colors['editor.foreground'] = editorFg;

  const tokenColors: SyntaxTokenColorRule[] = activeTheme.tokenColors.map((rule) => ({
    ...(rule.name !== undefined ? { name: rule.name } : {}),
    ...(rule.scope !== undefined
      ? { scope: Array.isArray(rule.scope) ? [...rule.scope] : rule.scope }
      : {}),
    settings: {
      ...(rule.settings.foreground !== undefined ? { foreground: rule.settings.foreground } : {}),
      ...(rule.settings.background !== undefined ? { background: rule.settings.background } : {}),
      ...(rule.settings.fontStyle !== undefined ? { fontStyle: rule.settings.fontStyle } : {}),
    },
  }));

  return {
    themeId: activeTheme.themeId,
    themeDigest: activeTheme.digest,
    revision,
    cacheKey: `${activeTheme.themeId}:${activeTheme.digest}:${revision}`,
    shikiThemeName,
    themeType,
    registration: {
      name: shikiThemeName,
      type: themeType,
      colors,
      tokenColors,
    },
  };
}

const registeredPierreThemes = new Set<string>();

/**
 * Registers a custom VS Code TextMate theme with `@pierre/diffs` once per unique
 * `shikiThemeName` so both the Shiki worker and `<PierreFileView />` resolve identical colors.
 */
export function ensurePierreThemeRegistered(spec: SyntaxThemeSpec): void {
  const reg = spec.registration;
  if (!reg) return;
  if (registeredPierreThemes.has(spec.shikiThemeName)) return;
  registeredPierreThemes.add(spec.shikiThemeName);
  registerCustomTheme(
    spec.shikiThemeName,
    async () => ({
      name: reg.name,
      type: reg.type,
      colors: { ...reg.colors },
      tokenColors: reg.tokenColors.map((rule) => ({
        ...(rule.name !== undefined ? { name: rule.name } : {}),
        ...(rule.scope !== undefined
          ? { scope: typeof rule.scope === 'string' ? rule.scope : [...rule.scope] }
          : {}),
        settings: {
          ...(rule.settings.foreground !== undefined
            ? { foreground: rule.settings.foreground }
            : {}),
          ...(rule.settings.background !== undefined
            ? { background: rule.settings.background }
            : {}),
          ...(rule.settings.fontStyle !== undefined ? { fontStyle: rule.settings.fontStyle } : {}),
        },
      })),
    }),
    'textmate',
  );
}

let themeRevision = 0;
const [activeSyntaxTheme, setActiveSyntaxTheme] = createSyncedSignal<SyntaxThemeSpec>(
  buildBuiltinSyntaxTheme('light', 'light', 0),
);

/**
 * @primitive getActiveSyntaxTheme
 * @invariants
 * - Reactive external-store accessor (`createSyncedSignal`) returning the active {@link SyntaxThemeSpec}.
 * - Automatically updates whenever `apply-theme.ts` applies a built-in, custom JSON, or imported VS Code JSONC theme,
 *   including for inactive keep-alive `<PaneContainer />` tabs.
 * @consumers `CodeTokenLines`, `PierreFileView`, `MarkdownStream`, `GenUiCodeSnippet`, `FileExplorerPane`, `GitWorkspace`
 */
export const getActiveSyntaxTheme = activeSyntaxTheme;

/**
 * Publishes the newly resolved appearance into the shared syntax-theme store.
 * Avoids bumping revision when `(themeId, themeDigest, shikiThemeName, themeType)` did not change.
 */
export function setActiveSyntaxThemeFromResolved(
  source: SyntaxThemeSource | null,
): SyntaxThemeSpec {
  const prev = activeSyntaxTheme();
  const candidate = resolveSyntaxThemeSpec(source, prev.revision);
  if (
    prev.themeId === candidate.themeId &&
    prev.themeDigest === candidate.themeDigest &&
    prev.shikiThemeName === candidate.shikiThemeName &&
    prev.themeType === candidate.themeType
  ) {
    return prev;
  }
  themeRevision += 1;
  const next = resolveSyntaxThemeSpec(source, themeRevision);
  ensurePierreThemeRegistered(next);
  setActiveSyntaxTheme(next);
  return next;
}

/** Test hook: resets the active syntax theme store to default light mode. */
export function resetActiveSyntaxThemeForTests(): void {
  themeRevision = 0;
  setActiveSyntaxTheme(buildBuiltinSyntaxTheme('light', 'light', 0));
}

/** Splits source text into plain uncolored token lines (used while pending or on fallback). */
export function plainTextToTokenLines(text: string): readonly SyntaxTokenLine[] {
  const normalized = text.replace(/\r\n/g, '\n');
  const trimmed = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized;
  return trimmed.split('\n').map((line) => (line.length > 0 ? [{ content: line }] : []));
}
