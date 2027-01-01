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
 * - A text result (`rawOutput` itself, its `output` or its `metadata.output`) is kept. OpenCode puts the skill's own instructions in `content`, which is not one.
 * - `reset` forgets the calls of the turn before: an id is only unique within a session.
 * - Any other update comes back as it is.
 * @consumers `AcpAdapter`, `packages/engine/test/skill-calls.test.ts`
 */
export class SkillCalls {
  private readonly about = new Map<string, string>();
  private readonly names = new Map<string, string>();
  /** Calls of the skill tool, also when a later update no longer says so. */
  private readonly calls = new Set<string>();

  reset(): void {
    this.names.clear();
    this.calls.clear();
  }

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
    if (/^skill$/i.test(asText(update.name) || asText(update.title))) this.calls.add(id);
    if (this.calls.has(id)) {
      const name = asText(input.id) || asText(input.skill) || asText(input.name);
      if (name) this.names.set(id, name);
    }
    const name = this.names.get(id);
    const done = update.status === 'completed';
    if (done || update.status === 'failed') {
      this.names.delete(id);
      this.calls.delete(id);
    }
    if (!name) return params;
    const about = this.about.get(name);
    const output = asObject(update.rawOutput);
    const result =
      asText(update.rawOutput) || asText(output.output) || asText(asObject(output.metadata).output);
    return {
      ...asObject(params),
      update: {
        ...update,
        rawInput: { ...input, description: name },
        ...(done && about && !result ? { rawOutput: { ...output, output: about } } : {}),
      },
    };
  }
}
