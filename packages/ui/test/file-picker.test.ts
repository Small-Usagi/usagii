import { describe, expect, test } from 'bun:test';
import { imageMediaTypeForPath } from '../src/lib/image-media-type';

describe('imageMediaTypeForPath', () => {
  test('maps the blob-store image extensions case-insensitively; everything else is null', () => {
    expect(imageMediaTypeForPath('C:\\shots\\a.PNG')).toBe('image/png');
    expect(imageMediaTypeForPath('/tmp/b.jpg')).toBe('image/jpeg');
    expect(imageMediaTypeForPath('c.jpeg')).toBe('image/jpeg');
    expect(imageMediaTypeForPath('d.webp')).toBe('image/webp');
    expect(imageMediaTypeForPath('e.gif')).toBe('image/gif');
    expect(imageMediaTypeForPath('f.bmp')).toBeNull();
    expect(imageMediaTypeForPath('g.svg')).toBeNull();
    expect(imageMediaTypeForPath('C:\\dir.png\\notes')).toBeNull();
    expect(imageMediaTypeForPath('.png')).toBeNull();
  });
});

const FILE_PICKER_MODULE_PATH = '../src/lib/file-picker';

const PICKER_TITLE = 'Choose a theme file';
const PICKER_FILTER_LABEL = 'Theme files';
const THEME_EXTENSIONS = ['json', 'jsonc'];

interface NativeOpenFilter {
  name: string;
  extensions: string[];
}

interface NativeOpenOptions {
  directory: boolean;
  multiple: boolean;
  title: string;
  filters: NativeOpenFilter[];
}

type NativeOpenFn = (options: NativeOpenOptions) => Promise<string | null>;
type FilePickerFn = ((
  title: string,
  filterLabel: string,
  options?: { readonly extensions?: readonly string[] },
) => Promise<string | null>) & {
  readonly readBytes?: (path: string) => Promise<Uint8Array>;
};
type InvokeFn = (cmd: string, args: Record<string, unknown>) => Promise<unknown>;

interface FilePickerModule {
  createFilePicker: (openFn: NativeOpenFn, invokeFn?: InvokeFn) => FilePickerFn;
}

async function loadFilePickerModule(): Promise<FilePickerModule> {
  return (await import(FILE_PICKER_MODULE_PATH)) as FilePickerModule;
}

function recordingOpen(result: string | null): {
  calls: NativeOpenOptions[];
  openFn: NativeOpenFn;
} {
  const calls: NativeOpenOptions[] = [];
  const openFn: NativeOpenFn = async (options) => {
    calls.push(options);
    return result;
  };
  return { calls, openFn };
}

describe('createFilePicker', () => {
  test('opens one single-file, non-directory dialog with json/jsonc filter and supplied labels', async () => {
    const { createFilePicker } = await loadFilePickerModule();
    const { calls, openFn } = recordingOpen(null);

    await createFilePicker(openFn)(PICKER_TITLE, PICKER_FILTER_LABEL);

    expect(calls).toHaveLength(1);
    const [options] = calls;
    expect(options?.directory).toBe(false);
    expect(options?.multiple).toBe(false);
    expect(options?.title).toBe(PICKER_TITLE);
    expect(options?.filters).toHaveLength(1);
    expect(options?.filters[0]?.name).toBe(PICKER_FILTER_LABEL);
    expect(options?.filters[0]?.extensions).toEqual(THEME_EXTENSIONS);
  });

  test('custom extensions replace the theme filter; an empty list drops the filter', async () => {
    const { createFilePicker } = await loadFilePickerModule();
    const { calls, openFn } = recordingOpen(null);
    const picker = createFilePicker(openFn);

    await picker(PICKER_TITLE, 'Images', { extensions: ['png', 'jpg'] });
    await picker(PICKER_TITLE, '*', { extensions: [] });

    expect(calls[0]?.filters).toEqual([{ name: 'Images', extensions: ['png', 'jpg'] }]);
    expect(calls[1]?.directory).toBe(false);
    expect(calls[1] && 'filters' in calls[1]).toBe(false);
  });

  test('returns the chosen path string unchanged', async () => {
    const { createFilePicker } = await loadFilePickerModule();
    const chosenPath = 'C:\\themes\\my theme.jsonc';
    const { openFn } = recordingOpen(chosenPath);

    const result = await createFilePicker(openFn)(PICKER_TITLE, PICKER_FILTER_LABEL);

    expect(result).toBe(chosenPath);
  });

  test('returns null when the user cancels the native dialog', async () => {
    const { createFilePicker } = await loadFilePickerModule();
    const { openFn } = recordingOpen(null);

    const result = await createFilePicker(openFn)(PICKER_TITLE, PICKER_FILTER_LABEL);

    expect(result).toBeNull();
  });

  test('propagates a native rejection as a failure, never as a selection', async () => {
    const { createFilePicker } = await loadFilePickerModule();
    const nativeError = new Error('native dialog unavailable');
    const openFn: NativeOpenFn = async () => {
      throw nativeError;
    };

    let outcome: string | null | undefined;
    let failure: unknown;
    try {
      outcome = await createFilePicker(openFn)(PICKER_TITLE, PICKER_FILTER_LABEL);
    } catch (error) {
      failure = error;
    }

    expect(failure).toBe(nativeError);
    expect(outcome).toBeUndefined();
  });

  test('without an invoke port there is no readBytes (browser and tests fall back)', async () => {
    const { createFilePicker } = await loadFilePickerModule();
    const { openFn } = recordingOpen(null);

    expect(createFilePicker(openFn).readBytes).toBeUndefined();
  });

  test('with an invoke port, Attach file uses the shell dialog and readBytes the shell reader', async () => {
    const { createFilePicker } = await loadFilePickerModule();
    const { calls, openFn } = recordingOpen('C:\\themes\\t.json');
    const invokes: { cmd: string; args: Record<string, unknown> }[] = [];
    const invokeFn: InvokeFn = async (cmd, args) => {
      invokes.push({ cmd, args });
      if (cmd === 'pick_attachment_file') return 'C:\\shots\\a.png';
      return new Uint8Array([137, 80, 78, 71]).buffer;
    };
    const picker = createFilePicker(openFn, invokeFn);

    const picked = await picker('Attach file', '*', { extensions: [] });
    const bytes = await picker.readBytes?.('C:\\shots\\a.png');
    const theme = await picker(PICKER_TITLE, PICKER_FILTER_LABEL);

    expect(picked).toBe('C:\\shots\\a.png');
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(Array.from(bytes ?? [])).toEqual([137, 80, 78, 71]);
    expect(invokes).toEqual([
      { cmd: 'pick_attachment_file', args: { title: 'Attach file' } },
      { cmd: 'read_picked_file', args: { path: 'C:\\shots\\a.png' } },
    ]);
    // The theme import keeps the JS dialog and its json/jsonc filter.
    expect(theme).toBe('C:\\themes\\t.json');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.filters[0]?.extensions).toEqual(THEME_EXTENSIONS);
  });

  test('a cancelled shell dialog is null and a refused read rejects', async () => {
    const { createFilePicker } = await loadFilePickerModule();
    const { openFn } = recordingOpen(null);
    const invokeFn: InvokeFn = async (cmd) => {
      if (cmd === 'pick_attachment_file') return null;
      throw 'not_picked';
    };
    const picker = createFilePicker(openFn, invokeFn);

    expect(await picker('Attach file', '*', { extensions: [] })).toBeNull();
    let failure: unknown;
    try {
      await picker.readBytes?.('C:\\secret.png');
    } catch (error) {
      failure = error;
    }
    expect(failure).toBe('not_picked');
  });
});
