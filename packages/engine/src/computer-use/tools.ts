/** The name agents see in front of the tools. Users' own servers can't take it. */
export const COMPUTER_SERVER = 'usagii-computer';

const WINDOW = { type: 'string', description: 'The window id from list_windows.' };
const REF = { type: 'string', description: 'An element id from the latest look, such as "7-12".' };

const READS = { readOnlyHint: true };
const ACTS = { readOnlyHint: false, destructiveHint: true };
export const TOOLS = [
  {
    name: 'list_windows',
    description:
      "Lists the windows of other apps that are open on the user's computer. Start here. Apps the user blocked are left out.",
    inputSchema: { type: 'object', properties: {} },
    annotations: READS,
  },
  {
    name: 'look',
    description:
      'Reads one window: its buttons, fields and texts, each with an id to act on. Set picture to true only when that is not enough, for example for a drawing or a game. Password fields are hidden. Look again after every change, because old ids stop working.',
    inputSchema: {
      type: 'object',
      properties: { window: WINDOW, picture: { type: 'boolean' } },
      required: ['window'],
    },
    annotations: READS,
  },
  {
    name: 'press',
    description:
      'Presses a button, flips a check box, picks a list entry or opens a menu. Prefer this over click.',
    inputSchema: {
      type: 'object',
      properties: { window: WINDOW, ref: REF },
      required: ['window', 'ref'],
    },
    annotations: ACTS,
  },
  {
    name: 'set_text',
    description: 'Replaces everything in a text field.',
    inputSchema: {
      type: 'object',
      properties: { window: WINDOW, ref: REF, text: { type: 'string' } },
      required: ['window', 'ref', 'text'],
    },
    annotations: ACTS,
  },
  {
    name: 'click',
    description:
      'Clicks an element, or a point in the latest picture of the window (x and y in its pixels). Click a field before typing in it.',
    inputSchema: {
      type: 'object',
      properties: {
        window: WINDOW,
        ref: REF,
        x: { type: 'number' },
        y: { type: 'number' },
        button: { type: 'string', enum: ['left', 'right'] },
        double: { type: 'boolean' },
      },
      required: ['window'],
    },
    annotations: ACTS,
  },
  {
    name: 'type',
    description: 'Types text where the cursor is in the window. A line break presses Enter.',
    inputSchema: {
      type: 'object',
      properties: { window: WINDOW, text: { type: 'string' } },
      required: ['window', 'text'],
    },
    annotations: ACTS,
  },
  {
    name: 'press_keys',
    description:
      'Presses keys together, such as "ctrl+s", "enter" or "shift+tab". Keys that leave the window (Windows key, Alt+Tab) are refused.',
    inputSchema: {
      type: 'object',
      properties: { window: WINDOW, keys: { type: 'string' } },
      required: ['window', 'keys'],
    },
    annotations: ACTS,
  },
  {
    name: 'scroll',
    description:
      'Scrolls the window at an element or a point of the latest picture, or in its middle. Positive steps go down.',
    inputSchema: {
      type: 'object',
      properties: {
        window: WINDOW,
        steps: { type: 'integer', minimum: -30, maximum: 30 },
        ref: REF,
        x: { type: 'number' },
        y: { type: 'number' },
      },
      required: ['window', 'steps'],
    },
    annotations: ACTS,
  },
] as const;

/** What the agent is told when Windows, the window or the user got in the way. */
export const REASONS = {
  window_gone: 'That window is no longer open. Use list_windows again.',
  stale: 'That element changed. Look at the window again and use the new id.',
  not_possible: 'This element does not support that. Try click, or type after clicking it.',
  off_screen: 'This element is not on the screen. Scroll to it first.',
  dialog_open: 'Another window of this app is waiting for an answer. Use list_windows to find it.',
  focus_changed:
    'Another window came to the front, so nothing more was typed or clicked. Look at the window again.',
  covered: 'Another window covers that point. Nothing was clicked.',
  minimized: 'The window is minimized, so there is no picture of it.',
  no_picture: 'No picture could be taken of this window. Look without a picture.',
  unreadable: 'This window could not be read.',
  elevated_target_blocked:
    'This app runs as administrator, and Windows does not let Usagii control it. Tell the user.',
  secure_desktop_blocked:
    'Windows shows a sign-in or permission screen that only the user can answer. Tell the user.',
  input_blocked: 'Windows did not accept the input. Look at the window before trying again.',
  keys_refused: 'These keys are not allowed or not known.',
  text_refused: 'This text has control characters, which can work as shortcuts. Send plain text.',
  clipboard_not_yours:
    'The clipboard holds something the user copied. You can only paste what you copied yourself.',
  stopped: 'The user stopped this. Do not try again.',
  no_control: 'Control ended, because Usagii was busy for too long. Look at the window first.',
  look_first: 'Something happened since you last looked. Look at the window first.',
  cannot_pause: "Usagii can't notice when the user steps in, so it does not control anything now.",
  abort_keys_taken:
    "Another program has Usagii's stop shortcut, so Usagii does not control anything now. Tell the user to choose another shortcut in Settings, Keybindings.",
  unsupported: 'Computer use only works on Windows.',
  timeout: 'The app did not answer in time. Look at the window before trying again.',
} as const;
export type Reason = keyof typeof REASONS;

export const isReason = (code: string): code is Reason => Object.hasOwn(REASONS, code);
