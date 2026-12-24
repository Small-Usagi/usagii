import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSafeChildEnv } from '../src/acp/transport/process-tree';
import { askProgram } from '../src/app/usage-readers';

const folder = mkdtempSync(join(tmpdir(), 'usagii-usage-'));
afterAll(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

/** A vendor's program: refuses `connect`, never answers `silent`, and stays open like the real ones. */
const PROGRAM = `
const headers = process.argv[2] === 'headers';
const send = (body) => {
  const text = JSON.stringify(body);
  const data = Buffer.from(headers ? 'Content-Length: ' + Buffer.byteLength(text) + '\\r\\n\\r\\n' + text : text + '\\n');
  // In two pieces, cut in the middle of a character.
  const cut = data.length - 5;
  process.stdout.write(data.subarray(0, cut));
  setTimeout(() => process.stdout.write(data.subarray(cut)), 20);
};
if (!headers) process.stdout.write('starting up\\n');
let input = '';
let greeted = false;
process.stdin.on('data', (chunk) => {
  input += chunk;
  for (const found of input.match(/\\{.*?\\}(?=\\r?\\n|Content-Length|$)/g) ?? []) {
    const message = JSON.parse(found);
    input = input.slice(input.indexOf(found) + found.length);
    if (message.method === 'initialized') greeted = true;
    if (message.method === 'exit') process.exit(0);
    if (message.id === undefined || message.method === 'silent') continue;
    if (message.method === 'connect') send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'no' } });
    else send({ jsonrpc: '2.0', id: message.id, result: { greeted, pid: process.pid, text: 'é' } });
  }
});
setInterval(() => {}, 1000);
`;
const script = join(folder, 'program.js');
writeFileSync(script, PROGRAM);

const ask = (
  framing: 'lines' | 'headers',
  messages: Parameters<typeof askProgram>[0]['messages'],
  timeoutMs = 15_000,
) =>
  askProgram({
    binaryPath: process.execPath,
    args: [script, framing],
    env: buildSafeChildEnv(process.env, []),
    cwd: folder,
    framing,
    messages,
    timeoutMs,
  });

describe('askProgram', () => {
  test.each(['lines', 'headers'] as const)(
    'framed by %s: skips other output, survives a refused first call, stops the program',
    async (framing) => {
      const result = (await ask(framing, [
        { id: 1, method: 'connect', params: {} },
        { method: 'initialized' },
        { id: 2, method: 'read' },
      ])) as { greeted: boolean; pid: number; text: string };
      expect(result).toMatchObject({ greeted: true, text: 'é' });
      await Bun.sleep(300);
      expect(() => process.kill(result.pid, 0)).toThrow();
    },
  );

  test('an error, no answer and a program that ends are all failures', async () => {
    await expect(ask('lines', [{ id: 1, method: 'connect' }])).rejects.toThrow('no_answer');
    await expect(ask('lines', [{ id: 1, method: 'silent' }], 1_500)).rejects.toThrow('no_answer');
    await expect(ask('lines', [{ id: 1, method: 'exit' }])).rejects.toThrow('no_answer');
  });
});
