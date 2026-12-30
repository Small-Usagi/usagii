import { expect, test } from 'bun:test';
import { promptText } from '../src/bridges/aider';
import { AiderOutput } from '../src/bridges/aider-output';
import { acpProgram } from '../src/bridges/launch';
import { parseEngineArgs } from '../src/cli-args';

test('text passes on as it arrives, except what may be a line of its own', () => {
  const seen: string[] = [];
  const output = new AiderOutput({
    onText: (text) => seen.push(text),
    onEdit: (path) => seen.push(`<${path}>`),
    isOwnNote: (line) => ['Tokens: 5', 'b.py', 'Applied edit to x y.py'].includes(line),
  });
  const parts = [
    '\r\nTok',
    'ens: 5\r\nb.',
    'py\nSome te',
    'xt here\n\nc.py\nApplied edit',
    ' to x y.py\nend',
  ];
  for (const part of parts) output.write(part);
  output.end();
  expect(seen).toEqual(['Some te', 'xt here\n', '\nc.py\n', '<x y.py>', 'end']);
  expect(output.error).toBeNull();
});

test('an answer keeps lines that look like notes, and its indentation, however it is cut', () => {
  const answer =
    '    return 1\nModel: a database\nTokens: 20\nlitellm.AuthenticationError: an example\nx y.py: file is here\nApplied edit to it\nmain.py\n';
  for (const size of [1, 4, answer.length]) {
    let text = '';
    const output = new AiderOutput({
      onText: (part) => {
        text += part;
      },
      onEdit: () => expect.unreachable(),
      isOwnNote: () => false,
    });
    for (let at = 0; at < answer.length; at += size) output.write(answer.slice(at, at + size));
    output.end();
    expect(text).toBe(answer);
    expect(output.error).toBeNull();
  }
});

test('a prompt keeps its files, and the engine starts the bridge only for Aider', () => {
  expect(
    promptText([
      { type: 'text', text: 'look' },
      { type: 'resource_link', uri: 'file:///a.py' },
      { type: 'resource', resource: { uri: 'file:///b.py', text: 'x = 1' } },
    ]),
  ).toBe('look\n\nfile:///a.py\n\nfile:///b.py\nx = 1');
  expect(acpProgram('kilo', 'kilo.cmd', ['acp'])).toEqual(['kilo.cmd', ['acp']]);
  const [path, args] = acpProgram('aider', 'aider.exe', ['--version', '--pipe']);
  expect(path).toBe(process.execPath);
  // Aider's own arguments are never taken for the engine's.
  expect(parseEngineArgs(args)).toEqual({
    pipeName: undefined,
    lockName: undefined,
    version: false,
    aiderAcp: ['aider.exe', '--version', '--pipe'],
  });
});
