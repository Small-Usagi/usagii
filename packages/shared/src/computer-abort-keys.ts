/** The shortcut that stops agents while one controls the computer, among the app's shortcuts. */
export const COMPUTER_ABORT_HOTKEY_ID = 'computer.abort';
export const COMPUTER_ABORT_DEFAULT_KEYS = 'Mod+Alt+Escape';

/**
 * Why keys can't be the stop shortcut: `too_simple` would take keys people type with in every app, `reserved`
 * belongs to Windows, and `unsupported` is no single combination with a key Usagii can claim everywhere.
 */
export type ComputerAbortKeysProblem = 'too_simple' | 'reserved' | 'unsupported';

const MODIFIERS: Readonly<Record<string, 'ctrl' | 'alt' | 'shift' | 'windows'>> = {
  mod: 'ctrl',
  ctrl: 'ctrl',
  control: 'ctrl',
  alt: 'alt',
  option: 'alt',
  shift: 'shift',
  meta: 'windows',
  win: 'windows',
  super: 'windows',
  command: 'windows',
  cmd: 'windows',
};
const F_KEY = /^f(?:[1-9]|1\d|2[0-4])$/;
const OTHER_KEY =
  /^(?:[a-z\d]|esc(?:ape)?|enter|return|tab|space|backspace|del(?:ete)?|insert|home|end|pageup|pagedown|pause|(?:arrow)?(?:up|down|left|right))$/;

/**
 * @primitive computerAbortKeysProblem
 * @invariants
 * - The same rules as `AbortKeys::parse` in `src-tauri/src/computer/keys.rs`, which has the last word.
 *   `packages/shared/fixtures/computer-abort-keys.json` keeps the two alike.
 * - Whether another program already has the keys only the desktop host knows (`computer.abortKeys.check`).
 * @consumers `KeybindingsSettingsPanel`, `computer-use/stop-keys.ts` (engine)
 */
export function computerAbortKeysProblem(keys: string): ComputerAbortKeysProblem | null {
  const parts = keys.split('+').map((part) => part.trim().toLowerCase());
  const key = parts.pop() ?? '';
  const held = new Set<string>();
  for (const part of parts) {
    const modifier = Object.hasOwn(MODIFIERS, part) ? MODIFIERS[part] : undefined;
    if (modifier === 'windows') return 'reserved';
    if (!modifier) return 'unsupported';
    held.add(modifier);
  }
  const isFKey = F_KEY.test(key);
  if (!isFKey && !OTHER_KEY.test(key)) return 'unsupported';
  const ctrl = held.has('ctrl');
  const alt = held.has('alt');
  const isEscape = key === 'escape' || key === 'esc';
  const reserved =
    key === 'f12' ||
    (alt && (key === 'tab' || key === 'f4')) ||
    (alt && !ctrl && (isEscape || key === 'space')) ||
    (ctrl && !alt && isEscape) ||
    (ctrl && alt && (key === 'delete' || key === 'del'));
  if (reserved) return 'reserved';
  return held.size >= 2 || (isFKey && (ctrl || alt)) ? null : 'too_simple';
}

/** The keys in effect for a saved value: the user's own, or the default. The stop shortcut can't be switched off. */
export function computerAbortKeys(own: unknown): string {
  return typeof own === 'string' && computerAbortKeysProblem(own) === null
    ? own
    : COMPUTER_ABORT_DEFAULT_KEYS;
}
