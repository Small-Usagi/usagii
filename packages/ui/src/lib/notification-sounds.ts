/** Notes as [frequency, start in seconds, length in seconds]. */
const SOUNDS: Readonly<Record<string, readonly (readonly [number, number, number])[]>> = {
  chime: [
    [784, 0, 0.5],
    [1175, 0.12, 0.7],
  ],
  bell: [
    [1319, 0, 1],
    [2637, 0, 0.5],
  ],
  pop: [[523, 0, 0.12]],
  knock: [
    [196, 0, 0.1],
    [196, 0.16, 0.1],
  ],
  rise: [
    [523, 0, 0.18],
    [659, 0.1, 0.18],
    [784, 0.2, 0.45],
  ],
};

let audio: AudioContext | undefined;

/** Plays one of the notification sounds; `none`, volume 0 or a browser without audio stay silent. */
export function playSound(sound: string, volume: number): void {
  const notes = SOUNDS[sound];
  if (!notes || volume === 0) return;
  const Ctor = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
  if (!Ctor) return;
  audio ??= new Ctor();
  if (audio.state === 'suspended') void audio.resume().catch(() => undefined);
  for (const [frequency, start, length] of notes) {
    const at = audio.currentTime + start;
    const tone = audio.createOscillator();
    const gain = audio.createGain();
    tone.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.25 * (volume / 100), at + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
    tone.connect(gain).connect(audio.destination);
    tone.start(at);
    tone.stop(at + length);
  }
}

/** Plays any sound and spawns an in-app toast for a `notifications.show` event. */
export function presentNotification(
  event: {
    readonly kind: string;
    readonly threadId?: string;
    readonly title: string;
    readonly body: string;
    readonly toast: boolean;
    readonly sound?: 'done' | 'waiting';
  },
  settings: { readonly doneSound: string; readonly waitingSound: string; readonly volume: number },
  deps: {
    readonly activeThreadId: string | null;
    readonly openLabel: string;
    readonly onOpen: (threadId: string) => void;
    readonly onRefresh: () => void;
    readonly spawn: (
      tone: 'error' | 'success' | 'info',
      message: string,
      actionLabel?: string,
      onAction?: () => void,
    ) => void;
  },
): void {
  if (event.threadId) deps.onRefresh();
  if (event.sound) {
    playSound(event.sound === 'done' ? settings.doneSound : settings.waitingSound, settings.volume);
  }
  if (!event.toast) return;
  const tone =
    event.kind === 'problem' || event.kind === 'checks'
      ? 'error'
      : event.kind === 'done'
        ? 'success'
        : 'info';
  const open =
    event.threadId && event.threadId !== deps.activeThreadId
      ? () => deps.onOpen(event.threadId as string)
      : undefined;
  deps.spawn(tone, `${event.title}: ${event.body}`, open ? deps.openLabel : undefined, open);
}
