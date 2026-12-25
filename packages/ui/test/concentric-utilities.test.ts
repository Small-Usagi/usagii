import { beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from 'tailwindcss';
import { readStyles } from './helpers/read-styles';

const UI_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = resolve(UI_ROOT, 'src/styles/index.css');
const requireFromUi = createRequire(resolve(UI_ROOT, 'package.json'));

/** Compiles the real stylesheet with the installed Tailwind v4 and builds the given candidates. */
async function build(candidates: readonly string[]): Promise<string> {
  const compiler = await compile(readFileSync(ENTRY, 'utf8'), {
    base: dirname(ENTRY),
    async loadStylesheet(id: string, base: string) {
      const path = id.startsWith('.') ? resolve(base, id) : requireFromUi.resolve(id);
      return { path, base: dirname(path), content: readFileSync(path, 'utf8') };
    },
  });
  return compiler.build([...candidates]);
}

/** The declaration block of the first rule whose selector is exactly `selector`. */
function ruleBody(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start === -1) throw new Error(`no rule for ${selector}`);
  const open = css.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0)
        return css
          .slice(open + 1, i)
          .replace(/\s+/g, ' ')
          .trim();
    }
  }
  throw new Error(`unterminated rule for ${selector}`);
}

describe('concentric corner @utility rules (Tailwind v4)', () => {
  let css = '';

  beforeAll(async () => {
    css = await build([
      'concentric-panel',
      'concentric-floating',
      'concentric-control',
      'concentric-p-1.5',
      'concentric-p-5',
      'concentric-p-[6px]',
      'rounded-concentric',
    ]);
  });

  test('context utilities set the outer radius from --ura-radius-* and no layout', () => {
    for (const [cls, token] of [
      ['concentric-panel', '--ura-radius-panel'],
      ['concentric-floating', '--ura-radius-floating'],
      ['concentric-control', '--ura-radius-control'],
    ] as const) {
      const body = ruleBody(css, `.${cls}`);
      expect(body).toContain(`--ura-r-outer: var(${token});`);
      expect(body).toContain('--ura-r-pad: var(--ura-r-pad-self);');
      expect(body).toContain('--ura-r-border: var(--ura-hairline);');
      expect(body).not.toMatch(/(^|[ ;])(padding|margin|border-radius|display)\s*:/);
    }
  });

  test('concentric-p-* sets padding and the inset from one value', () => {
    expect(ruleBody(css, '.concentric-p-1\\.5')).toBe(
      '--ura-r-pad-self: var(--ura-space-1_5); --ura-r-pad: var(--ura-space-1_5); padding: var(--ura-space-1_5);',
    );
    expect(ruleBody(css, '.concentric-p-5')).toContain('padding: var(--ura-space-5);');
    expect(ruleBody(css, '.concentric-p-\\[6px\\]')).toBe(
      '--ura-r-pad-self: 6px; --ura-r-pad: 6px; padding: 6px;',
    );
  });

  test('rounded-concentric computes outer - pad - border, clamped at zero', () => {
    expect(ruleBody(css, '.rounded-concentric')).toBe(
      'border-radius: max( var(--ura-space-0), calc( var(--ura-r-outer, var(--ura-radius-panel)) - var(--ura-r-pad, var(--ura-space-0)) - var(--ura-r-border, var(--ura-hairline)) ) );',
    );
  });

  test('the own inset is a non-inheriting registered length', () => {
    expect(ruleBody(css, '@property --ura-r-pad-self')).toBe(
      'syntax: "<length>"; inherits: false; initial-value: 0px;',
    );
  });

  test('no context utility reads --ura-r-outer inside its own declaration (no cycle)', () => {
    for (const cls of ['concentric-panel', 'concentric-floating', 'concentric-control']) {
      expect(ruleBody(css, `.${cls}`)).not.toMatch(/--ura-r-outer:[^;]*--ura-r-outer/);
    }
  });

  test('corners="concentric" rows use the concentric radius, after the 8px row rule', () => {
    const rowRule = css.indexOf('[role="listbox"] [role="option"] {');
    const concentricRule = css.indexOf(
      '[data-corners="concentric"] :is([role="menuitem"], [role="menuitemradio"], [role="option"]) {',
    );
    expect(rowRule).toBeGreaterThan(-1);
    expect(concentricRule).toBeGreaterThan(rowRule);
    expect(
      ruleBody(
        css,
        '[data-corners="concentric"] :is([role="menuitem"], [role="menuitemradio"], [role="option"])',
      ),
    ).toBe(ruleBody(css, '.rounded-concentric'));
  });

  test('every surface that publishes a radius context keeps its inset equal to its block padding', () => {
    // Source text: a rule that pads a popover surface or a SectionCard must also publish the inset
    // it really has, or rounded-concentric children inherit a stale one.
    const source = readStyles(ENTRY).replace(/\/\*[\s\S]*?\*\//g, '');
    const firstToken = (value: string) => value.trim().match(/^(var\([^)]*\)|\S+)/)?.[1];
    const checked: string[] = [];
    for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = match[1]?.trim() ?? '';
      const body = match[2] ?? '';
      // Only rules whose subject (last compound) is the surface itself, not its children.
      const subjects = selector
        .replace(/\([^()]*(?:\([^()]*\)[^()]*)*\)/g, '')
        .split(',')
        .map(
          (part) =>
            part
              .trim()
              .split(/[\s>+~]+/)
              .at(-1) ?? '',
        );
      if (!subjects.some((subject) => /data-popover-surface="true"|\.ura-ctx-card/.test(subject)))
        continue;
      const padding = body.match(/(?:^|[;\s])padding:\s*([^;]+);/)?.[1];
      if (padding === undefined) continue;
      const inset = body.match(/--ura-r-pad:\s*([^;]+);/)?.[1];
      checked.push(selector);
      expect({ selector, inset: inset && firstToken(inset) }).toEqual({
        selector,
        inset: firstToken(padding),
      });
    }
    expect(checked.length).toBeGreaterThanOrEqual(8);
  });
});
