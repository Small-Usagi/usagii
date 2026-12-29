/**
 * Draws every pane that lives in a window of its own, and owns the shortcuts pressed there.
 *
 * @invariants
 * - Tab shortcuts act on the window they are pressed in.
 * - App-wide ones (`TERMINAL_PASSTHROUGH_HOTKEY_IDS`) bring the main window to the front and run there.
 * @consumers `AppShell.tsx`
 */
import type { JSX } from '@solidjs/web';
import { createEffect, For, onCleanup, untrack } from 'solid-js';
import type { createI18n } from '../../i18n/catalog';
import { MAIN_WINDOW_LABEL } from '../../lib/detached-pane';
import {
  createWorkspaceDragController,
  DETACHED_PANE_POLICY,
  DetachedWindowHost,
  MAX_RIGHT_PANES,
  PaneContainer,
  WindowControls,
  WorkspaceDragOverlay,
} from '../../primitives';
import {
  createHotkeys,
  defineHotkey,
  HotkeyScope,
  triggerAppHotkey,
  useOptionalAppHotkeys,
} from '../../primitives/hotkeys';
import { GlobalGlassTooltip } from '../../primitives/shared';
import type { PaneRegistry } from '../../registries';
import {
  appHotkeys,
  findPressedHotkey,
  HOTKEY_SCOPES,
  TERMINAL_PASSTHROUGH_HOTKEY_IDS,
} from '../../registries/appHotkeys';
import type { DetachedPane, DetachedPanesController } from './createDetachedPanes';

export interface DetachedPanesProps {
  readonly detached: DetachedPanesController;
  readonly registry: PaneRegistry;
  readonly i18n: ReturnType<typeof createI18n>;
}

export function DetachedPanes(props: DetachedPanesProps): JSX.Element {
  return (
    <HotkeyScope scope={HOTKEY_SCOPES.detached} enabled={props.detached.panes().length > 0}>
      <For each={props.detached.panes()} keyed={(pane) => pane.id}>
        {(pane) => <DetachedPaneWindow {...props} pane={pane()} />}
      </For>
    </HotkeyScope>
  );
}

/** A character meant for a text field, which a shortcut rebound to a plain key must not take. */
function typesIntoField(event: KeyboardEvent): boolean {
  if (event.key.length !== 1 || event.ctrlKey || event.metaKey) return false;
  const field = 'input, textarea, select, [contenteditable="true"], [role="textbox"]';
  return event.target instanceof Element && event.target.closest(field) !== null;
}

function DetachedPaneWindow(
  props: DetachedPanesProps & { readonly pane: DetachedPane },
): JSX.Element {
  // The window and its label never change for one pane.
  const { id, window: target } = untrack(() => props.pane);
  const detached = untrack(() => props.detached);
  const t = props.i18n.t;

  createHotkeys(
    [
      defineHotkey({
        hotkey: appHotkeys['detached.newTab'],
        callback: () => detached.spawnTab(id, 'new-tab'),
      }),
      defineHotkey({
        hotkey: appHotkeys['detached.reopenTab'],
        callback: () =>
          detached.reopenTab(id, (kind) => props.registry.get(kind)?.allowMultiple === false),
      }),
      defineHotkey({
        hotkey: appHotkeys['detached.nextTab'],
        callback: () => detached.cycleTab(id, 1),
      }),
      defineHotkey({
        hotkey: appHotkeys['detached.prevTab'],
        callback: () => detached.cycleTab(id, -1),
      }),
      defineHotkey({
        hotkey: appHotkeys['detached.closeTab'],
        callback: () => detached.closeTab(id, props.pane.activeTabId),
      }),
    ],
    { target: target.document },
  );
  const effectiveHotkeys = useOptionalAppHotkeys();
  createEffect(
    () => effectiveHotkeys(),
    (hotkeys) => {
      const onKeyDown = (event: KeyboardEvent): void => {
        if (event.defaultPrevented || typesIntoField(event)) return;
        const pressed = findPressedHotkey(event, TERMINAL_PASSTHROUGH_HOTKEY_IDS, hotkeys);
        if (!pressed) return;
        event.preventDefault();
        if (event.repeat) return;
        // Nothing runs while a dialog covers the main window; the user stays where they are then.
        if (triggerAppHotkey(pressed)) detached.port?.focus(MAIN_WINDOW_LABEL);
      };
      target.document.addEventListener('keydown', onKeyDown);
      return () => target.document.removeEventListener('keydown', onKeyDown);
    },
  );

  const title = (): string => {
    const active = props.pane.tabs.find((tab) => tab.id === props.pane.activeTabId);
    const name = active?.title ?? (active && props.registry.get(active.kind)?.label);
    return name ? `${name} - Usagii` : 'Usagii';
  };

  // Tabs only trade places inside their own strip here.
  const drag = createWorkspaceDragController({
    dockedRightPaneCount: () => MAX_RIGHT_PANES,
    onDrop: (payload, drop) => {
      if (payload.type !== 'tab' || drop.zone !== 'tab-bar' || drop.insertIndex === undefined)
        return;
      detached.reorderTab(id, payload.tabId, drop.insertIndex);
    },
  });
  onCleanup(() => drag.dispose());

  return (
    <DetachedWindowHost
      window={target}
      title={title()}
      onReady={() => detached.port?.focus(id)}
      onLost={() => detached.bringBackAll(id)}
      onStartDrag={() => detached.port?.startDragging(id)}
      onToggleMaximize={() => detached.port?.toggleMaximize(id)}
    >
      <PaneContainer
        pane={props.pane}
        registry={props.registry}
        policy={DETACHED_PANE_POLICY}
        paneClass="bg-bg-canvas"
        ariaLabel={t('shell.split.label')}
        closeTabLabel={t('primitive.close')}
        addLabel={t('shell.split.newTabChip')}
        tabActions={{ onCloseAllTabs: detached.closeAllTabs }}
        resolveSpawnEntries={() => [{ kind: 'new-tab', label: t('shell.split.newTabChip') }]}
        trailing={() => (
          <WindowControls
            windowLabel={id}
            labels={{
              minimize: t('shell.window.minimize'),
              maximize: t('shell.window.maximize'),
              restore: t('shell.window.restore'),
              close: t('shell.window.closeDetached'),
            }}
          />
        )}
        onSelectTab={detached.selectTab}
        onCloseTab={detached.closeTab}
        onSpawnTab={detached.spawnTab}
        onReattachTab={detached.bringBackTab}
        onTabPointerDown={(paneId, tabId, event) =>
          drag.startPointerDrag({ type: 'tab', tabId, sourcePaneId: paneId }, event)
        }
      />
      <GlobalGlassTooltip />
      <WorkspaceDragOverlay state={drag.state()} />
    </DetachedWindowHost>
  );
}
