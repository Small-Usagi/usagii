import { expect, test } from 'bun:test';
import { normalizeSessionUpdate } from '../src/acp/normalize';
import { SkillCalls } from '../src/adapters/acp/skill-calls';

const update = (value: Record<string, unknown>) => ({ sessionId: 's', update: value });
const event = (params: unknown) => normalizeSessionUpdate(params, { tokenIndex: 0, ordinal: 0 });

test('a skill call says which skill it is and what that is for', () => {
  const skills = new SkillCalls();
  skills.read(
    update({
      sessionUpdate: 'available_commands_update',
      availableCommands: [{ name: 'grilling', description: 'Interview the user.' }],
    }),
  );
  const call = { toolCallId: 'c', title: 'skill', kind: 'other' };
  const started = { sessionUpdate: 'tool_call', ...call, status: 'pending', rawInput: {} };
  expect(skills.read(update(started))).toEqual(update(started));
  expect(
    event(
      skills.read(
        update({
          sessionUpdate: 'tool_call_update',
          ...call,
          status: 'in_progress',
          rawInput: { id: 'grilling' },
        }),
      ),
    ),
  ).toMatchObject({ title: 'skill', description: 'grilling', status: 'in_progress' });
  expect(
    event(
      skills.read(
        update({ sessionUpdate: 'tool_call_update', toolCallId: 'c', status: 'completed' }),
      ),
    ),
  ).toMatchObject({ description: 'grilling', summary: 'Interview the user.' });
});

test('other calls come back as they are', () => {
  const skills = new SkillCalls();
  const read = update({
    sessionUpdate: 'tool_call',
    toolCallId: 'r',
    title: 'read',
    rawInput: { id: 'x' },
  });
  expect(skills.read(read)).toBe(read);
  expect(skills.read(null)).toBe(null);
});
