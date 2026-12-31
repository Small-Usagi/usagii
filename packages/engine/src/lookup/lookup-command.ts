import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import {
  SUBAGENT_BRIDGE_PIPE_ENV,
  SUBAGENT_BRIDGE_TOKEN_ENV,
} from '../orchestrator/mcp-spawn-bridge';
import type { TextBridgeToolName } from '../orchestrator/text-tool-bridge';
import { LOOKUP_COMMAND, LOOKUP_FLAG, LOOKUP_NAME_ENV } from './lookup-line';

declare const USAGII_STANDALONE: boolean;

/** Hand the paths to the `.cmd` file: `cmd` would misread letters like `é` in the file itself. */
const ENGINE_ENV = 'USAGII_LOOKUP_ENGINE';
const MAIN_ENV = 'USAGII_LOOKUP_MAIN';

const quoted = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

function save(path: string, text: string): void {
  if (existsSync(path) && readFileSync(path, 'utf8') === text) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

/**
 * Writes the command into `folder`: for PowerShell and cmd, for Git Bash, and for Linux when `wslEngine` (this engine's
 * program as Linux sees it) is given. Returns the folder with the first two and the Linux path of the last.
 */
function writeCommands(folder: string, wslEngine: string | null | undefined) {
  const standalone = typeof USAGII_STANDALONE !== 'undefined' && USAGII_STANDALONE;
  const main = standalone ? null : resolve(import.meta.dir, '../main.ts');
  const args = [...(main ? [main] : []), LOOKUP_FLAG];
  const bin = join(folder, 'bin');
  const program = `"%${ENGINE_ENV}%"${main ? ` "%${MAIN_ENV}%"` : ''}`;
  save(join(bin, `${LOOKUP_COMMAND}.cmd`), `@${program} ${LOOKUP_FLAG} %*\r\n`);
  const env = { [ENGINE_ENV]: process.execPath, ...(main ? { [MAIN_ENV]: main } : {}) };
  const forSh = (program: string) => [program, ...args].map(quoted).join(' ');
  save(join(bin, LOOKUP_COMMAND), `#!/bin/sh\nexec ${forSh(process.execPath)} "$@"\n`);
  if (!wslEngine) return { bin, env, linux: null };
  const path = join(bin, 'wsl', LOOKUP_COMMAND);
  // Linux can start Windows programs, and `WSLENV` names the variables they get.
  const names = `${SUBAGENT_BRIDGE_PIPE_ENV}/w:${SUBAGENT_BRIDGE_TOKEN_ENV}/w:${LOOKUP_NAME_ENV}/w`;
  const linux = path
    .replaceAll('\\', '/')
    .replace(/^([A-Za-z]):/, (_, drive: string) => `/mnt/${drive.toLowerCase()}`);
  // Quoted twice: the shell takes one layer off, and the other is for whoever runs it again.
  const vars = `${LOOKUP_NAME_ENV}=${quoted(quoted(linux))} WSLENV=${names}`;
  save(path, `#!/bin/sh\n${vars} exec ${forSh(wslEngine)} "$@"\n`);
  return { bin, env, linux };
}

export interface LookupCommand {
  readonly token: string;
  /** For the harness and every command it runs. */
  readonly env: Readonly<Record<string, string>>;
  /** Tells the agent about the command. */
  readonly note: string;
}

/**
 * @primitive offerLookupCommand (`packages/engine/src/lookup/lookup-command.ts`)
 * @invariants
 * - Gives a harness that takes no MCP servers `recall_thread_history` as a program it can run,
 *   `usagii-lookup`. `null` when the turn has no lookup or no pipe to the engine.
 * - On Windows the program is found through `Path`; inside WSL the note names its whole path.
 * - Aider runs no commands, so it answers with the line instead and `runAiderBridge` looks it up.
 * - Running it is a command like any other: the harness asks before it as before the rest.
 * @consumers `DurableChatService`, `packages/engine/test/lookup-command.test.ts`
 */
export function offerLookupCommand(input: {
  readonly tools: readonly TextBridgeToolName[] | undefined;
  readonly pipeName: string | undefined;
  readonly harnessId: string;
  readonly folder: string;
  readonly wslEngine?: string | null;
  /** What the harness starts with; the later one wins. */
  readonly envs: readonly (Readonly<Record<string, string | undefined>> | undefined)[];
}): LookupCommand | null {
  if (!input.pipeName || !input.tools?.includes('recall_thread_history')) return null;
  const token = randomBytes(32).toString('hex');
  const auth = {
    [SUBAGENT_BRIDGE_PIPE_ENV]: input.pipeName,
    [SUBAGENT_BRIDGE_TOKEN_ENV]: token,
  };
  const what = (command: string) =>
    `\`${command} 12\` reads the message with event_id 12 in full, \`${command} some words\` searches.`;
  const about = 'Earlier parts of this chat may not be shown to you, but you can look them up.';
  if (input.harnessId === 'aider') {
    const how = 'Answer with only this one line, and you get the result as the next message:';
    return { token, env: auth, note: `${about} ${how} ${what(LOOKUP_COMMAND)}` };
  }
  const { bin, env: program, linux } = writeCommands(input.folder, input.wslEngine);
  const note = `${about} Run this command: ${what(linux ? quoted(linux) : LOOKUP_COMMAND)}`;
  if (linux) return { token, env: auth, note };
  const paths = input.envs.flatMap((env) =>
    Object.entries(env ?? {}).flatMap(([name, value]) => (/^path$/i.test(name) && value) || []),
  );
  const path = [bin, paths.at(-1)].filter(Boolean).join(delimiter);
  return { token, env: { ...auth, ...program, Path: path }, note };
}
