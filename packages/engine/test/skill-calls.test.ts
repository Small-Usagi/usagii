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

function started() {
  const skills = new SkillCalls();
  skills.read(
    update({
      sessionUpdate: 'available_commands_update',
      availableCommands: [{ name: 'grilling', description: 'Interview the user.' }],
    }),
  );
  skills.read(update({ sessionUpdate: 'tool_call', toolCallId: 'c', title: 'skill' }));
  const next = (extra: Record<string, unknown>) =>
    skills.read(update({ sessionUpdate: 'tool_call_update', toolCallId: 'c', ...extra })) as {
      update: Record<string, unknown>;
    };
  return { skills, next };
}

test('the name also counts in an update that no longer says "skill"', () => {
  const { next } = started();
  expect(next({ rawInput: { id: 'grilling' } }).update.rawInput).toMatchObject({
    description: 'grilling',
  });
});

test('a text result the harness gives is kept', () => {
  for (const rawOutput of [
    'A result',
    { output: 'A result' },
    { metadata: { output: 'A result' } },
  ]) {
    const { next } = started();
    next({ title: 'skill', rawInput: { id: 'grilling' } });
    expect(next({ status: 'completed', rawOutput }).update.rawOutput).toEqual(rawOutput);
  }
});

test('a name does not reach a later call with the same id', () => {
  const failed = started();
  failed.next({ title: 'skill', rawInput: { id: 'grilling' }, status: 'failed' });
  expect(failed.next({ status: 'completed' }).update.rawInput).toBeUndefined();
  const cut = started();
  cut.next({ title: 'skill', rawInput: { id: 'grilling' } });
  cut.skills.reset();
  expect(cut.next({ status: 'completed' }).update.rawInput).toBeUndefined();
});
