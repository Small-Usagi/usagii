import { ContextInspectorPane } from '../../features/context-inspector';
import type { ChatSession } from '../../lib/chat-session';
import type { ContextSession } from '../../lib/context-session';
import { selectedModelWindow } from '../../lib/context-window';
import { PieChart } from '../../primitives/icon';
import { LAYOUT_MOTION_END_EVENT, layoutMotionCount } from '../../primitives/motion';
import type { PaneRegistration } from '../../registries/paneRegistry';
import type { ShellLayout } from './createShellLayout';

/** Runs once the panes stand still, so the chat is measured at the width it will have. */
function whenLayoutRests(run: () => void): void {
  requestAnimationFrame(() => {
    if (layoutMotionCount() === 0) run();
    else document.addEventListener(LAYOUT_MOTION_END_EVENT, () => run(), { once: true });
  });
}

/**
 * The `context-inspector` pane (Context Items). Go to Message uncovers the chat first where the pane
 * hides it: in a narrow window, or while the split is expanded.
 *
 * @consumers `registerShellPanes.tsx`
 */
export function contextItemsPane(deps: {
  readonly label: string;
  readonly chatSession: ChatSession;
  readonly contextSession: ContextSession;
  readonly models: Parameters<typeof selectedModelWindow>[1];
  readonly layout: Pick<
    ShellLayout,
    | 'narrowWindow'
    | 'isSplitExpanded'
    | 'toggleSplitExpand'
    | 'setRightPanesCollapsed'
    | 'showMainChat'
  >;
}): PaneRegistration {
  const { chatSession, layout } = deps;
  const goToMessage = (turnId: string): void => {
    layout.showMainChat();
    if (layout.narrowWindow()) layout.setRightPanesCollapsed(true);
    else if (layout.isSplitExpanded()) layout.toggleSplitExpand();
    whenLayoutRests(() => chatSession.jumpToTurn(turnId));
  };
  return {
    kind: 'context-inspector',
    label: deps.label,
    icon: () => <PieChart class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
    allowMultiple: false,
    component: (paneProps) => (
      <ContextInspectorPane
        chat={chatSession}
        contextSession={deps.contextSession}
        modelWindow={selectedModelWindow(chatSession, deps.models)}
        hidden={paneProps.hidden?.()}
        onGoToMessage={goToMessage}
      />
    ),
  };
}
