import type { JSX } from '@solidjs/web';
import { createMemo, createSignal, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { ChromeIconButton, usePrimitiveTranslate } from '../../primitives';
import { ComputerProgramming, Globe, Play, Replay, Square, Terminal } from '../../primitives/icon';
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuSeparator,
} from '../../primitives/overlay/ContextMenu';
import { statusText, useClock, useDevServers } from './host';
import { isLive } from './runs';
import { previewUrl } from './useDevServerStore';

const ICON = 'stroke-icon w-4 h-4 shrink-0';

/**
 * @feature DevServerButton
 * @invariants
 * - One title bar icon for the open checkout's dev server; nothing where the checkout has none.
 * - A click starts it. Once it is up or has crashed, a click opens a menu instead: preview, terminal, restart, stop and
 *   the list of all servers.
 * - The icon is blue while the server is up and red after a crash; its name says the same.
 * @consumers `ShellTitlebar.tsx`
 */
export function DevServerButton(): JSX.Element {
  const t = usePrimitiveTranslate();
  const { store, openDrawer, report } = useDevServers();
  const [open, setOpen] = createSignal(false);
  const target = createMemo(() => store.primaryTarget());
  const live = (): boolean => isLive(target() ?? undefined);
  const crashed = (): boolean => target()?.status === 'error';
  const now = useClock(() => open() && live());
  let anchor: HTMLButtonElement | undefined;

  const name = (): string => {
    if (crashed()) return t('devserver.button.crashed');
    if (target()?.status === 'starting') return t('devserver.button.starting');
    return t(live() ? 'devserver.button.running' : 'devserver.start');
  };
  const path = (): string | undefined =>
    store.entries().find((entry) => entry.target === target())?.path;
  const choose = (action: () => void): void => {
    setOpen(false);
    action();
  };
  const press = (): void => {
    const current = target();
    if (!current) return;
    if (live() || crashed()) setOpen((prev) => !prev);
    else report(store.launch(current.id));
  };

  return (
    <Show when={target()}>
      {(current) => (
        <>
          <ChromeIconButton
            ref={(el) => {
              anchor = el;
            }}
            variant="toolbar"
            ariaLabel={name()}
            ariaHasPopup={live() || crashed() ? 'menu' : undefined}
            ariaExpanded={open()}
            onClick={press}
            icon={() => (
              <ComputerProgramming
                class={cn(
                  'stroke-icon ura-shell-toolbar-icon shrink-0',
                  live() && 'text-status-info-fg',
                  crashed() && 'text-safety-error-fg',
                )}
                aria-hidden="true"
              />
            )}
          />
          <ContextMenu
            open={open()}
            onClose={() => setOpen(false)}
            ariaLabel={t('devserver.title')}
            anchorEl={() => anchor}
          >
            <div class="ura-dev-menu-head">
              <span class="ura-dev-menu-top">
                <span class="ura-dev-name">{current().label}</span>
                <span class="ura-dev-status" data-status={current().status}>
                  {statusText(t, current(), now())}
                </span>
              </span>
              <code class="ura-dev-command">{current().command}</code>
            </div>
            <Show when={current().status === 'running' && previewUrl(current())}>
              <ContextMenuItem
                icon={<Globe class={ICON} aria-hidden="true" />}
                onSelect={() => choose(() => store.openPreview(current()))}
              >
                {t('devserver.preview')}
              </ContextMenuItem>
            </Show>
            <Show when={current().ptyId}>
              {(ptyId) => (
                <ContextMenuItem
                  icon={<Terminal class={ICON} aria-hidden="true" />}
                  onSelect={() => choose(() => store.focusTerminal(ptyId()))}
                >
                  {t('devserver.terminal')}
                </ContextMenuItem>
              )}
            </Show>
            <ContextMenuItem
              icon={
                live() ? (
                  <Replay class={ICON} aria-hidden="true" />
                ) : (
                  <Play class={ICON} aria-hidden="true" />
                )
              }
              onSelect={() => choose(() => report(store.restart(path() ?? '', current().id)))}
            >
              {t(live() ? 'devserver.restart' : 'devserver.startAgain')}
            </ContextMenuItem>
            <Show when={live()}>
              <ContextMenuItem
                icon={<Square class={ICON} aria-hidden="true" />}
                onSelect={() => choose(() => report(store.stop(current().id)))}
              >
                {t('devserver.stop')}
              </ContextMenuItem>
            </Show>
            <ContextMenuSeparator />
            <ContextMenuItem
              icon={<ComputerProgramming class={ICON} aria-hidden="true" />}
              onSelect={() => choose(openDrawer)}
            >
              {t('devserver.all')}
            </ContextMenuItem>
          </ContextMenu>
        </>
      )}
    </Show>
  );
}
