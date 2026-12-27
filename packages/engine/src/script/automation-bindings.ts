import type { ScriptAutomations } from '../automations/agent-service';
import type { ScriptHostBindingSpec } from './host-bindings';
import { ScriptHostError } from './host-error';

/**
 * @primitive automationBindings
 * @invariants The `automations` namespace of a script: `list()`, `previewSchedule(schedule, count?)` and, only when
 * the caller may suggest anything, `propose(proposal | proposals)`. It does what the `automations_*` tools do, through
 * the same `AutomationAgentService`; what is wrong with an argument comes back as a `ScriptHostError` to catch.
 * @consumers `createScriptHostBindings`
 */
export function automationBindings(
  automations: ScriptAutomations,
): Record<string, ScriptHostBindingSpec> {
  const bind = (
    name: string,
    call: (args: readonly unknown[]) => unknown,
  ): ScriptHostBindingSpec => ({
    type: 'async',
    handler: async (args) => {
      try {
        return await call(args);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new ScriptHostError('invalid_arguments', `${name}: ${message}`);
      }
    },
  });
  const { propose } = automations;
  return {
    list: bind('automations.list', () => automations.list()),
    previewSchedule: bind('automations.previewSchedule', ([schedule, count]) =>
      automations.previewSchedule(schedule, count),
    ),
    ...(propose ? { propose: bind('automations.propose', ([input]) => propose(input)) } : {}),
  };
}
