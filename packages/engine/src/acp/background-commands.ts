import { randomUUID } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';
import {
  BACKGROUND_COMMANDS_MAX,
  BACKGROUND_OUTPUT_LINES,
  BACKGROUND_TEXT_CHARS,
  type BackgroundCommandState,
} from '@usagii/shared';

/** A command `WorktreeBroker` started for an agent. */
export interface StartedTerminal {
  readonly command: string;
  /** The end of the output so far. */
  readonly output: () => string;
  readonly exited: Promise<{ readonly exitCode: number | null; readonly signal: string | null }>;
  /** Whether it was ended on purpose, by the user, the agent or the end of the turn. */
  readonly killed: () => boolean;
  readonly stop: () => Promise<void>;
}

interface Entry {
  state: BackgroundCommandState;
  /** Absent once it ended, which frees its output buffer. */
  terminal?: StartedTerminal;
}

/** The last lines as a terminal would show them: no colour codes, and only the end of a redrawn line. */
export function outputTail(text: string): string[] {
  return stripVTControlCharacters(text.replaceAll('\r\n', '\n'))
    .split('\n')
    .map((line) => line.slice(line.lastIndexOf('\r') + 1).trimEnd())
    .filter((line) => line.length > 0)
    .slice(-BACKGROUND_OUTPUT_LINES)
    .map((line) => line.slice(0, BACKGROUND_TEXT_CHARS));
}

/**
 * @primitive BackgroundCommands
 * @invariants
 * - A command joins its chat's list once it has run for `joinAfterMs`; a shorter one never shows.
 * - Covers commands run through `terminal/create` in a chat's own turns. A harness that runs shells itself reports
 *   none, and a turn ends every command it started, so nothing here outlives its turn.
 * - `stopped` means ended on purpose; any other exit code than 0 is `failed`.
 * - Kept in memory: at most `BACKGROUND_COMMANDS_MAX` per chat, and ended ones make room first.
 * - Listeners get the whole list, at most once per `refreshMs` while a command prints.
 * @consumers `DurableChatService`, `packages/engine/src/app/background.ts`
 */
export class BackgroundCommands {
  private readonly byThread = new Map<string, Entry[]>();
  private readonly listeners = new Set<
    (threadId: string, commands: BackgroundCommandState[]) => void
  >();
  private readonly joinAfterMs: number;
  private readonly refreshMs: number;

  constructor(options: { readonly joinAfterMs?: number; readonly refreshMs?: number } = {}) {
    this.joinAfterMs = options.joinAfterMs ?? 10_000;
    this.refreshMs = options.refreshMs ?? 1_000;
  }

  track(threadId: string, terminal: StartedTerminal): void {
    const startedAt = Date.now();
    let entry: Entry | undefined;
    let refresh: ReturnType<typeof setInterval> | undefined;
    const join = setTimeout(() => {
      entry = {
        terminal,
        state: {
          id: randomUUID(),
          command: terminal.command.slice(0, BACKGROUND_TEXT_CHARS),
          status: 'running',
          startedAt,
          output: outputTail(terminal.output()),
        },
      };
      this.add(threadId, entry);
      refresh = setInterval(() => {
        if (!entry) return;
        const output = outputTail(terminal.output());
        if (output.join('\n') === entry.state.output.join('\n')) return;
        entry.state = { ...entry.state, output };
        this.changed(threadId);
      }, this.refreshMs);
      refresh.unref?.();
    }, this.joinAfterMs);
    join.unref?.();
    void terminal.exited.then(({ exitCode }) => {
      clearTimeout(join);
      clearInterval(refresh);
      if (!entry) return;
      entry.state = {
        ...entry.state,
        status: terminal.killed() ? 'stopped' : exitCode === 0 ? 'done' : 'failed',
        finishedAt: Date.now(),
        ...(exitCode === null ? {} : { exitCode }),
        output: outputTail(terminal.output()),
      };
      entry.terminal = undefined;
      this.changed(threadId);
    });
  }

  list(threadId: string): BackgroundCommandState[] {
    return (this.byThread.get(threadId) ?? []).map((entry) => entry.state);
  }

  /** False when there is no such command, or it already ended. */
  async stop(threadId: string, id: string): Promise<boolean> {
    const terminal = this.byThread.get(threadId)?.find((e) => e.state.id === id)?.terminal;
    if (!terminal) return false;
    await terminal.stop();
    return true;
  }

  subscribe(listener: (threadId: string, commands: BackgroundCommandState[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private add(threadId: string, entry: Entry): void {
    const entries = [...(this.byThread.get(threadId) ?? []), entry];
    while (entries.length > BACKGROUND_COMMANDS_MAX) {
      const ended = entries.findIndex((e) => !e.terminal);
      entries.splice(Math.max(0, ended), 1);
    }
    this.byThread.set(threadId, entries);
    this.changed(threadId);
  }

  private changed(threadId: string): void {
    const commands = this.list(threadId);
    for (const listener of this.listeners) listener(threadId, commands);
  }
}
