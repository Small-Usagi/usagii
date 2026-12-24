import type { HarnessSummary } from '@usagii/shared';
import type { HydratedTurn } from '../../../lib/chat-session';

/**
 * The model's name as the picker shows it; an unknown model keeps its id. A turn sent without a choice is stored
 * under its harness's id, which is no model name, so it reads as the harness's default.
 */
export function turnModelName(
  harnesses: readonly HarnessSummary[],
  turn: Pick<HydratedTurn, 'harnessId' | 'model'>,
  defaultLabel: string,
): string {
  if (turn.model === turn.harnessId) return defaultLabel;
  return (
    harnesses
      .find((entry) => entry.harnessId === turn.harnessId)
      ?.models?.find((model) => model.modelId === turn.model)?.displayName ?? turn.model
  );
}
