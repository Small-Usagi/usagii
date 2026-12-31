import type { ComputerWindow } from './outline';
import { REASONS } from './tools';

export const MAX_TEXT_CHARS = 5_000;
/** One request's worth of typing: it ends well within its time limit, so none is cut off halfway. */
const TYPE_AT_ONCE = 200;

/** An answer to the agent that ends the call. */
export class Refusal extends Error {}

/** What an agent saw last in a window: ids and picture points only count for this. */
export interface Seen {
  readonly path: string;
  readonly pid: number;
  readonly generation: number;
  readonly refs: ReadonlySet<string>;
  readonly picture: { readonly width: number; readonly height: number } | null;
}

export type Args = Readonly<Record<string, unknown>>;
export type HostAction = Readonly<Record<string, unknown>> & { readonly action: string };

/**
 * @primitive computerActions
 * @invariants
 * - Turns a tool call into what the desktop host gets, or refuses it. Ids and picture points count only for the
 *   latest look at that same program.
 * - An element goes to the host by its id, and the host finds where it is at that moment.
 * - Long text becomes several short requests; those after the first say that they go on, so the host doesn't bring
 *   the window back in front in between.
 * @consumers `ComputerTurn`, `packages/engine/test/computer-use.test.ts`
 */
export function computerActions(
  name: string,
  window: ComputerWindow,
  args: Args,
  latest: Seen | undefined,
): HostAction[] {
  const seen = latest?.path === window.path && latest.pid === window.pid ? latest : undefined;
  const written = (key: string): string => {
    const value = args[key];
    if (typeof value !== 'string') throw new Refusal(`"${key}" is missing.`);
    if (value.length > MAX_TEXT_CHARS) {
      throw new Refusal(`That is too long. Send at most ${MAX_TEXT_CHARS} characters at a time.`);
    }
    return value;
  };
  const element = () => {
    const [generation, index] = written('ref').split('-');
    const ref = `uia-${index}`;
    if (!seen || String(seen.generation) !== generation || !seen.refs.has(ref)) {
      throw new Refusal(REASONS.stale);
    }
    return { ref, generation: seen.generation };
  };
  const place = () => {
    if (args.ref !== undefined) return element();
    const { x, y } = args;
    if (!isNumber(x) || !isNumber(y)) {
      if (name === 'scroll' && x === undefined && y === undefined) return { x: 0.5, y: 0.5 };
      throw new Refusal('Give a ref, or x and y.');
    }
    if (!seen?.picture) throw new Refusal('Look at the window with picture first.');
    const { width, height } = seen.picture;
    if (x < 0 || y < 0 || x >= width || y >= height) {
      throw new Refusal(`That is outside the window, which is ${width} by ${height}.`);
    }
    return { x: x / width, y: y / height };
  };
  switch (name) {
    case 'press':
      return [{ action: 'press', ...element() }];
    case 'set_text':
      return [{ action: 'set_text', ...element(), text: written('text') }];
    case 'click':
      return [
        {
          action: 'click',
          ...place(),
          button: args.button === 'right' ? 'right' : 'left',
          double: args.double === true,
        },
      ];
    case 'type':
      return typing(written('text'));
    case 'press_keys':
      return [{ action: 'keys', keys: written('keys') }];
    default: {
      const steps = Math.trunc(Number(args.steps) || 0);
      return [{ action: 'scroll', ...place(), steps }];
    }
  }
}

const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

function typing(text: string): HostAction[] {
  // By whole characters, which is also how the host counts what it typed.
  const letters = Array.from(text.replaceAll('\r\n', '\n'));
  // Some fields take these as shortcuts, pasting among them.
  if (letters.some((letter) => letter !== '\n' && letter !== '\t' && /^\p{Cc}$/u.test(letter))) {
    throw new Refusal(REASONS.text_refused);
  }
  const parts: HostAction[] = [];
  for (let from = 0; from < letters.length || from === 0; from += TYPE_AT_ONCE) {
    parts.push({
      action: 'type',
      text: letters.slice(from, from + TYPE_AT_ONCE).join(''),
      ...(from > 0 ? { goesOn: true } : {}),
    });
  }
  return parts;
}
