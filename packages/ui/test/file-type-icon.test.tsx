import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render, waitFor } from '@solidjs/testing-library';
import {
  CATPPUCCIN_FILE_EXTENSIONS,
  CATPPUCCIN_FILE_NAMES,
  CATPPUCCIN_FOLDER_NAMES,
  CATPPUCCIN_SVGS,
} from '../src/primitives/icon/catppuccin/icons.generated';
import { FileTypeIcon, FolderTypeIcon } from '../src/primitives/icon/FileTypeIcon';
import {
  fileIconSvg,
  folderIconSvg,
  preloadFileIcons,
} from '../src/primitives/icon/file-icon-theme';

afterEach(() => cleanup());

/** The vendored markup for an icon name, or null (the resolver's 'nothing yet' value). */
const svgOf = (name: string | undefined): string | null =>
  name === undefined ? null : (CATPPUCCIN_SVGS[name] ?? null);

/** Resolves once the lazily loaded icon set is in (the module is cached after the first load). */
async function iconsLoaded(): Promise<void> {
  preloadFileIcons();
  await waitFor(() => expect(fileIconSvg('a.ts')).not.toBeNull());
}

describe('FileTypeIcon / FolderTypeIcon (vendored Catppuccin icons)', () => {
  test('the vendored set is complete and themed only through --ura-ctp-* variables', () => {
    expect(CATPPUCCIN_SVGS._file).toBeDefined();
    expect(CATPPUCCIN_SVGS._folder).toBeDefined();
    expect(CATPPUCCIN_SVGS._folder_open).toBeDefined();
    for (const map of [
      CATPPUCCIN_FILE_NAMES,
      CATPPUCCIN_FILE_EXTENSIONS,
      CATPPUCCIN_FOLDER_NAMES,
    ]) {
      for (const icon of Object.values(map)) expect(CATPPUCCIN_SVGS[icon]).toBeDefined();
    }
    const ids = new Set<string>();
    for (const [name, svg] of Object.entries(CATPPUCCIN_SVGS)) {
      expect(svg.startsWith('<svg')).toBe(true);
      expect(svg).not.toMatch(/--vscode-|<script|\son[a-z]+=/i);
      // Visible strokes and fills come only from --ura-ctp-*; a literal color may only sit in a
      // definition that is never painted as such (a clip shape, an alpha mask, a gradient stop).
      const painted = svg.replace(/<defs>.*?<\/defs>|<mask\b.*?<\/mask>/g, '');
      expect(painted).not.toMatch(/#[0-9a-f]{3,8}\b/i);
      // Inlined into one document, every id must be unique to its icon.
      for (const match of svg.matchAll(/\bid="([^"]+)"/g)) {
        const id = match[1] ?? '';
        expect(id.startsWith(`ctp-${name}-`)).toBe(true);
        expect(ids.has(id)).toBe(false);
        ids.add(id);
      }
    }
  });

  test('a file name wins over its extension, and the longest dotted extension wins', async () => {
    await iconsLoaded();
    const byName = CATPPUCCIN_FILE_NAMES['package.json'];
    expect(byName).toBeDefined();
    expect(fileIconSvg('apps/web/package.json')).toBe(svgOf(byName));
    expect(fileIconSvg('src/AppShell.TSX')).toBe(svgOf(CATPPUCCIN_FILE_EXTENSIONS.tsx));
    const compound = CATPPUCCIN_FILE_EXTENSIONS['d.ts'];
    if (compound) expect(fileIconSvg('types/env.d.ts')).toBe(svgOf(compound));
    expect(fileIconSvg('notes.unknown-ext')).toBe(svgOf('_file'));
    expect(fileIconSvg('Makefile-like')).toBe(svgOf('_file'));
  });

  test('known folders get their own icon, open and closed; others the plain folder', async () => {
    await iconsLoaded();
    const src = CATPPUCCIN_FOLDER_NAMES.src;
    expect(src).toBeDefined();
    expect(folderIconSvg('packages/ui/src', false)).toBe(svgOf(src));
    expect(folderIconSvg('packages/ui/src', true)).toBe(svgOf(`${src}_open`) ?? svgOf(src));
    expect(folderIconSvg('some-random-folder', false)).toBe(svgOf('_folder'));
    expect(folderIconSvg('some-random-folder', true)).toBe(svgOf('_folder_open'));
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
