import type { JSX } from '@solidjs/web';
import { createSignal, For, Show } from 'solid-js';
import { ChromeIconButton } from '../../../primitives/controls/ChromeIconButton';
import { Archive, ComputerTerminal, Laptop } from '../../../primitives/icon';
import { ContextMenu, ContextMenuItem } from '../../../primitives/overlay';
import { usePrimitiveTranslate } from '../../primitives/shared';

export interface SidebarFooterProps {
  readonly envKind: 'local' | 'wsl';
  readonly onToggleEnv: () => void;
  /** Shows the archive button, which opens the archived sessions pane (or goes back from it). */
  readonly onToggleArchive?: () => void;
  /** True while the archived sessions pane is the one showing. */
  readonly archiveOpen?: boolean;
}

const envIcon = (kind: 'local' | 'wsl'): JSX.Element =>
  kind === 'wsl' ? (
    <ComputerTerminal
      class="stroke-icon w-4 h-4 shrink-0"
      opticalWeight="area"
      aria-hidden="true"
    />
  ) : (
    <Laptop class="stroke-icon w-4 h-4 shrink-0" opticalWeight="area" aria-hidden="true" />
  );

/**
 * The sessions pane's bottom row: an archive button that opens the archived sessions pane, and an
 * environment button whose icon shows where sessions run (a laptop for Local, a terminal screen for
 * WSL) and which opens a context menu to switch between them.
 */
export function SidebarFooter(props: SidebarFooterProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [envMenuOpen, setEnvMenuOpen] = createSignal(false);
  let envAnchorEl: HTMLButtonElement | undefined;
  const envName = (kind: 'local' | 'wsl'): string =>
    kind === 'wsl' ? t('shell.env.wsl') : t('shell.env.local');

  return (
    <div class="ura-sidebar-footer shrink-0">
      <Show when={props.onToggleArchive}>
        {(onToggleArchive) => (
          <ChromeIconButton
            variant="toolbar"
            ariaLabel={t('chat.threads.archivedPane')}
            title={t('chat.threads.archivedPane')}
            pressed={Boolean(props.archiveOpen)}
            onClick={() => onToggleArchive()()}
            icon={() => (
              <Archive
                class="stroke-icon w-4 h-4 shrink-0"
                opticalWeight="area"
                aria-hidden="true"
              />
            )}
          />
        )}
      </Show>
      <ChromeIconButton
        ref={(el) => {
          envAnchorEl = el;
        }}
        variant="toolbar"
        ariaLabel={t('shell.env.current', { env: envName(props.envKind) })}
        title={t('shell.env.current', { env: envName(props.envKind) })}
        ariaHasPopup="menu"
        ariaExpanded={envMenuOpen()}
        onClick={() => setEnvMenuOpen((prev) => !prev)}
        icon={() => envIcon(props.envKind)}
      />
      <ContextMenu
        open={envMenuOpen()}
        onClose={() => setEnvMenuOpen(false)}
        ariaLabel={t('shell.env.switchLabel')}
        placement="up"
        align="end"
        anchorEl={() => envAnchorEl}
      >
        <For each={['local', 'wsl'] as const}>
          {(kind) => (
            <ContextMenuItem
              icon={envIcon(kind)}
              checked={props.envKind === kind}
              onSelect={() => {
                if (kind !== props.envKind) props.onToggleEnv();
                setEnvMenuOpen(false);
              }}
            >
              {envName(kind)}
            </ContextMenuItem>
          )}
        </For>
      </ContextMenu>
    </div>
  );
}
