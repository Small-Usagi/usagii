import type { JSX } from '@solidjs/web';
import type { SubagentProfile, SubagentRunState } from '@usagii/shared';
import { createEffect, Show } from 'solid-js';
import type { ChatSession } from '../../lib/chat-session';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { sizePresence } from '../../primitives/motion';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { InspectorContent } from './InspectorContent';
import { useInspectorNarrow } from './inspector-narrow';

export interface InspectorProps {
  readonly session: ChatSession;
  readonly workspaceSession?: WorkspaceSession;
  readonly open: boolean;
  readonly onOpenGit?: () => void;
  readonly onOpenHistory?: () => void;
  /** The new-session draft's branch plan, shown on the Project card (see `InspectorContent`). */
  readonly draftNote?: string | null;
  readonly subagentRuns?: readonly SubagentRunState[];
  readonly subagentProfiles?: readonly SubagentProfile[];
  readonly activeSubagentSideChatId?: string | null;
  readonly onOpenSubagentSideChat?: (runId: string) => void;
  readonly onAbortSubagent?: (run: SubagentRunState) => void;
  readonly onRetrySubagent?: (run: SubagentRunState) => void;
}

/** A right pane still covers the column: closing it uncovers the panel, so the panel must not slide too. */
const coveredByPane = (): boolean =>
  (document.querySelector('[data-right-split-host="true"]')?.getBoundingClientRect().width ?? 0) >
  0;

/**
 * Docked 320px Session Overview column for wide windows; narrow windows use `InspectorTitlebarButton`
 * instead. Its toggle slides it in and out at the right edge like the sidebar on the left. It appears
 * without motion with the chat itself, when the window gets wide, and from under a closing right pane.
 */
export function Inspector(props: InspectorProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const narrow = useInspectorNarrow();
  /** The window's width when the panel last had its say; `undefined` until the chat is on screen. */
  let wasNarrow: boolean | undefined;
  const presence = sizePresence({
    axis: 'width',
    edge: 'end',
    skipEnter: () => wasNarrow !== false || coveredByPane(),
  });
  // After the presence's own effect, so a panel that mounts now still sees the state before it.
  createEffect(
    () => [narrow(), props.open] as const,
    ([isNarrow]) => {
      queueMicrotask(() => {
        wasNarrow = isNarrow;
      });
    },
  );

  return (
    <Show when={props.open && !narrow()}>
      {/* Outer column yields to a right pane sliding over it (`ura-inspector-reveal`); the inner panel keeps
          its full width so the pane covers it instead of squeezing it. */}
      <div ref={presence} class="ura-inspector-reveal shrink-0 flex flex-col min-h-0">
        <div class="ura-inspector-pane w-inspector min-w-inspector shrink-0 pr-3 pb-3 flex flex-col min-h-0 h-full bg-bg-canvas overflow-hidden">
          <aside
            aria-label={t('chat.inspector.heading')}
            class="h-fit max-h-full w-full min-w-0 flex flex-col overflow-y-auto overflow-x-hidden scrollbar-ura"
          >
            <InspectorContent
              session={props.session}
              workspaceSession={props.workspaceSession}
              onOpenGit={props.onOpenGit}
              onOpenHistory={props.onOpenHistory}
              draftNote={props.draftNote}
              subagentRuns={props.subagentRuns}
              subagentProfiles={props.subagentProfiles}
              activeSubagentSideChatId={props.activeSubagentSideChatId}
              onOpenSubagentSideChat={props.onOpenSubagentSideChat}
              onAbortSubagent={props.onAbortSubagent}
              onRetrySubagent={props.onRetrySubagent}
            />
          </aside>
        </div>
      </div>
    </Show>
  );
}
