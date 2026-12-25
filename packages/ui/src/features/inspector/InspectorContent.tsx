import type { JSX } from '@solidjs/web';
import type { SubagentProfile, SubagentRunState } from '@usagii/shared';
import { Show } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { ChatSession } from '../../lib/chat-session';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { SectionCard } from '../../primitives/display';
import { Archive2 } from '../../primitives/icon';
import { type BackgroundCommand, BackgroundCommandsCard } from './BackgroundCommandsCard';
import { ProjectDetailsCard } from './ProjectDetailsCard';
import { type InspectorSubagentItem, SubagentsListCard } from './SubagentsListCard';

export type { BackgroundCommand, BackgroundCommandStatus } from './BackgroundCommandsCard';
export type { InspectorSubagentItem } from './SubagentsListCard';

export interface InspectorContentProps {
  readonly session: ChatSession;
  readonly workspaceSession?: WorkspaceSession;
  readonly onOpenGit?: () => void;
  readonly onOpenHistory?: () => void;
  /** The new-session draft's branch plan (e.g. "New worktree from dev"), shown under the Project card. */
  readonly draftNote?: string | null;
  readonly subagents?: readonly InspectorSubagentItem[];
  readonly onFocusSubagent?: (id: string) => void;
  readonly subagentRuns?: readonly SubagentRunState[];
  readonly subagentProfiles?: readonly SubagentProfile[];
  readonly activeSubagentSideChatId?: string | null;
  readonly onOpenSubagentSideChat?: (runId: string) => void;
  readonly onAbortSubagent?: (run: SubagentRunState) => void;
  readonly onRetrySubagent?: (run: SubagentRunState) => void;
  /** Shell commands this session left running; the card shows only while there are some. */
  readonly backgroundCommands?: readonly BackgroundCommand[];
  readonly onStopBackgroundCommand?: (command: BackgroundCommand) => void;
  readonly onOpenBackgroundCommand?: (command: BackgroundCommand) => void;
}

/** The Inspector's cards (Project, Subagents, Background commands), shared by the docked column and the titlebar popover. */
export function InspectorContent(props: InspectorContentProps): JSX.Element {
  const t = usePrimitiveTranslate();
  // A blank draft in the Workspace has no project: no Git, branch or file context to show, whatever
  // project the side panels last followed.
  const workspaceDraft = (): boolean =>
    props.session.activeThreadId() === null &&
    (props.session.newSessionProjectId?.() ?? null) === null;
  return (
    <div class="ura-ctx-cards">
      <Show
        when={!workspaceDraft()}
        fallback={
          <SectionCard
            ariaLabel={t('chat.threads.projectGroup')}
            title={
              <span class="inline-flex items-center gap-2 min-w-0">
                <Archive2 class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                <span class="truncate">{t('chat.threads.projectGroup')}</span>
              </span>
            }
          >
            <p class="ura-ctx-draft-note">{t('chat.draftTarget.workspaceCard')}</p>
          </SectionCard>
        }
      >
        <ProjectDetailsCard
          session={props.session}
          workspaceSession={props.workspaceSession}
          onOpenGit={props.onOpenGit}
          onOpenHistory={props.onOpenHistory}
        />
        <Show when={props.draftNote}>
          {(note) => (
            <p class="ura-ctx-draft-note" data-draft-note="true">
              {note()}
            </p>
          )}
        </Show>
      </Show>
      <SubagentsListCard
        session={props.session}
        subagents={props.subagents}
        onFocusSubagent={props.onFocusSubagent}
        subagentRuns={props.subagentRuns}
        subagentProfiles={props.subagentProfiles}
        activeSubagentSideChatId={props.activeSubagentSideChatId}
        onOpenSubagentSideChat={props.onOpenSubagentSideChat}
        onAbortSubagent={props.onAbortSubagent}
        onRetrySubagent={props.onRetrySubagent}
      />
      <BackgroundCommandsCard
        commands={props.backgroundCommands ?? []}
        onStop={props.onStopBackgroundCommand}
        onOpenInTerminal={props.onOpenBackgroundCommand}
      />
    </div>
  );
}
