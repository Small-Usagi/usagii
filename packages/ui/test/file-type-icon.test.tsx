import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render, waitFor } from '@solidjs/testing-library';
import { FileTypeIcon, FolderTypeIcon } from '../src/primitives/icon/FileTypeIcon';
import {
  fileIconSvg,
  folderIconSvg,
  preloadFileIcons,
} from '../src/primitives/icon/file-icon-theme';
import {
  MATERIAL_FILE_EXTENSIONS,
  MATERIAL_FILE_NAMES,
  MATERIAL_FOLDER_NAMES,
  MATERIAL_SVGS,
} from '../src/primitives/icon/material/icons.generated';

afterEach(() => cleanup());

/** The vendored markup for an icon name, or null (the resolver's 'nothing yet' value). */
const svgOf = (name: string | undefined): string | null =>
  name === undefined ? null : (MATERIAL_SVGS[name] ?? null);

/** Resolves once the lazily loaded icon set is in (the module is cached after the first load). */
async function iconsLoaded(): Promise<void> {
  preloadFileIcons();
  await waitFor(() => expect(fileIconSvg('a.ts')).not.toBeNull());
}

describe('FileTypeIcon / FolderTypeIcon (vendored Material icons, Catppuccin palette)', () => {
  test('the vendored set is complete and themed only through --ura-ctp-* variables', () => {
    expect(MATERIAL_SVGS.file).toBeDefined();
    expect(MATERIAL_SVGS.folder).toBeDefined();
    expect(MATERIAL_SVGS['folder-open']).toBeDefined();
    for (const map of [MATERIAL_FILE_NAMES, MATERIAL_FILE_EXTENSIONS, MATERIAL_FOLDER_NAMES]) {
      for (const icon of Object.values(map)) expect(MATERIAL_SVGS[icon]).toBeDefined();
    }
    const ids = new Set<string>();
    for (const [name, svg] of Object.entries(MATERIAL_SVGS)) {
      expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
      expect(svg).not.toMatch(/--vscode-|<script|\son[a-z]+=/i);
      // Solid shapes, no literal colors: every paint is a var(--ura-ctp-*) token.
      expect(svg).not.toMatch(/#[0-9a-f]{3,8}\b/i);
      for (const match of svg.matchAll(/var\((--ura-[a-z0-9-]+)\)/g)) {
        expect(match[1]).toMatch(
          /^--ura-ctp-(?:(?:rosewater|flamingo|pink|mauve|red|maroon|peach|yellow|green|teal|sky|sapphire|blue|lavender|text|overlay1)|folder-(?:rosewater|flamingo|pink|mauve|red|maroon|peach|yellow|green|teal|sky|sapphire|blue|lavender|gray)(?:-glyph)?)$/,
        );
      }
      // Inlined into one document, every id must be unique to its icon.
      for (const match of svg.matchAll(/\bid="([^"]+)"/g)) {
        const id = match[1] ?? '';
        expect(id.startsWith(`mti-${name}-`)).toBe(true);
        expect(ids.has(id)).toBe(false);
        ids.add(id);
      }
    }
  });

  test('folders use the solid folder tokens, files the accent / neutral tokens', () => {
    expect(MATERIAL_SVGS['folder-src']).toContain('var(--ura-ctp-folder-');
    expect(MATERIAL_SVGS['folder-src']).toContain('-glyph)');
    expect(MATERIAL_SVGS.folder).toContain('var(--ura-ctp-folder-gray)');
    const tsx = MATERIAL_SVGS[MATERIAL_FILE_EXTENSIONS.tsx ?? ''];
    expect(tsx).toBeDefined();
    expect(tsx).not.toContain('--ura-ctp-folder-');
    expect(tsx).toContain('var(--ura-ctp-');
  });

  test('a file name wins over its extension, and the longest dotted extension wins', async () => {
    await iconsLoaded();
    const byName = MATERIAL_FILE_NAMES['package.json'];
    expect(byName).toBeDefined();
    expect(fileIconSvg('apps/web/package.json')).toBe(svgOf(byName));
    expect(fileIconSvg('src/AppShell.TSX')).toBe(svgOf(MATERIAL_FILE_EXTENSIONS.tsx));
    const compound = MATERIAL_FILE_EXTENSIONS['d.ts'];
    expect(compound).toBeDefined();
    expect(fileIconSvg('types/env.d.ts')).toBe(svgOf(compound));
    expect(fileIconSvg('notes.unknown-ext')).toBe(svgOf('file'));
    expect(fileIconSvg('Makefile-like')).toBe(svgOf('file'));
  });

  test('known folders get their own icon; only the plain folder has an open variant', async () => {
    await iconsLoaded();
    const src = MATERIAL_FOLDER_NAMES.src;
    expect(src).toBeDefined();
    expect(folderIconSvg('packages/ui/src', false)).toBe(svgOf(src));
    expect(folderIconSvg('packages/ui/src', true)).toBe(svgOf(src));
    expect(folderIconSvg('.github', false)).toBe(svgOf(MATERIAL_FOLDER_NAMES['.github']));
    expect(folderIconSvg('some-random-folder', false)).toBe(svgOf('folder'));
    expect(folderIconSvg('some-random-folder', true)).toBe(svgOf('folder-open'));
  });

  test('renders the inline SVG once loaded, decorative only', async () => {
    await iconsLoaded();
    const view = render(() => (
      <div>
        <FileTypeIcon path="index.css" />
        <FolderTypeIcon path="docs" open />
      </div>
    ));
    const icons = view.container.querySelectorAll('.ura-file-icon');
    expect(icons.length).toBe(2);
    for (const icon of icons) {
      expect(icon.getAttribute('aria-hidden')).toBe('true');
      expect(icon.querySelector('svg')).not.toBeNull();
    }
  });
});
