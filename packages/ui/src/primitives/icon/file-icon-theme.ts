import { createSyncedSignal } from '../../lib/sync-signal';

type IconModule = typeof import('./material/icons.generated');

/** The vendored icon set, loaded on first use (it is ~1 MB of SVG markup, kept out of startup). */
const [iconModule, setIconModule] = createSyncedSignal<IconModule | null>(null);
let loading: Promise<void> | null = null;

/** Starts loading the icon set once; a failed load can retry on the next request. */
export function preloadFileIcons(): void {
  if (iconModule() || loading) return;
  loading = import('./material/icons.generated')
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
  const byName = mod.MATERIAL_FILE_NAMES[name];
  if (byName) return mod.MATERIAL_SVGS[byName] ?? null;
  for (let dot = name.indexOf('.'); dot >= 0; dot = name.indexOf('.', dot + 1)) {
    const icon = mod.MATERIAL_FILE_EXTENSIONS[name.slice(dot + 1)];
    if (icon) return mod.MATERIAL_SVGS[icon] ?? null;
  }
  return mod.MATERIAL_SVGS.file ?? null;
}

/**
 * Inline SVG markup for a folder, or null while the set is still loading. Known folder names
 * (`src`, `docs`, `tests`, `.github`, ...) get their own icon; everything else the plain folder,
 * which is the one folder with an open variant (`folder-open`). An open variant falls back to the
 * closed icon when the set has none (specific folders have no open version).
 */
export function folderIconSvg(path: string, open: boolean): string | null {
  const mod = iconModule();
  if (!mod) {
    preloadFileIcons();
    return null;
  }
  const icon = mod.MATERIAL_FOLDER_NAMES[baseName(path)] ?? 'folder';
  const closed = mod.MATERIAL_SVGS[icon];
  if (open) {
    const opened = mod.MATERIAL_SVGS[`${icon}-open`];
    if (opened) return opened;
  }
  return closed ?? null;
}
