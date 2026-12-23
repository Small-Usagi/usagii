/** Notifications redesign mock: when to notify, about what, and with which sound. "Send test" shows a stand-in toast. */
import { createSignal, createStore, For, onCleanup, Show } from 'solid-js';
import { Button, SegmentedControl, Select, Switch } from '../../components/primitives';
import { IconButton, RangeSlider } from '../../primitives/controls';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import {
  Bell,
  ChatQuestion,
  CircleCheck,
  Download,
  Eye,
  Gauge,
  Hand,
  ListChecks,
  Monitor,
  ShieldAlert,
  Volume2,
  X,
  Zap,
} from '../../primitives/icon';
import { AnchorTabs } from './AnchorTabs';
import { type RowGlyph, rowIcon } from './row-icon';

const TABS = [
  { id: 'show', label: 'Notifications' },
  { id: 'events', label: 'Notify me when' },
  { id: 'sounds', label: 'Sounds' },
] as const;
const sectionId = (id: string) => `ura-set-notifications-${id}`;

const EVENTS = [
  ['permission', 'Agent needs permission', 'It waits until you allow or deny.', Hand],
  ['question', 'Agent asks a question', 'It waits for your answer.', ChatQuestion],
  [
    'problem',
    'Something goes wrong',
    'A reply stopped with an error, or an account was signed out.',
    ShieldAlert,
  ],
  ['checks', 'Checks fail', "A project's checks found a problem after a reply.", ListChecks],
  ['limits', 'A plan runs low', 'And again once it resets.', Gauge],
  ['update', 'An update is ready', 'A new version of Usagii can be installed.', Download],
] as const satisfies readonly (readonly [string, string, string, RowGlyph])[];
type EventId = 'done' | (typeof EVENTS)[number][0];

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
const SOUND_OPTIONS = [
  { value: 'none', label: 'None' },
  { value: 'chime', label: 'Chime' },
  { value: 'bell', label: 'Bell' },
  { value: 'pop', label: 'Pop' },
  { value: 'knock', label: 'Knock' },
  { value: 'rise', label: 'Rise' },
];

let audio: AudioContext | undefined;
function play(sound: string, volume: number) {
  const notes = SOUNDS[sound];
  if (!notes || volume === 0) return;
  audio ??= new AudioContext();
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

interface NotificationState {
  when: 'always' | 'away' | 'never';
  content: 'message' | 'chat' | 'project';
  badge: boolean;
  flash: boolean;
  events: Record<EventId, boolean>;
  /** Seconds a reply must have taken before "done" is worth a notification. */
  minSeconds: string;
  /** Percent left of a plan. */
  lowAt: string;
  doneSound: string;
  waitingSound: string;
  volume: number;
}

/** Lives in the mock root, so values survive switching sections. */
export function createNotificationMock() {
  const defaults = (): NotificationState => ({
    when: 'away',
    content: 'message',
    badge: true,
    flash: true,
    events: {
      done: true,
      permission: true,
      question: true,
      problem: true,
      checks: true,
      limits: false,
      update: true,
    },
    minSeconds: '30',
    lowAt: '10',
    doneSound: 'chime',
    waitingSound: 'knock',
    volume: 60,
  });
  const [state, setState] = createStore<NotificationState>(defaults());
  return {
    state,
    reset: () =>
      setState((draft) => {
        Object.assign(draft, defaults());
      }),
    set: <K extends keyof NotificationState>(key: K, value: NotificationState[K]) =>
      setState((draft) => {
        draft[key] = value;
      }),
    setEvent: (id: EventId, on: boolean) =>
      setState((draft) => {
        draft.events[id] = on;
      }),
  };
}
export type NotificationMockApi = ReturnType<typeof createNotificationMock>;

const WHEN_COPY = {
  always: 'Every time, even while you have the chat open.',
  away: "Only when you aren't looking at the chat.",
  never: 'Nothing pops up. Sounds and the taskbar still work.',
};

const CONTENT_COPY = {
  message: 'The chat name and the first line of the reply.',
  chat: 'The chat name and what happened, without the reply.',
  project: 'What happened and where. Good when others see your screen.',
};
const TOAST = {
  message: ['Fix the login redirect', 'Done. The redirect works and all 14 tests pass.'],
  chat: ['Fix the login redirect', 'Agent is done'],
  project: ['shop-web', 'Agent is done'],
} as const;

export function NotificationsPage(props: { readonly api: NotificationMockApi }) {
  const s = props.api.state;
  const set = props.api.set;
  const off = () => s.when === 'never';
  const [toast, setToast] = createSignal(false);
  let timer: number | undefined;
  onCleanup(() => clearTimeout(timer));
  const test = () => {
    clearTimeout(timer);
    setToast(true);
    play(s.doneSound, s.volume);
    timer = window.setTimeout(() => setToast(false), 6000);
  };

  const sound = (
    key: 'doneSound' | 'waitingSound',
    label: string,
    description: string,
    glyph: RowGlyph,
  ) => (
    <PropertyRow
      label={label}
      description={description}
      settingId={`notifications.${key}`}
      leading={rowIcon(glyph)}
    >
      <IconButton
        ariaLabel={`Play the sound for ${label}`}
        dataTooltip="Play"
        disabled={s[key] === 'none' || s.volume === 0}
        icon={<Volume2 class="stroke-icon w-4 h-4" aria-hidden="true" />}
        onClick={() => play(s[key], s.volume)}
      />
      <Select
        label={label}
        hideLabel
        value={s[key]}
        options={SOUND_OPTIONS}
        onChange={(next) => {
          set(key, next);
          play(next, s.volume);
        }}
      />
    </PropertyRow>
  );

  return (
    <div class="ura-set-appearance">
      <AnchorTabs ariaLabel="Notification sections" tabs={TABS} sectionId={sectionId} />
      <div class="ura-set-sections ura-set-sections-single">
        <section id={sectionId('show')} class="ura-set-section" aria-labelledby="ura-set-h-notify">
          <h3 id="ura-set-h-notify" class="ura-set-section-title">
            Notifications
          </h3>
          <PropertyGroup label="Notifications">
            <PropertyRow
              label="Show notifications"
              description={WHEN_COPY[s.when]}
              settingId="notifications.when"
              leading={rowIcon(Bell)}
            >
              <SegmentedControl
                ariaLabel="Show notifications"
                value={s.when}
                options={[
                  { value: 'always', label: 'Always' },
                  { value: 'away', label: 'When away' },
                  { value: 'never', label: 'Never' },
                ]}
                onChange={(next) => set('when', next)}
              />
            </PropertyRow>
            <PropertyRow
              label="Notification text"
              description={CONTENT_COPY[s.content]}
              settingId="notifications.content"
              leading={rowIcon(Eye)}
              disabled={off()}
            >
              <Select
                label="Notification text"
                hideLabel
                disabled={off()}
                value={s.content}
                options={[
                  { value: 'message', label: 'Chat and message' },
                  { value: 'chat', label: 'Chat name only' },
                  { value: 'project', label: 'Project only' },
                ]}
                onChange={(next) => set('content', next as NotificationState['content'])}
              />
            </PropertyRow>
            <PropertyRow
              label="Test notification"
              description="Do not disturb in Windows hides notifications too."
              settingId="notifications.test"
              leading={rowIcon(CircleCheck)}
              disabled={off()}
            >
              <Button variant="secondary" disabled={off()} onClick={test}>
                Send test
              </Button>
            </PropertyRow>
          </PropertyGroup>
          <PropertyGroup label="Taskbar">
            <PropertyRow
              label="Unread count"
              description="The number of chats with something new, on the taskbar icon."
              settingId="notifications.badge"
              leading={rowIcon(Monitor)}
            >
              <Switch
                ariaLabel="Unread count"
                checked={s.badge}
                onChange={(on) => set('badge', on)}
              />
            </PropertyRow>
            <PropertyRow
              label="Flash when needed"
              description="The taskbar icon flashes while an agent waits for you."
              settingId="notifications.flash"
              leading={rowIcon(Zap)}
            >
              <Switch
                ariaLabel="Flash when needed"
                checked={s.flash}
                onChange={(on) => set('flash', on)}
              />
            </PropertyRow>
          </PropertyGroup>
        </section>

        <section
          id={sectionId('events')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-events"
        >
          <h3 id="ura-set-h-events" class="ura-set-section-title">
            Notify me when
          </h3>
          <PropertyGroup label="Notify me when">
            <PropertyRow
              label="Agent is done"
              description="Skip quick replies, so only longer work gets your attention."
              settingId="notifications.done"
              leading={rowIcon(CircleCheck)}
              disabled={off()}
            >
              <Select
                label="Shortest reply to notify about"
                hideLabel
                disabled={off() || !s.events.done}
                value={s.minSeconds}
                options={[
                  { value: '0', label: 'Every reply' },
                  { value: '30', label: 'Over 30 seconds' },
                  { value: '60', label: 'Over 1 minute' },
                  { value: '300', label: 'Over 5 minutes' },
                ]}
                onChange={(next) => set('minSeconds', next)}
              />
              <Switch
                ariaLabel="Agent is done"
                checked={s.events.done}
                disabled={off()}
                onChange={(on) => props.api.setEvent('done', on)}
              />
            </PropertyRow>
            <For each={EVENTS}>
              {([id, label, description, glyph]) => (
                <PropertyRow
                  label={label}
                  description={description}
                  settingId={`notifications.${id}`}
                  leading={rowIcon(glyph)}
                  disabled={off()}
                >
                  <Show when={id === 'limits'}>
                    <Select
                      label="Notify when this much is left"
                      hideLabel
                      disabled={off() || !s.events.limits}
                      value={s.lowAt}
                      options={[
                        { value: '25', label: '25% left' },
                        { value: '10', label: '10% left' },
                        { value: '5', label: '5% left' },
                      ]}
                      onChange={(next) => set('lowAt', next)}
                    />
                  </Show>
                  <Switch
                    ariaLabel={label}
                    checked={s.events[id]}
                    disabled={off()}
                    onChange={(on) => props.api.setEvent(id, on)}
                  />
                </PropertyRow>
              )}
            </For>
          </PropertyGroup>
        </section>

        <section
          id={sectionId('sounds')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-sounds"
        >
          <h3 id="ura-set-h-sounds" class="ura-set-section-title">
            Sounds
          </h3>
          <PropertyGroup label="Sounds">
            {sound(
              'doneSound',
              'When an agent is done',
              'Skips the same quick replies as above.',
              CircleCheck,
            )}
            {sound(
              'waitingSound',
              'When an agent needs you',
              'For permissions, questions and problems.',
              Hand,
            )}
            <PropertyRow
              label="Volume"
              description="On top of your computer's own volume."
              settingId="notifications.volume"
              leading={rowIcon(Volume2)}
            >
              <span class="ura-set-volume">
                <RangeSlider
                  ariaLabel="Volume"
                  value={s.volume}
                  step={5}
                  valueText={`${s.volume}%`}
                  onChange={(next) => set('volume', next)}
                />
              </span>
            </PropertyRow>
          </PropertyGroup>
        </section>
      </div>
      <Show when={toast()}>
        <div class="ura-set-toast" role="status">
          <span class="ura-set-row-icon">
            <CircleCheck class="stroke-icon w-4 h-4" aria-hidden="true" />
          </span>
          <div class="ura-set-toast-copy">
            <strong>{TOAST[s.content][0]}</strong>
            <span>{TOAST[s.content][1]}</span>
            <small>Usagii</small>
          </div>
          <IconButton
            ariaLabel="Close notification"
            icon={<X class="stroke-icon w-4 h-4" aria-hidden="true" />}
            onClick={() => setToast(false)}
          />
        </div>
      </Show>
    </div>
  );
}
