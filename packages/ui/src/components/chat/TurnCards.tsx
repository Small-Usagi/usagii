import type { JSX } from '@solidjs/web';
import { AutomationProposals } from '../../features/automations/AutomationProposalCard';
import { DevServerCards } from '../../features/devserver/DevServerCard';
import type { HydratedTurn } from '../../lib/chat-session';

/** The cards features put after a turn's reply. Each feature draws its own, or nothing. */
export function TurnCards(props: {
  readonly threadId: string | null;
  readonly turnId: string;
  readonly turns: readonly HydratedTurn[];
}): JSX.Element {
  return (
    <>
      <AutomationProposals threadId={props.threadId} turnId={props.turnId} />
      <DevServerCards threadId={props.threadId} turnId={props.turnId} turns={props.turns} />
    </>
  );
}
