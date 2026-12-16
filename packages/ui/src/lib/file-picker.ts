import { open } from '@tauri-apps/plugin-dialog';

/** Per-call picker options. */
export interface FilePickerOptions {
  /**
   * Extensions the dialog filters to (no dot). Omitted: the theme files (`json`, `jsonc`) the
   * picker was built for. Empty: no filter, every file is pickable (the composer's Attach file).
   */
  readonly extensions?: readonly string[];
}

/**
 * Native single-file picker: resolves the chosen absolute path, or `null` when cancelled.
 *
 * `readBytes`, when present, reads a picked file's bytes so callers can attach its content (the
 * composer turns a picked image into an image part with it). In the Tauri app it is the
 * `read_picked_file` shell command, which reads only a png / jpg / jpeg / webp / gif that the
 * shell's own `pick_attachment_file` dialog returned, once, up to 16 MiB; any other path is
 * refused (`not_picked`). Without it (browser, tests) the composer attaches every picked file,
 * images included, as a `file:` reference.
 */
export type FilePickerFn = ((
  title: string,
  filterLabel: string,
  options?: FilePickerOptions,
) => Promise<string | null>) & {
  readonly readBytes?: (path: string) => Promise<Uint8Array>;
};
export type DirectoryPickerFn = (title: string) => Promise<string | null>;

export interface NativeOpenOptions {
  directory: boolean;
  multiple: false;
  title: string;
  filters?: { name: string; extensions: string[] }[];
}

export type NativeOpenFn = (options: NativeOpenOptions) => Promise<string | null>;

/** Tauri `invoke`, narrowed to the two attachment-picker shell commands. */
export type AttachmentInvokeFn = (
  cmd: 'pick_attachment_file' | 'read_picked_file',
  args: Record<string, unknown>,
) => Promise<unknown>;

const THEME_EXTENSIONS: readonly string[] = ['json', 'jsonc'];

/** The `read_picked_file` binary body as bytes (an `ArrayBuffer` from Tauri's raw response). */
function toBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (Array.isArray(value)) return Uint8Array.from(value as number[]);
  throw new Error('read_picked_file returned no bytes');
}

/**
 * A fresh options object per call: the plugin freezes the object it receives.
 *
 * With `invokeFn` (the Tauri app), an unfiltered pick (`extensions: []`, the composer's Attach
 * file) opens the shell's `pick_attachment_file` dialog instead, and `readBytes` reads its picked
 * images through `read_picked_file`. Filtered picks (the theme import) keep the JS dialog.
 */
export function createFilePicker(
  openFn: NativeOpenFn = open,
  invokeFn?: AttachmentInvokeFn,
): FilePickerFn {
  const pick = async (
    title: string,
    filterLabel: string,
    options?: FilePickerOptions,
  ): Promise<string | null> => {
    const extensions = options?.extensions ?? THEME_EXTENSIONS;
    if (invokeFn && extensions.length === 0) {
      const selected = await invokeFn('pick_attachment_file', { title });
      return typeof selected === 'string' && selected !== '' ? selected : null;
    }
    const selected = await openFn({
      directory: false,
      multiple: false,
      title,
      ...(extensions.length > 0
        ? { filters: [{ name: filterLabel, extensions: [...extensions] }] }
        : {}),
    });
    return selected || null;
  };
  if (!invokeFn) return pick;
  return Object.assign(pick, {
    readBytes: async (path: string): Promise<Uint8Array> =>
      toBytes(await invokeFn('read_picked_file', { path })),
  });
}

/** Native OS directory picker for importing or creating a project folder. */
export function createDirectoryPicker(openFn: NativeOpenFn = open): DirectoryPickerFn {
  return async (title) => {
    const selected = await openFn({
      directory: true,
      multiple: false,
      title,
    });
    return selected || null;
  };
}
