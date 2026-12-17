import { createSyncedSignal } from '../../lib/sync-signal';

type IconModule = typeof import('./catppuccin/icons.generated');

/** The vendored icon set, loaded on first use (it is ~0.5 MB of SVG markup, kept out of startup). */
const [iconModule, setIconModule] = createSyncedSignal<IconModule | null>(null);
let loading: Promise<void> | null = null;

/** Starts loading the icon set once; a failed load can retry on the next request. */
export function preloadFileIcons(): void {
  if (loading || iconModule()) return;
  loading = import('./catppuccin/icons.generated')
    .then((mod) => {
      setIconModule(mod);
    })
    .catch(() => {
      loading = null;
    });
}

const baseName = (path: string): string => (path.split(/[\\/]/).pop() ?? '').toLowerCase();

/**
 * Inline SVG markup for a file, or null while the set is still loading. Order: the exact file name
 * (`package.json`, `.gitignore`, `cargo.toml`), then the longest dotted extension (`d.ts` before
 * `ts`, `test.tsx` before `tsx`), then the plain file icon. Reactive: re-reads once the set loads.
 */
export function fileIconSvg(path: string): string | null {
  const mod = iconModule();
  if (!mod) {
    preloadFileIcons();
    return null;
  }
  const name = baseName(path);
  const byName = mod.CATPPUCCIN_FILE_NAMES[name];
  if (byName) return mod.CATPPUCCIN_SVGS[byName] ?? null;
  for (let dot = name.indexOf('.'); dot >= 0; dot = name.indexOf('.', dot + 1)) {
    const icon = mod.CATPPUCCIN_FILE_EXTENSIONS[name.slice(dot + 1)];
    if (icon) return mod.CATPPUCCIN_SVGS[icon] ?? null;
  }
  return mod.CATPPUCCIN_SVGS._file ?? null;
}

/**
 * Inline SVG markup for a folder (open or closed), or null while the set is still loading. Known
 * folder names (`src`, `docs`, `tests`, `.github`, ...) get their own icon; everything else the
 * plain folder. An open variant falls back to the closed one when the set has none.
 */
export function folderIconSvg(path: string, open: boolean): string | null {
  const mod = iconModule();
  if (!mod) {
    preloadFileIcons();
    return null;
  }
  const icon = mod.CATPPUCCIN_FOLDER_NAMES[baseName(path)] ?? '_folder';
  return (
    (open ? mod.CATPPUCCIN_SVGS[`${icon}_open`] : undefined) ?? mod.CATPPUCCIN_SVGS[icon] ?? null
  );
}
