import { AppError } from '../app/router';

/** What this file asks the desktop host for. */
export type ComputerHost = <T>(
  kind: string,
  args: Record<string, unknown>,
  options: { readonly timeoutMs: number; readonly signal?: AbortSignal },
) => Promise<T>;

/** The host ends control when it hears nothing for 15 seconds. */
const KEEP_EVERY_MS = 5_000;
const ARM_TIMEOUT_MS = 15_000;
const TELL_TIMEOUT_MS = 5_000;

/** Numbers that only rise, also after the engine started again: the host remembers which ones are over. */
let last = 0;
const nextNumber = (): number => {
  last = Math.max(last + 1, Date.now());
  return last;
};

/**
 * @primitive ComputerControl
 * @invariants
 * - One turn's right to act, as a rising number the host checks with every action. `stop` ends the number for good,
 *   so nothing that was sent under it still runs, however late it arrives.
 * - Taking control turns on the stop shortcut and the watch for the user's own input. Without both there is none.
 * - The host hears from the engine while control lasts, and ends it when the engine crashed or hangs.
 * @consumers `ComputerTurn`, `packages/engine/test/computer-control.test.ts`; host side `src-tauri/src/computer/lease.rs`
 */
export class ComputerControl {
  private held: number | null = null;
  /** The last number that was used, for the goodbye. */
  private used: number | null = null;
  private keeping: ReturnType<typeof setInterval> | undefined;
  private taking: Promise<number> | null = null;

  constructor(
    private readonly host: ComputerHost,
    private readonly stopKeys: () => Promise<string>,
  ) {}

  /** The number to act with. Takes control first when there is none. */
  async take(signal: AbortSignal): Promise<number> {
    if (this.held !== null) return this.held;
    if (this.taking) return this.taking;
    const run = this.armNew(signal).finally(() => {
      if (this.taking === run) this.taking = null;
    });
    this.taking = run;
    return run;
  }

  private async armNew(signal: AbortSignal): Promise<number> {
    const keys = await this.stopKeys();
    signal.throwIfAborted();
    if (this.held !== null) return this.held;
    const lease = nextNumber();
    this.held = lease;
    this.used = lease;
    try {
      await this.host('computer.arm', { lease, keys }, { timeoutMs: ARM_TIMEOUT_MS, signal });
    } catch (error) {
      this.stop();
      throw error;
    }
    // Stopped while Windows was still getting ready.
    if (this.held !== lease) throw new AppError('stopped');
    clearInterval(this.keeping);
    this.keeping = setInterval(() => this.tell('computer.keep', lease), KEEP_EVERY_MS);
    this.keeping.unref?.();
    return lease;
  }

  /** Ends whatever runs. The next `take` starts anew. */
  stop(): void {
    clearInterval(this.keeping);
    if (this.held === null) return;
    this.tell('computer.stop', this.held);
    this.held = null;
  }

  /** The turn is over: the stop shortcut and the watch go off. */
  release(): void {
    this.stop();
    if (this.used !== null) this.tell('computer.release', this.used);
    this.used = null;
  }

  /**
   * The user stepped in and is asked whether the agent may go on. The pill over other apps shows that question too:
   * `clicked` is their yes there, and the host hears what they said, wherever they said it.
   */
  async question(
    ask: (clicked: AbortSignal) => Promise<void>,
    onGoOn: (listener: (lease: number) => void) => () => void,
  ): Promise<void> {
    const lease = this.used;
    const clicked = new AbortController();
    const off = onGoOn((number) => {
      if (number === lease) clicked.abort();
    });
    let goOn = false;
    try {
      await ask(clicked.signal);
      goOn = true;
    } finally {
      off();
      if (lease !== null) this.tell('computer.answered', lease, { goOn });
    }
  }

  private tell(kind: string, lease: number, more: Record<string, unknown> = {}): void {
    void this.host(kind, { lease, ...more }, { timeoutMs: TELL_TIMEOUT_MS }).catch(() => undefined);
  }
}
