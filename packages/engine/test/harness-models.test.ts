import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type AcpSessionOption, acpSessionOption } from '../src/acp/handshake';
import { HarnessModels } from '../src/acp/harness-models';
import { HarnessRegistry } from '../src/acp/registry';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const newRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'usagii-models-'));
  roots.push(root);
  return root;
};

const ANSWER: AcpSessionOption = {
  current: 'opus',
  choices: [
    { value: 'default', name: 'Default (recommended)' },
    { value: 'opus', name: 'Opus 5.6' },
    { value: 'sonnet', name: 'Sonnet 5.6' },
    { value: 'claude-opus-5-5', name: 'Opus 5.5' },
  ],
};

function setup(root: string, answer: () => AcpSessionOption | null, ready = true) {
  const registry = new HarnessRegistry();
  const certify = (version: string) =>
    registry.setCertification(
      'claude-code',
      {
        state: ready ? 'available' : 'unavailable',
        blocker: ready ? null : 'auth_required',
        verifiedVersion: version,
        capabilityTestDate: '2026-12-23',
      },
      'C:\\bin\\claude-agent-acp.cmd',
    );
  certify('1.0.0');
  const clock = { now: 1_000 };
  const asked: string[] = [];
  const changed: string[] = [];
  const models = new HarnessModels({
    registry,
    file: join(root, 'harness-models.json'),
    cwd: root,
    now: () => clock.now,
    ask: async (_path, _args, optionId) => {
      asked.push(optionId);
      return answer();
    },
  });
  models.onChange = (harnessId) => changed.push(harnessId);
  const names = () =>
    registry.getManifest('claude-code')?.models?.map((model) => model.displayName);
  return { registry, models, asked, changed, names, clock, certify };
}

test('lists what the harness itself reports, and knows it at the next start', async () => {
  const root = newRoot();
  const first = setup(root, () => ANSWER);
  expect(first.names()).toEqual(['Claude Opus', 'Claude Sonnet', 'Claude Haiku']);
  first.models.refresh();
  await first.models.settled();
  expect(first.names()).toEqual(['Opus 5.6', 'Sonnet 5.6', 'Opus 5.5']);
  // What the manifest knows about a model stays.
  expect(first.registry.getManifest('claude-code')?.models?.[1]).toEqual({
    modelId: 'sonnet',
    displayName: 'Sonnet 5.6',
    provider: 'Anthropic',
    contextWindow: '200K',
    default: true,
  });
  expect(first.changed).toEqual(['claude-code']);
  expect(setup(root, () => null).names()).toEqual(['Opus 5.6', 'Sonnet 5.6', 'Opus 5.5']);
});

test('asks again after a while or for another version, not at every check', async () => {
  const { models, asked, changed, clock, certify } = setup(newRoot(), () => ANSWER);
  const refresh = async () => {
    models.refresh();
    await models.settled();
  };
  await refresh();
  await refresh();
  expect(asked).toEqual(['model']);
  certify('1.1.0');
  await refresh();
  clock.now += 11 * 60_000;
  await refresh();
  expect(asked).toHaveLength(3);
  expect(changed).toHaveLength(1);
});

test('keeps the list when the harness does not answer, and never asks one that is not ready', async () => {
  const silent = setup(newRoot(), () => null);
  silent.models.refresh();
  await silent.models.settled();
  silent.models.refresh();
  await silent.models.settled();
  expect(silent.asked).toHaveLength(2);
  expect(silent.names()).toContain('Claude Opus');
  const signedOut = setup(newRoot(), () => ANSWER, false);
  signedOut.models.refresh();
  expect(signedOut.asked).toEqual([]);
});

test('reads a session option over ACP, also when its choices are grouped', async () => {
  const root = newRoot();
  const program = join(root, 'agent.js');
  await Bun.write(
    program,
    `let b='';process.stdin.on('data',(d)=>{b+=d;for(let i;(i=b.indexOf('\\n'))>=0;){const m=JSON.parse(b.slice(0,i));b=b.slice(i+1);
const say=(x)=>process.stdout.write(JSON.stringify(x)+'\\n');
if(m.method==='initialize')say({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1}});
if(m.method==='session/new'){say({jsonrpc:'2.0',method:'session/update',params:{}});say({jsonrpc:'2.0',id:m.id,result:{sessionId:'s',configOptions:[{id:'model',currentValue:'a',options:[{name:'New',options:[{value:'a',name:'A 1'}]},{value:'b',name:'B 2'}]}]}});}}});`,
  );
  const target = {
    binaryPath: process.execPath,
    args: [program],
    env: process.env as Record<string, string>,
    cwd: root,
  };
  expect(await acpSessionOption(target, 'model')).toEqual({
    current: 'a',
    choices: [
      { value: 'a', name: 'A 1' },
      { value: 'b', name: 'B 2' },
    ],
  });
  expect(await acpSessionOption(target, 'other')).toBeNull();
});
