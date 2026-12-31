import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { parseEngineArgs } from '../src/cli-args';
import { offerLookupCommand } from '../src/lookup/lookup-command';
import { LOOKUP_NAME_ENV, LookupLine, lookUp } from '../src/lookup/lookup-line';
import {
  SUBAGENT_BRIDGE_PIPE_ENV,
  SUBAGENT_BRIDGE_TOKEN_ENV,
} from '../src/orchestrator/mcp-spawn-bridge';
import { CERTIFIED, liveChat } from './helpers/live-chat';
import { temps } from './helpers/snapshot-repo';

const open: Awaited<ReturnType<typeof liveChat>>[] = [];
afterEach(() => {
  while (open.length > 0) open.pop()?.close();
  temps.cleanup();
});

describe('usagii-lookup', () => {
  test('takes a number, a number and where to go on, or words', async () => {
    const seen: unknown[] = [];
    const env = { [SUBAGENT_BRIDGE_PIPE_ENV]: 'pipe', [SUBAGENT_BRIDGE_TOKEN_ENV]: 'token' };
    const call = async (input: { request: { arguments: unknown } }) => {
      seen.push(input.request.arguments);
      return { ok: true, text: 'found\n[Cut. For more, pass eventId=7 and offset=80.]' };
    };
    for (const words of [['12'], ['12', '800'], ['the', 'walrus 3'], []]) {
      expect((await lookUp(words, env, call)).text).toBe(
        'found\n[Cut. For more, run usagii-lookup 7 80]',
      );
    }
    expect(seen).toEqual([
      { eventId: 12 },
      { eventId: 12, offset: 800 },
      { query: 'the walrus 3' },
      {},
    ]);
    const named = { ...env, [LOOKUP_NAME_ENV]: "'/mnt/c/$1/usagii-lookup'" };
    expect((await lookUp(['12'], named, call)).text).toEndWith(
      "For more, run '/mnt/c/$1/usagii-lookup' 7 80]",
    );
    expect(await lookUp(['12'], {}, call)).toMatchObject({ ok: false });
    const broken = async () => Promise.reject(new Error('pipe closed'));
    expect(await lookUp(['12'], env, broken)).toEqual({
      ok: false,
      text: 'Lookup failed: pipe closed',
    });
  });

  test('the engine takes every word after it as what to look up', () => {
    expect(parseEngineArgs(['--lookup', '--aider-acp', '--version'])).toMatchObject({
      lookup: ['--aider-acp', '--version'],
      version: false,
      pipeName: undefined,
    });
  });

  test('on Windows it is put before the other programs, inside WSL it is named in full', () => {
    const folder = temps.make('usagii-lookup-');
    const base = {
      tools: ['recall_thread_history'],
      pipeName: 'pipe',
      harnessId: 'devin',
      folder,
      envs: [{ PATH: 'C:\\one' }, { Path: 'C:\\two' }],
    } as const;
    const native = offerLookupCommand(base);
    expect(native?.env.Path).toBe([join(folder, 'bin'), 'C:\\two'].join(delimiter));
    expect(native?.note).toContain('`usagii-lookup 12`');
    const wsl = offerLookupCommand({ ...base, wslEngine: "/mnt/c/it's/engine.exe" });
    expect(wsl?.env.Path).toBeUndefined();
    expect(wsl?.note).toMatch(/`'\/.*\/bin\/wsl\/usagii-lookup' 12`/);
    const script = readFileSync(join(folder, 'bin', 'wsl', 'usagii-lookup'), 'utf8');
    expect(script).toContain("exec '/mnt/c/it'\\''s/engine.exe'");
    expect(script).toContain(
      `WSLENV=${SUBAGENT_BRIDGE_PIPE_ENV}/w:${SUBAGENT_BRIDGE_TOKEN_ENV}/w:${LOOKUP_NAME_ENV}/w`,
    );
    // A chat with nothing to look up gets nothing.
    expect(offerLookupCommand({ ...base, tools: [] })).toBeNull();
    expect(offerLookupCommand({ ...base, pipeName: undefined })).toBeNull();
  });

  test('an answer that is only the line asks for it, any other passes on at once', () => {
    const read = (parts: readonly string[]) => {
      let text = '';
      const line = new LookupLine((part) => {
        text += part;
      });
      for (const part of parts) line.write(part);
      const before = text;
      return { words: line.end(), text, before };
    };
    for (const answer of [
      'usagii-lookup 12',
      '\nusagii-lookup the walrus\n',
      '`usagii-lookup 12`\n',
      '```bash\nusagii-lookup 12 800\n```\n',
    ]) {
      const { words, text } = read(answer.split(''));
      expect(words).toBe(/lookup ([\w ]+)/.exec(answer)?.[1]?.trim() ?? '');
      expect(text).toBe('');
    }
    for (const answer of [
      'use it',
      'usagii-lookup 12\nis what I would run',
      '```ts\nconst a = 1;\n```',
    ]) {
      expect(read(answer.split(''))).toEqual({ words: null, text: answer, before: answer });
    }
    expect(read(['usagii-'])).toEqual({ words: null, text: 'usagii-', before: '' });
  });

  test('a harness without MCP gets it after a switch, for this chat and this turn only', async () => {
    const live = await liveChat({
      root: temps.make('usagii-lookup-chat-'),
      endpointFolder: temps.make('usagii-lookup-folder-'),
      subagentBridgePipeName: 'test-pipe',
      setUp: (registry) =>
        registry.setCertification(
          'devin',
          { ...CERTIFIED, verifiedVersion: '3001.0.0' },
          'C:\\Tools\\devin.exe',
        ),
    });
    open.push(live);
    await live.send('the walrus sleeps');
    expect(live.agentTurns.at(-1)?.projectEnv).toEqual({});

    let found = '';
    const askWith = async (tool: 'recall_thread_history' | 'search_artifact') => {
      const token = live.agentTurns.at(-1)?.projectEnv[SUBAGENT_BRIDGE_TOKEN_ENV] ?? '';
      const call = { token, tool, arguments: { query: 'walrus' } };
      return live.ask('context.recall.call', call, 'context.recall.result');
    };
    live.onTurn(async () => {
      found = (await askWith('recall_thread_history')).text;
      expect((await askWith('search_artifact')).ok).toBe(false);
      return [];
    });
    await live.send('take over', 'devin');
    const turn = live.agentTurns.at(-1);
    expect(found).toContain('the walrus sleeps');
    expect(turn?.prompt).toContain('`usagii-lookup 12`');
    expect(turn?.prompt).toEndWith('take over');
    expect(turn?.projectEnv[SUBAGENT_BRIDGE_PIPE_ENV]).toBe('test-pipe');
    expect(turn?.mcpServers ?? []).toEqual([]);
    // The token ends with the turn.
    expect((await askWith('recall_thread_history')).ok).toBe(false);

    // Its session knows the command by now, but still gets a token.
    live.onTurn(() => []);
    await live.send('go on', 'devin');
    expect(live.agentTurns.at(-1)?.prompt).toBe('go on');
    expect(live.agentTurns.at(-1)?.projectEnv[SUBAGENT_BRIDGE_TOKEN_ENV]).toHaveLength(64);
  });
});
