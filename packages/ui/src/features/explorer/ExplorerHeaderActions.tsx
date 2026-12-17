import type { JSX } from '@solidjs/web';
import { createMemo, Show } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { ChromeIconButton } from '../../primitives';
import { ExternalLink, ListCollapse } from '../../primitives/icon';
import { toast } from '../../primitives/overlay/GlassToastHost';
import { getDirectoryCacheForSession } from './directory-cache';

export interface ExplorerHeaderActionsProps {
  readonly session: WorkspaceSession;
}

/**
 * The Explorer drawer's header buttons, beside its title: Collapse folders (while the tree has open
 * folders) and Open in the host's file manager (when one was detected). Mounted through the drawer
 * host's `headerActions`; reads the same per-session tree cache as `<FileExplorerPane mode="sidebar" />`,
 * whose search row no longer carries these two buttons.
 */
export function ExplorerHeaderActions(props: ExplorerHeaderActionsProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const cache = createMemo(() => getDirectoryCacheForSession(props.session));
  const treeMode = (): boolean =>
    typeof props.session.listExplorerDirWithLookahead === 'function' ||
    typeof props.session.listExplorerDir === 'function';
  const expandedCount = createMemo((): number => {
    const root = props.session.activeWorktreePath();
    if (!root || !treeMode()) return 0;
    return cache().snapshot(root)?.expandedPaths.size ?? 0;
  });
  const fileManagerApp = () =>
    props.session.openExternal
      ? props.session.externalApps?.().find((app) => app.id === 'file-explorer')
      : undefined;

  return (
    <>
      <Show when={expandedCount() > 0}>
        <ChromeIconButton
          variant="toolbar"
          ariaLabel={t('git.explorer.collapseAll')}
          title={t('git.explorer.collapseAll')}
          onClick={() => {
            const root = props.session.activeWorktreePath();
            if (root) cache().collapseAll(root);
          }}
          icon={() => <ListCollapse class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
        />
      </Show>
      <Show when={fileManagerApp()}>
        {(app) => (
          <ChromeIconButton
            variant="toolbar"
            ariaLabel={t('git.explorer.openInApp', { app: app().label })}
            title={t('git.explorer.openInApp', { app: app().label })}
            onClick={() => {
              void (async () => {
                const relPath = treeMode()
                  ? undefined
                  : props.session.explorerRelPath() || undefined;
                const opened = await props.session.openExternal?.(relPath, 'file-explorer');
                if (opened === false) toast.error(t('git.explorer.openFailed'));
              })();
            }}
            icon={() => <ExternalLink class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
          />
        )}
      </Show>
    </>
  );
}
