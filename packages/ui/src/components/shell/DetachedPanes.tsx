/**
 * Draws every pane that lives in a window of its own.
 *
 * @consumers `AppShell.tsx`
 */
import type { JSX } from '@solidjs/web';
import { For, onCleanup, untrack } from 'solid-js';
import type { createI18n } from '../../i18n/catalog';
import {
  createWorkspaceDragController,
  DETACHED_PANE_POLICY,
  DetachedWindowHost,
  MAX_RIGHT_PANES,
  PaneContainer,
  WindowControls,
  WorkspaceDragOverlay,
} from '../../primitives';
import { HotkeyScope } from '../../primitives/hotkeys';
import { GlobalGlassTooltip } from '../../primitives/shared';
import type { PaneRegistry } from '../../registries';
import { HOTKEY_SCOPES } from '../../registries/appHotkeys';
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

function DetachedPaneWindow(
  props: DetachedPanesProps & { readonly pane: DetachedPane },
): JSX.Element {
  // The window and its label never change for one pane.
  const { id, window: target } = untrack(() => props.pane);
  const detached = untrack(() => props.detached);
  const t = props.i18n.t;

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
