import type { JSX } from '@solidjs/web';
import { createMemo, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { fileIconSvg, folderIconSvg } from './file-icon-theme';
import { File, Folder, FolderOpen } from './icons';

export interface FileTypeIconProps {
  /** Filename or workspace-relative file path whose extension determines the emblem. */
  readonly path: string;
  readonly class?: string;
}

interface ExtensionBadge {
  readonly label: string;
  readonly tone: 'info' | 'warning' | 'accent' | 'success' | 'error' | 'neutral';
}

function resolveExtensionBadge(path: string): ExtensionBadge | null {
  const base = path.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return null;
  const ext = base.slice(dot + 1);
  switch (ext) {
    case 'ts':
    case 'mts':
    case 'cts':
      return { label: 'TS', tone: 'info' };
    case 'tsx':
      return { label: 'TX', tone: 'info' };
    case 'js':
    case 'mjs':
    case 'cjs':
      return { label: 'JS', tone: 'warning' };
    case 'jsx':
      return { label: 'JX', tone: 'warning' };
    case 'css':
    case 'scss':
    case 'less':
      return { label: '#', tone: 'accent' };
    case 'json':
    case 'jsonc':
    case 'toml':
    case 'yaml':
    case 'yml':
      return { label: '{}', tone: 'warning' };
    case 'md':
    case 'mdx':
      return { label: 'MD', tone: 'neutral' };
    case 'rs':
      return { label: 'RS', tone: 'error' };
    case 'py':
      return { label: 'PY', tone: 'success' };
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'ps1':
      return { label: '$_', tone: 'success' };
    case 'html':
    case 'htm':
    case 'svg':
    case 'xml':
      return { label: '<>', tone: 'accent' };
    default:
      return null;
  }
}

/** Today's extension badge: the stand-in while the icon set loads (and where it cannot). */
function ExtensionBadgeIcon(props: FileTypeIconProps): JSX.Element {
  const badge = () => resolveExtensionBadge(props.path);
  return (
    <Show
      when={badge()}
      fallback={
        <File class={cn('size-3.5 shrink-0 text-fg-muted', props.class)} aria-hidden="true" />
      }
    >
      {(b) => (
        <span class={cn('ura-file-ext-icon', props.class)} data-tone={b().tone} aria-hidden="true">
          {b().label}
        </span>
      )}
    </Show>
  );
}

/**
 * @primitive FileTypeIcon
 * @invariants
 * - Draws the file's icon from the vendored Material Icon Theme set (`material/icons.generated.ts`, MIT),
 *   recolored to Catppuccin: exact file name first, then the longest dotted extension, then the plain file
 *   icon. `16×16px`, solid shapes colored only through `--ura-ctp-*` (Latte on light themes, Mocha on dark /
 *   high contrast, `styles/tokens.css`).
 * - The set loads lazily on first use; until then the extension badge (`.ura-file-ext-icon`) stands in.
 * - Purely decorative (`aria-hidden="true"`), zero imports from `features/*`, `adapters/*`, or domain schemas.
 * @consumers `FileExplorerPane`, `ThinkingBlock`, `InlineDiffBlock` (`ChatInlineBlocks.tsx`), `GenUiCodeSnippet`, `GitWorkspace` (file cards), `ProjectChangesAccordion`, `SideChatPane` and `InlineAttachmentBar` (file chips)
 */
export function FileTypeIcon(props: FileTypeIconProps): JSX.Element {
  // innerHTML is safe here: the markup is the vendored, generated icon set, never names or user input
  // (the path only picks a key into it).
  const svg = createMemo(() => fileIconSvg(props.path));
  return (
    <Show when={svg()} fallback={<ExtensionBadgeIcon path={props.path} class={props.class} />}>
      {(markup) => (
        <span class={cn('ura-file-icon', props.class)} aria-hidden="true" innerHTML={markup()} />
      )}
    </Show>
  );
}

export interface FolderTypeIconProps {
  /** Folder name or workspace-relative path; its last segment picks the icon. */
  readonly path: string;
  /** Draws the open folder variant when one is vendored (the plain folder); expanded in a tree. */
  readonly open?: boolean;
  readonly class?: string;
}

/**
 * @primitive FolderTypeIcon
 * @invariants
 * - Known folder names (`src`, `docs`, `tests`, `.github`, ...) get their own solid Material folder; any
 *   other folder the plain one (with an open variant when `open`). Same `16×16px` size and `--ura-ctp-*`
 *   colors as `<FileTypeIcon />` (`--ura-ctp-folder-*` for the body and glyph).
 * - Until the set loads, the plain `<Folder />` / `<FolderOpen />` glyph stands in.
 * - Purely decorative (`aria-hidden="true"`), zero imports from `features/*`, `adapters/*`, or domain schemas.
 * @consumers `FileExplorerPane`
 */
export function FolderTypeIcon(props: FolderTypeIconProps): JSX.Element {
  const svg = createMemo(() => folderIconSvg(props.path, props.open === true));
  return (
    <Show
      when={svg()}
      fallback={
        <Show
          when={props.open}
          fallback={<Folder class={cn('ura-file-icon-glyph', props.class)} aria-hidden="true" />}
        >
          <FolderOpen class={cn('ura-file-icon-glyph', props.class)} aria-hidden="true" />
        </Show>
      }
    >
      {(markup) => (
        <span class={cn('ura-file-icon', props.class)} aria-hidden="true" innerHTML={markup()} />
      )}
    </Show>
  );
}
