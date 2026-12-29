/** What the desktop host tells the pill over other apps to show (`src-tauri/src/control_pill.rs`). */
export interface ControlPillState {
  /** Goes back with the size, so the host knows which state it is for. */
  readonly drawing: number;
  /** The control this is about: "Go on" is for this one only. */
  readonly lease: number;
  readonly app: string;
  readonly paused: boolean;
  /** The stop shortcut as it is saved (`Mod+Alt+Escape`). */
  readonly keys: string;
}

export interface ControlPillPort {
  readonly watch: (listener: (state: ControlPillState) => void) => Promise<void>;
  /** In pixels of the screen; `scale` as a percentage. The window appears when it knows this. */
  readonly drawn: (size: {
    readonly drawing: number;
    readonly width: number;
    readonly height: number;
    readonly scale: number;
  }) => void;
  readonly goOn: (lease: number) => void;
  readonly stop: () => void;
}

function parse(raw: unknown): ControlPillState | null {
  const state = raw as Partial<ControlPillState> | null;
  if (
    typeof state?.drawing !== 'number' ||
    typeof state.lease !== 'number' ||
    typeof state.app !== 'string' ||
    typeof state.paused !== 'boolean' ||
    typeof state.keys !== 'string'
  ) {
    return null;
  }
  const { drawing, lease, app, paused, keys } = state;
  return { drawing, lease, app, paused, keys };
}

/** The port over Tauri's `invoke`. `channel` makes a Tauri channel that hands over what the host sends. */
export function createControlPillPort(
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>,
  channel: (onMessage: (message: unknown) => void) => unknown,
): ControlPillPort {
  const tell = (cmd: string, args?: Record<string, unknown>): void => {
    invoke(cmd, args).catch((error) => console.warn(`${cmd} failed`, error));
  };
  return {
    watch: async (listener) => {
      const page = channel((message) => {
        const state = parse(message);
        if (state) listener(state);
      });
      await invoke('control_pill_watch', { page });
    },
    drawn: (size) => tell('control_pill_size', size),
    goOn: (lease) => tell('control_pill_go_on', { lease }),
    stop: () => tell('control_pill_stop'),
  };
}
