import { randomUUID } from 'node:crypto';
import {
  SUBAGENT_BRIDGE_PIPE_ENV,
  SUBAGENT_BRIDGE_TOKEN_ENV,
} from '../orchestrator/mcp-spawn-bridge';
import { callEngineTextTool, type TextToolReply } from '../orchestrator/text-tool-bridge';

export const LOOKUP_COMMAND = 'usagii-lookup';
/** How the command was started, when its bare name doesn't find it. */
export const LOOKUP_NAME_ENV = 'USAGII_LOOKUP_NAME';
/** Starts this engine as the command; everything after it is what to look up. */
export const LOOKUP_FLAG = '--lookup';
const MAX_LINE_CHARS = 1_200;
const LINE = new RegExp(
  `^\\s*\`{0,3}(?:\\w*\\n)?${LOOKUP_COMMAND}[ \\t]+([^\\n\`]+?)\\s*\`{0,3}\\s*$`,
);

type Env = Readonly<Record<string, string | undefined>>;
type Call = typeof callEngineTextTool;

/** `12` reads event 12, `12 800` goes on at its character 800, anything else is searched for. */
function lookupArguments(words: readonly string[]): Record<string, unknown> {
  const text = words.join(' ').trim();
  const event = /^(\d{1,15})(?: +(\d{1,15}))?$/.exec(text);
  if (event) return { eventId: Number(event[1]), ...(event[2] && { offset: Number(event[2]) }) };
  return text ? { query: text.slice(0, 1_024) } : {};
}

/**
 * @primitive lookUp (`packages/engine/src/lookup/lookup-line.ts`)
 * @invariants
 * - `recall_thread_history` for a harness that takes no MCP servers, as the words after
 *   `usagii-lookup`. The engine finds the chat by the turn's token, so only that chat is in reach,
 *   and only until the turn ends.
 * - Where the answer says how to go on, it names the command and not the tool.
 * - Never throws: a failure is an answer that says so.
 * @consumers `runLookupCommand` (`--lookup`), `runAiderBridge`,
 *   `packages/engine/test/lookup-command.test.ts`
 */
export async function lookUp(
  words: readonly string[],
  env: Env,
  call: Call = callEngineTextTool,
): Promise<TextToolReply> {
  const pipeName = env[SUBAGENT_BRIDGE_PIPE_ENV];
  const token = env[SUBAGENT_BRIDGE_TOKEN_ENV];
  if (!pipeName || !token) {
    return { ok: false, text: `${LOOKUP_COMMAND} works only in a chat in Usagii.` };
  }
  try {
    const request = {
      tool: 'recall_thread_history',
      arguments: lookupArguments(words),
    } as const;
    const { ok, text } = await call({ pipeName, token, request });
    const next = /For more, pass eventId=(\d+) and offset=(\d+)\.\]/g;
    return {
      ok,
      text: text.replace(
        next,
        (_, event: string, offset: string) =>
          `For more, run ${env[LOOKUP_NAME_ENV] || LOOKUP_COMMAND} ${event} ${offset}]`,
      ),
    };
  } catch (error) {
    return {
      ok: false,
      text: `Lookup failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** `usagii-lookup` as a program: prints the answer, and ends with 1 when there is none. */
export async function runLookupCommand(words: readonly string[]): Promise<void> {
  const { ok, text } = await lookUp(words, process.env);
  await Bun.write(ok ? Bun.stdout : Bun.stderr, `${text}\n`);
  process.exitCode = ok ? 0 : 1;
}

/**
 * @primitive LookupLine
 * @invariants
 * - For a harness that can't run commands: an answer that is only a `usagii-lookup` line asks for a
 *   lookup. Such an answer is held back; any other passes on as soon as it can't be one.
 * - `end` gives the words to look up, or `null` with whatever was still held back.
 * @consumers `runAiderBridge`, `packages/engine/test/lookup-command.test.ts`
 */
export class LookupLine {
  private held: string | null = '';

  constructor(private readonly onText: (text: string) => void) {}

  write(text: string): void {
    if (this.held !== null) {
      this.held += text;
      if (!mayBeLookup(this.held)) this.release();
    } else {
      this.onText(text);
    }
  }

  end(): string | null {
    const words = this.held === null ? undefined : LINE.exec(this.held)?.[1];
    if (words !== undefined) return words;
    this.release();
    return null;
  }

  private release(): void {
    if (this.held) this.onText(this.held);
    this.held = null;
  }
}

function mayBeLookup(answer: string): boolean {
  const text = answer.trimStart();
  if (/^`{1,3}\w{0,12}$/.test(text)) return true;
  const line = text.replace(/^`{1,3}(?:\w*\n)?/, '');
  // It is one line, so an answer that goes on below it is an ordinary one.
  if (answer.length > MAX_LINE_CHARS || /\n\s*[^\s`]/.test(line)) return false;
  return line.length < LOOKUP_COMMAND.length
    ? LOOKUP_COMMAND.startsWith(line)
    : line.startsWith(LOOKUP_COMMAND);
}

/** The ACP update that shows a lookup in the chat. */
export const lookupToolCall = (words: string) => ({
  sessionUpdate: 'tool_call',
  toolCallId: randomUUID(),
  title: `${LOOKUP_COMMAND} ${words}`,
  kind: 'search',
  status: 'completed',
});
