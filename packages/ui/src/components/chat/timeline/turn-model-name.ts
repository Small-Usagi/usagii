import type { HarnessSummary } from '@usagii/shared';
import type { HydratedTurn } from '../../../lib/chat-session';

/** The model's name as the picker shows it; an unknown model keeps its id. */
export function turnModelName(
  harnesses: readonly HarnessSummary[],
  turn: Pick<HydratedTurn, 'harnessId' | 'model'>,
): string {
  return (
    harnesses
      .find((entry) => entry.harnessId === turn.harnessId)
      ?.models?.find((model) => model.modelId === turn.model)?.displayName ?? turn.model
  );
}
