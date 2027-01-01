type Json = Readonly<Record<string, unknown>>;
const asObject = (value: unknown): Json =>
  typeof value === 'object' && value !== null ? (value as Json) : {};
const asText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/**
 * @primitive SkillCalls (`packages/engine/src/adapters/acp/skill-calls.ts`)
 * @invariants
 * - A harness calls its skill tool just "skill" and names the skill only in the input. `read` puts that name in the
 *   call's `description`, where the chat reads it, and what the skill is for in the output of a call that has none.
 * - What a skill is for comes from the harness's own command list (`available_commands_update`).
 * - Any other update comes back as it is.
 * @consumers `AcpAdapter`, `packages/engine/test/skill-calls.test.ts`
 */
export class SkillCalls {
  private readonly about = new Map<string, string>();
  private readonly names = new Map<string, string>();

  read(params: unknown): unknown {
    const update = asObject(asObject(params).update);
    const kind = update.sessionUpdate;
    if (kind === 'available_commands_update' && Array.isArray(update.availableCommands)) {
      for (const command of update.availableCommands) {
        const { name, description } = asObject(command);
        this.about.set(asText(name), asText(description));
      }
      return params;
    }
    if (kind !== 'tool_call' && kind !== 'tool_call_update') return params;
    const id = asText(update.toolCallId);
    const input = asObject(update.rawInput);
    if (/^skill$/i.test(asText(update.name) || asText(update.title))) {
      const name = asText(input.id) || asText(input.skill) || asText(input.name);
      if (name) this.names.set(id, name);
    }
    const name = this.names.get(id);
    if (!name) return params;
    const done = update.status === 'completed';
    if (done) this.names.delete(id);
    const about = this.about.get(name);
    const output = asObject(update.rawOutput);
    return {
      ...asObject(params),
      update: {
        ...update,
        rawInput: { ...input, description: name },
        ...(done && about && !asText(output.output)
          ? { rawOutput: { ...output, output: about } }
          : {}),
      },
    };
  }
}
