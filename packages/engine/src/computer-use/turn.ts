import type { ComputerSettings, UiaSnapshot } from '@usagii/shared';
import { AppError } from '../app/router';
import type { McpRelaySession } from '../mcp/relay';
import { rpcSession } from '../mcp/rpc-session';
import type { McpAsk, McpTurnInput } from '../mcp/service';
import { type Args, computerActions, Refusal, type Seen } from './actions';
import { ComputerControl, type ComputerHost } from './control';
import { type ComputerWindow, windowList, windowOutline } from './outline';
import { computerAppPolicy } from './policy';
import { COMPUTER_SERVER, isReason, REASONS, TOOLS } from './tools';

const LOOK_TIMEOUT_MS = 30_000;
const ACT_TIMEOUT_MS = 90_000;
/** A turn that got lost in a loop must not go on for hours. */
export const MAX_ACTIONS = 200;
export const MAX_PICTURES = 100;
/** At most ten actions a second, so the user can follow and step in. */
const ACTION_GAP_MS = 100;

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
interface Reply {
  readonly isError?: true;
  readonly content: readonly Content[];
}

export interface ComputerTurnInput extends McpTurnInput {
  readonly threadId: string;
}

export interface ComputerUseDeps {
  readonly settings: (root: string | null) => Promise<ComputerSettings>;
  /** Ties an "Always allow" without a path to the program it was used for. */
  readonly pin: (root: string | null, program: { app: string; path: string }) => Promise<void>;
  /** The stop shortcut in effect. */
  readonly stopKeys: () => Promise<string>;
  /** "Go on" on the pill over other apps, with the number of the control that was paused. */
  readonly onGoOn: (listener: (lease: number) => void) => () => void;
  readonly host: ComputerHost;
}

/** What the turns of all chats share. */
export interface ComputerDesk {
  readonly isAllowed: (key: string) => boolean;
  readonly allow: (key: string) => void;
  /** Whether this chat allowed another program with the same file name. */
  readonly knowsAnother: (window: ComputerWindow) => boolean;
  readonly take: (who: object) => boolean;
  readonly release: (who: object) => void;
}

const text = (value: string): Reply => ({ content: [{ type: 'text', text: value }] });

/** The host's code for what went wrong, and how much of a text was typed before that. */
const problemOf = (error: unknown): { code: string; typed: number } => {
  if (!(error instanceof AppError)) return { code: '', typed: 0 };
  const [code = '', typed] = error.code.replace(/^host_/, '').split(':');
  return { code, typed: Number(typed) || 0 };
};

/**
 * @primitive ComputerTurn
 * @invariants
 * - Actions run one after another, also when the agent sends several at once. One that was sent before the user
 *   stepped in, or before something went wrong, never runs after it.
 * - When the user steps in, control ends at once. After their yes the agent has to look at a window again before it
 *   acts there, and nothing is repeated for it.
 * - Settings are read again after every question, so what the user changed while it was open counts.
 * - Limits per turn: `MAX_ACTIONS`, `MAX_PICTURES`, ten actions a second.
 * @consumers `ComputerUseService`, `packages/engine/test/computer-use.test.ts`
 */
export class ComputerTurn {
  private readonly seen = new Map<string, Seen>();
  private readonly over = new AbortController();
  private readonly control: ComputerControl;
  /** Rises whenever what the agent knows about the screen stops counting. */
  private epoch = 0;
  private queue: Promise<unknown> = Promise.resolve();
  /** Answering a question took the mouse or the keyboard: that doesn't pause the action it was about. */
  private answered = false;
  private stopped = false;
  private actions = 0;
  private pictures = 0;
  private lastAction = 0;

  constructor(
    private readonly deps: ComputerUseDeps,
    private readonly input: ComputerTurnInput,
    private readonly desk: ComputerDesk,
  ) {
    this.control = new ComputerControl(deps.host, deps.stopKeys);
  }

  end(): void {
    this.over.abort();
    this.control.release();
    this.desk.release(this);
  }

  session(): McpRelaySession {
    return rpcSession({
      name: 'Computer use',
      tools: async () => {
        const { enabled, control } = await this.deps.settings(this.input.root);
        if (!enabled) return [];
        return TOOLS.filter(
          (tool) => tool.annotations.readOnlyHint || (control && !this.input.readOnly),
        );
      },
      call: (name, args, signal) =>
        this.call(name, args, AbortSignal.any([signal, this.over.signal])),
    });
  }

  private async call(name: string, args: Args, signal: AbortSignal): Promise<Reply> {
    try {
      const tool = TOOLS.find((known) => known.name === name);
      if (!tool) throw new Refusal(`There is no tool named ${name}.`);
      const acts = !tool.annotations.readOnlyHint;
      await this.settings(acts);
      if (await this.input.refuses(`mcp__${COMPUTER_SERVER}__${name}`, { ...args })) {
        throw new Refusal('The user does not allow this tool.');
      }
      if (name === 'list_windows') {
        return text(windowList(await this.windows(await this.settings(false), signal)));
      }
      if (!acts) return await this.look(args, signal);
      return await this.inTurn(() => this.act(name, args, signal));
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: this.explain(error, signal) }] };
    }
  }

  private explain(error: unknown, signal: AbortSignal): string {
    if (error instanceof Refusal) return error.message;
    if (signal.aborted) return REASONS.stopped;
    const { code, typed } = problemOf(error);
    const reason = isReason(code) ? REASONS[code] : 'This did not work.';
    return typed > 0 ? `${reason} ${typed} characters were typed before that.` : reason;
  }

  /** The settings right now, or a refusal when they don't let the agent go on. */
  private async settings(acts: boolean): Promise<ComputerSettings> {
    const settings = await this.deps.settings(this.input.root);
    if (!settings.enabled) throw new Refusal('The user switched computer use off.');
    if (acts && this.input.readOnly) throw new Refusal('This chat is read-only.');
    if (acts && !settings.control) {
      throw new Refusal('The user only lets agents look at windows.');
    }
    return settings;
  }

  private async windows(
    settings: ComputerSettings,
    signal: AbortSignal,
  ): Promise<ComputerWindow[]> {
    const windows = await this.deps.host<ComputerWindow[]>(
      'computer.windows',
      {},
      { timeoutMs: LOOK_TIMEOUT_MS, signal },
    );
    return windows.filter((window) => computerAppPolicy(settings, window).policy !== 'deny');
  }

  /** The window, once the user allows it. A question can stay open for long, so after one everything is read again. */
  private async permitted(
    id: unknown,
    acts: boolean,
    signal: AbortSignal,
  ): Promise<{ readonly window: ComputerWindow; readonly settings: ComputerSettings }> {
    for (;;) {
      const settings = await this.settings(acts);
      const window = (await this.windows(settings, signal)).find((open) => open.window === id);
      if (!window) throw new Refusal(REASONS.window_gone);
      if (!(await this.askFor(window, settings, acts, signal))) return { window, settings };
    }
  }

  /** Asks once per chat for a program that isn't always allowed. `false`: there was nothing to ask. */
  private async askFor(
    window: ComputerWindow,
    settings: ComputerSettings,
    acts: boolean,
    signal: AbortSignal,
  ): Promise<boolean> {
    const { policy, lookAlike, unpinned } = computerAppPolicy(settings, window);
    if (policy === 'allow') {
      if (unpinned) await this.deps.pin(this.input.root, window);
      return false;
    }
    const control = `control:${window.path}`;
    const look = `look:${window.path}`;
    if (this.desk.isAllowed(control) || (!acts && this.desk.isAllowed(look))) return false;
    // One question covers everything the chat may do, so it isn't asked again for the first click.
    const both = settings.control && !this.input.readOnly;
    const key = both ? control : look;
    // Two programs can have one name: then the user has to see which one it is.
    const name =
      lookAlike || this.desk.knowsAnother(window) ? `${window.name} (${window.path})` : window.name;
    await this.ask(
      {
        toolKey: key,
        title: both ? `Look at and control ${name}` : `Look at ${name}`,
        reads: !both,
      },
      signal,
    );
    this.desk.allow(key);
    return true;
  }

  private async ask(call: Omit<McpAsk, 'force'>, signal: AbortSignal): Promise<void> {
    const yes = await this.input.ask(
      { ...call, toolKey: `mcp__${COMPUTER_SERVER}__${call.toolKey}`, force: true },
      signal,
    );
    if (!yes) throw new Refusal('The user did not allow this.');
    this.answered = true;
  }

  private async look(args: Args, signal: AbortSignal): Promise<Reply> {
    const { window } = await this.permitted(args.window, false, signal);
    const picture = args.picture === true;
    if (picture && this.pictures >= MAX_PICTURES) {
      throw new Refusal('That were too many pictures for one turn. Look without a picture.');
    }
    if (picture) this.pictures += 1;
    const { epoch } = this;
    const found = await this.deps.host<
      UiaSnapshot & { picture?: { data: string; width: number; height: number } }
    >(
      'computer.look',
      { window: window.window, app: window.app, path: window.path, pid: window.pid, picture },
      { timeoutMs: LOOK_TIMEOUT_MS, signal },
    );
    // When something happened in the meantime, this may show the window from before.
    if (epoch === this.epoch) {
      this.seen.set(window.window, {
        path: window.path,
        pid: window.pid,
        generation: found.generation,
        refs: new Set(found.nodes.map(({ refId }) => refId)),
        picture: found.picture ?? null,
      });
    }
    const content: Content[] = [{ type: 'text', text: windowOutline(window, found) }];
    if (found.picture) {
      content.push({ type: 'image', data: found.picture.data, mimeType: 'image/png' });
    }
    return { content };
  }

  /** Runs actions in the order they came, and drops those that waited while something went wrong. */
  private inTurn(run: () => Promise<Reply>): Promise<Reply> {
    const { epoch } = this;
    const result = this.queue.then(() => {
      if (this.stopped) throw new Refusal(REASONS.stopped);
      if (epoch !== this.epoch) throw new Refusal(REASONS.look_first);
      return run();
    });
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** Control is over, and what the agent saw no longer counts. */
  private interrupt(): void {
    this.control.stop();
    this.epoch += 1;
    this.seen.clear();
  }

  private async act(name: string, args: Args, signal: AbortSignal): Promise<Reply> {
    signal.throwIfAborted();
    const { window, settings } = await this.permitted(args.window, true, signal);
    const seen = this.seen.get(window.window);
    if (this.epoch > 0 && !(seen && seen.path === window.path && seen.pid === window.pid)) {
      throw new Refusal(REASONS.look_first);
    }
    const actions = computerActions(name, window, args, seen);
    if (!this.desk.take(this)) {
      throw new Refusal('Another chat is controlling the computer. Try again when it is done.');
    }
    if (this.actions >= MAX_ACTIONS) {
      throw new Refusal(
        `You already did ${MAX_ACTIONS} things in this turn. Tell the user how far you got.`,
      );
    }
    this.actions += 1;
    await Bun.sleep(Math.max(0, this.lastAction + ACTION_GAP_MS - Date.now()));
    if (this.answered) {
      this.answered = false;
      this.control.stop();
    }
    // The host only knows that something stopped, so it is told right away.
    const stop = () => this.interrupt();
    signal.addEventListener('abort', stop, { once: true });
    let typed = 0;
    try {
      signal.throwIfAborted();
      const lease = await this.control.take(signal);
      for (const action of actions) {
        signal.throwIfAborted();
        await this.deps.host(
          'computer.act',
          {
            lease,
            pause: settings.pause,
            window: window.window,
            app: window.app,
            path: window.path,
            pid: window.pid,
            ...action,
          },
          { timeoutMs: ACT_TIMEOUT_MS, signal },
        );
        if (action.action === 'type') typed += Array.from(String(action.text)).length;
      }
      return text('Done. Look at the window to check the result.');
    } catch (error) {
      if (signal.aborted) throw error;
      const problem = problemOf(error);
      typed += problem.typed;
      if (problem.code === 'user_active') return await this.goOn(window, typed, signal);
      if (problem.code === 'stopped') {
        this.stopped = true;
        this.interrupt();
      } else if (problem.code === 'timeout' || problem.code === 'no_control') {
        this.interrupt();
      }
      throw typed > 0 ? new AppError(`${problem.code}:${typed}`) : error;
    } finally {
      this.lastAction = Date.now();
      signal.removeEventListener('abort', stop);
    }
  }

  /** The user stepped in: nothing goes on without their yes, and without a new look. */
  private async goOn(window: ComputerWindow, typed: number, signal: AbortSignal): Promise<never> {
    this.interrupt();
    try {
      await this.control.question(
        (clicked) =>
          this.ask(
            {
              toolKey: 'go-on',
              title: `You used the computer. Go on in ${window.name}`,
              yes: clicked,
            },
            signal,
          ),
        this.deps.onGoOn,
      );
    } catch (error) {
      this.stopped = true;
      throw error;
    } finally {
      // What was seen while the question was open is from before the answer.
      this.interrupt();
    }
    const far = typed > 0 ? `after ${typed} characters` : 'before this was done';
    throw new Refusal(
      `The user stepped in ${far} and lets you go on. Look at the window first, then do what is left.`,
    );
  }
}
