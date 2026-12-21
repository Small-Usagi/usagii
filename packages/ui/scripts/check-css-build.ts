import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type UserConfig } from 'vite';
import uiViteConfig from '../vite.config';

const UI_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const INDEX_CSS_PATH = join(UI_ROOT, 'src', 'styles', 'index.css');

interface CssRuleNode {
  readonly prelude: string;
  readonly declarations: ReadonlyMap<string, string>;
  readonly children: readonly CssRuleNode[];
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function normalizeWhitespace(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

function normalizeSelector(selector: string): string {
  return normalizeWhitespace(selector).replace(/'/g, '"');
}

function splitSelectors(prelude: string): string[] {
  return prelude
    .split(',')
    .map((part) => normalizeSelector(part))
    .filter((part) => part.length > 0);
}

function parseDeclarations(body: string): Map<string, string> {
  const declarations = new Map<string, string>();
  let current = '';
  let parenDepth = 0;
  let quote: string | null = null;

  const flush = (chunk: string) => {
    const trimmed = chunk.trim();
    if (!trimmed) return;
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0) return;
    const prop = trimmed.slice(0, colonIdx).trim();
    const val = normalizeWhitespace(trimmed.slice(colonIdx + 1));
    if (prop && val) declarations.set(prop, val);
  };

  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i] ?? '';
    if (quote !== null) {
      current += ch;
      if (ch === quote && body[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
      current += ch;
      continue;
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      current += ch;
      continue;
    }
    if (ch === ';' && parenDepth === 0) {
      flush(current);
      current = '';
      continue;
    }
    current += ch;
  }
  flush(current);
  return declarations;
}

function parseCssBlock(
  css: string,
  startIndex: number,
): { rules: CssRuleNode[]; nextIndex: number } {
  const rules: CssRuleNode[] = [];
  let i = startIndex;
  let buffer = '';
  let quote: string | null = null;

  while (i < css.length) {
    const ch = css[i] ?? '';
    if (quote !== null) {
      buffer += ch;
      if (ch === quote && css[i - 1] !== '\\') quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      buffer += ch;
      i += 1;
      continue;
    }
    if (ch === '}') {
      return { rules, nextIndex: i + 1 };
    }
    if (ch === ';') {
      buffer = '';
      i += 1;
      continue;
    }
    if (ch === '{') {
      const prelude = normalizeWhitespace(buffer);
      buffer = '';
      if (
        prelude.startsWith('@media') ||
        prelude.startsWith('@layer') ||
        prelude.startsWith('@supports')
      ) {
        const nested = parseCssBlock(css, i + 1);
        rules.push({ prelude, declarations: new Map(), children: nested.rules });
        i = nested.nextIndex;
        continue;
      }
      let depth = 1;
      let j = i + 1;
      let bodyQuote: string | null = null;
      while (j < css.length && depth > 0) {
        const inner = css[j] ?? '';
        if (bodyQuote !== null) {
          if (inner === bodyQuote && css[j - 1] !== '\\') bodyQuote = null;
        } else if (inner === '"' || inner === "'") {
          bodyQuote = inner;
        } else if (inner === '{') {
          depth += 1;
        } else if (inner === '}') {
          depth -= 1;
        }
        j += 1;
      }
      const body = css.slice(i + 1, j - 1);
      rules.push({ prelude, declarations: parseDeclarations(body), children: [] });
      i = j;
      continue;
    }
    buffer += ch;
    i += 1;
  }

  return { rules, nextIndex: i };
}

function flattenRules(rules: readonly CssRuleNode[]): CssRuleNode[] {
  const out: CssRuleNode[] = [];
  for (const rule of rules) {
    out.push(rule);
    if (rule.children.length > 0) out.push(...flattenRules(rule.children));
  }
  return out;
}

function hasSelector(rule: CssRuleNode, selector: string): boolean {
  const target = normalizeSelector(selector);
  return splitSelectors(rule.prelude).includes(target);
}

async function main(): Promise<void> {
  const fixtureDir = mkdtempSync(join(tmpdir(), 'usagii-css-fixture-'));
  try {
    const candidatesHtml =
      '<div class="bg-accent-solid text-fg-primary rounded-row rounded-control rounded-floating rounded-panel rounded-pill p-4 font-code shadow-floating bg-element-fill-rest bg-element-fill-hover bg-element-fill-selected h-control-height font-label text-display font-display text-heading-size font-heading font-heading-accent scrollbar-ura rounded-scrollbar w-scrollbar-size ease-spring duration-spring scale-press stroke-icon backdrop-blur-glass-floating backdrop-saturate-glass-floating"></div>\n';
    const normalizedIndexCss = INDEX_CSS_PATH.replace(/\\/g, '/');
    writeFileSync(join(fixtureDir, 'candidates.html'), candidatesHtml, 'utf8');
    writeFileSync(
      join(fixtureDir, 'fixture.css'),
      `@import "${normalizedIndexCss}";\n@source "./candidates.html";\n`,
      'utf8',
    );
    writeFileSync(join(fixtureDir, 'entry.ts'), "import './fixture.css';\n", 'utf8');

    const resolvedBase: UserConfig = uiViteConfig;
    const output = await build({
      ...resolvedBase,
      configFile: false,
      root: fixtureDir,
      logLevel: 'silent',
      build: {
        ...resolvedBase.build,
        write: false,
        cssMinify: false,
        rollupOptions: {
          input: join(fixtureDir, 'entry.ts'),
        },
      },
    });

    const outputs = Array.isArray(output) ? output : [output];
    const cssAssets: string[] = [];
    for (const item of outputs) {
      if ('output' in item) {
        for (const chunk of item.output) {
          if (chunk.type === 'asset' && chunk.fileName.endsWith('.css')) {
            cssAssets.push(
              typeof chunk.source === 'string'
                ? chunk.source
                : new TextDecoder().decode(chunk.source),
            );
          }
        }
      }
    }

    if (cssAssets.length === 0) {
      throw new Error('Vite build emitted no CSS assets');
    }
    const emittedRules = flattenRules(
      parseCssBlock(stripCssComments(cssAssets.join('\n')), 0).rules,
    );
    const findUtilityRule = (selector: string): CssRuleNode | undefined =>
      emittedRules.find((rule) => hasSelector(rule, selector));

    const failures: string[] = [];
    const expectDecl = (selector: string, property: string, variable: string) => {
      const val = findUtilityRule(selector)?.declarations.get(property);
      if (!val || !val.includes(`var(${variable})`)) {
        failures.push(`${selector} -> ${property} expected var(${variable}), got ${String(val)}`);
      }
    };

    const shadowFloating = findUtilityRule('.shadow-floating');
    const shadowValues = [...(shadowFloating?.declarations.values() ?? [])].join(' ');
    if (
      !shadowFloating?.declarations.has('box-shadow') ||
      !shadowValues.includes('var(--ura-elevation-floating)')
    ) {
      failures.push('.shadow-floating missing var(--ura-elevation-floating) box-shadow');
    }

    for (const [selector, property, variable] of [
      ['.bg-accent-solid', 'background-color', '--ura-accent-solid'],
      ['.text-fg-primary', 'color', '--ura-fg-primary'],
      ['.rounded-control', 'border-radius', '--ura-radius-control'],
      ['.p-4', 'padding', '--ura-space-4'],
      ['.font-code', 'font-family', '--ura-font-code'],
      ['.rounded-row', 'border-radius', '--ura-radius-row'],
      ['.rounded-floating', 'border-radius', '--ura-radius-floating'],
      ['.rounded-panel', 'border-radius', '--ura-radius-panel'],
      ['.rounded-pill', 'border-radius', '--ura-radius-pill'],
      ['.rounded-scrollbar', 'border-radius', '--ura-scrollbar-radius'],
      ['.bg-element-fill-rest', 'background-color', '--ura-element-fill-rest'],
      ['.bg-element-fill-hover', 'background-color', '--ura-element-fill-hover'],
      ['.bg-element-fill-selected', 'background-color', '--ura-element-fill-selected'],
      ['.h-control-height', 'height', '--ura-control-height'],
      ['.w-scrollbar-size', 'width', '--ura-scrollbar-size'],
      ['.font-label', 'font-weight', '--ura-label-weight'],
      ['.text-display', 'font-size', '--ura-display-size'],
      ['.font-display', 'font-weight', '--ura-display-weight'],
      ['.text-heading-size', 'font-size', '--ura-heading-size'],
      ['.font-heading', 'font-weight', '--ura-heading-weight'],
      ['.font-heading-accent', 'font-style', '--ura-heading-accent-style'],
      ['.scrollbar-ura', 'scrollbar-width', '--ura-scrollbar-width'],
      ['.scrollbar-ura', 'scrollbar-color', '--ura-scrollbar-thumb'],
      ['.scrollbar-ura', 'scrollbar-color', '--ura-scrollbar-track'],
      ['.ease-spring', 'transition-timing-function', '--ura-motion-spring'],
      ['.duration-spring', 'transition-duration', '--ura-motion-spring-duration'],
      ['.scale-press', 'scale', '--ura-press-scale'],
      ['.stroke-icon', 'stroke-width', '--ura-icon-stroke'],
      ['.backdrop-blur-glass-floating', '--tw-backdrop-blur', '--ura-glass-floating-blur'],
      [
        '.backdrop-saturate-glass-floating',
        '--tw-backdrop-saturate',
        '--ura-glass-floating-saturation',
      ],
    ] as const) {
      expectDecl(selector, property, variable);
    }

    if (failures.length > 0) {
      for (const f of failures) console.error(f);
      process.exit(1);
    }
    console.log('CSS build token utility verification passed.');
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await main();
}
