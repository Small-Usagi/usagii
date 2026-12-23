/**
 * Settings → Notifications: when to notify, about what, taskbar alerts, and the sounds that play. Every choice is
 * saved in the `notifications` app setting; "Send test" shows a sample notification and plays its sound.
 */
import type { JSX } from '@solidjs/web';
import {
  NOTIFICATION_CONTENT,
  NOTIFICATION_SOUNDS,
  NOTIFICATION_WHEN,
  type NotificationContent,
  type NotificationEventId,
  type NotificationSettings,
  type NotificationSound,
  type NotificationWhen,
} from '@usagii/shared';
import { createSignal, For, onCleanup, Show } from 'solid-js';
import {
  Button,
  SegmentedControl,
  Select,
  Switch,
  usePrimitiveTranslate,
} from '../../components/primitives';
import type { CatalogKey } from '../../i18n/types';
import { useAppSetting } from '../../lib/app-settings';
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
import { SectionTabs } from '../../primitives/tabs';
import { ResetSection, type RowGlyph, rowIcon } from './shared/SettingsRows';

type Translate = ReturnType<typeof usePrimitiveTranslate>;

const TABS = [
  { id: 'show', label: 'notifications.tabs.show' },
  { id: 'events', label: 'notifications.tabs.events' },
  { id: 'sounds', label: 'notifications.tabs.sounds' },
] as const;

const sectionId = (id: string): string => `ura-set-notifications-${id}`;

const EVENT_ROWS: ReadonlyArray<{
  readonly id: Exclude<NotificationEventId, 'done'>;
  readonly glyph: RowGlyph;
}> = [
  { id: 'permission', glyph: Hand },
  { id: 'question', glyph: ChatQuestion },
  { id: 'problem', glyph: ShieldAlert },
  { id: 'checks', glyph: ListChecks },
  { id: 'limits', glyph: Gauge },
  { id: 'update', glyph: Download },
];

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

function playSound(sound: string, volume: number): void {
  const notes = SOUNDS[sound];
  if (!notes || volume === 0) return;
  const Ctor = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
  if (!Ctor) return;
  audio ??= new Ctor();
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

function soundOptions(t: Translate): { value: NotificationSound; label: string }[] {
  return NOTIFICATION_SOUNDS.map((sound) => ({
    value: sound,
    label: t(`notifications.sound.${sound}` as CatalogKey),
  }));
}

/** Settings → Notifications. */
export function NotificationsPage(): JSX.Element {
  const t = usePrimitiveTranslate();
  const setting = useAppSetting('notifications');
  const s = (): NotificationSettings => setting.value();
  const [toast, setToast] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));

  const set = <K extends keyof NotificationSettings>(
    key: K,
    value: NotificationSettings[K],
  ): void => {
    if (!setting.ready()) return;
    void setting.save({ [key]: value } as Partial<NotificationSettings>);
  };
  const setEvent = (id: NotificationEventId, on: boolean): void => {
    set('events', { ...s().events, [id]: on });
  };
  const off = (): boolean => s().when === 'never';

  const test = (): void => {
    clearTimeout(timer);
    setToast(true);
    playSound(s().doneSound, s().volume);
    timer = setTimeout(() => setToast(false), 6000);
  };

  return (
    <div class="ura-set-appearance">
      <SectionTabs
        ariaLabel={t('notifications.tabs.label')}
        tabs={TABS.map((tab) => ({ id: tab.id, label: t(tab.label) }))}
        sectionId={sectionId}
      />
      <div class="ura-set-sections ura-set-sections-single">
        <section id={sectionId('show')} class="ura-set-section" aria-labelledby="ura-set-h-notify">
          <h3 id="ura-set-h-notify" class="ura-set-section-title">
            {t('notifications.show.title')}
          </h3>
          <PropertyGroup label={t('notifications.show.title')}>
            <PropertyRow
              label={t('notifications.when.label')}
              description={t(`notifications.when.${s().when}.info` as CatalogKey)}
              settingId="notifications.when"
              leading={rowIcon(Bell)}
            >
              <SegmentedControl<NotificationWhen>
                ariaLabel={t('notifications.when.label')}
                value={s().when}
                disabled={!setting.ready()}
                options={NOTIFICATION_WHEN.map((value) => ({
                  value,
                  label: t(`notifications.when.${value}` as CatalogKey),
                }))}
                onChange={(next) => set('when', next)}
              />
            </PropertyRow>
            <PropertyRow
              label={t('notifications.content.label')}
              description={t(`notifications.content.${s().content}.info` as CatalogKey)}
              settingId="notifications.content"
              leading={rowIcon(Eye)}
              disabled={off()}
            >
              <Select<NotificationContent>
                label={t('notifications.content.label')}
                hideLabel
                disabled={!setting.ready() || off()}
                value={s().content}
                options={NOTIFICATION_CONTENT.map((value) => ({
                  value,
                  label: t(`notifications.content.${value}` as CatalogKey),
                }))}
                onChange={(next) => set('content', next)}
              />
            </PropertyRow>
            <PropertyRow
              label={t('notifications.test.label')}
              description={t('notifications.test.info')}
              settingId="notifications.test"
              leading={rowIcon(CircleCheck)}
              disabled={off()}
            >
              <Button
                variant="secondary"
                disabled={!setting.ready() || off()}
                onClick={() => test()}
              >
                {t('notifications.test.button')}
              </Button>
            </PropertyRow>
          </PropertyGroup>
          <PropertyGroup label={t('notifications.taskbar.title')}>
            <PropertyRow
              label={t('notifications.badge.label')}
              description={t('notifications.badge.info')}
              settingId="notifications.badge"
              leading={rowIcon(Monitor)}
            >
              <Switch
                ariaLabel={t('notifications.badge.label')}
                checked={s().badge}
                disabled={!setting.ready()}
                onChange={(on) => set('badge', on)}
              />
            </PropertyRow>
            <PropertyRow
              label={t('notifications.flash.label')}
              description={t('notifications.flash.info')}
              settingId="notifications.flash"
              leading={rowIcon(Zap)}
            >
              <Switch
                ariaLabel={t('notifications.flash.label')}
                checked={s().flash}
                disabled={!setting.ready()}
                onChange={(on) => set('flash', on)}
              />
            </PropertyRow>
          </PropertyGroup>
        </section>

        <section
          id={sectionId('events')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-notify-events"
        >
          <h3 id="ura-set-h-notify-events" class="ura-set-section-title">
            {t('notifications.events.title')}
          </h3>
          <PropertyGroup label={t('notifications.events.title')}>
            <PropertyRow
              label={t('notifications.done.label')}
              description={t('notifications.done.info')}
              settingId="notifications.done"
              leading={rowIcon(CircleCheck)}
              disabled={off()}
            >
              <Select
                label={t('notifications.minSeconds.label')}
                hideLabel
                disabled={!setting.ready() || off() || !s().events.done}
                value={s().minSeconds}
                options={(['0', '30', '60', '300'] as const).map((value) => ({
                  value,
                  label: t(`notifications.minSeconds.${value}` as CatalogKey),
                }))}
                onChange={(next) => set('minSeconds', next as NotificationSettings['minSeconds'])}
              />
              <Switch
                ariaLabel={t('notifications.done.label')}
                checked={s().events.done}
                disabled={!setting.ready() || off()}
                onChange={(on) => setEvent('done', on)}
              />
            </PropertyRow>
            <For each={EVENT_ROWS}>
              {(row) => (
                <PropertyRow
                  label={t(`notifications.events.${row.id}.label` as CatalogKey)}
                  description={t(`notifications.events.${row.id}.info` as CatalogKey)}
                  settingId={`notifications.${row.id}`}
                  leading={rowIcon(row.glyph)}
                  disabled={off()}
                >
                  <Show when={row.id === 'limits'}>
                    <Select
                      label={t('notifications.lowAt.label')}
                      hideLabel
                      disabled={!setting.ready() || off() || !s().events.limits}
                      value={s().lowAt}
                      options={(['25', '10', '5'] as const).map((value) => ({
                        value,
                        label: t(`notifications.lowAt.${value}` as CatalogKey),
                      }))}
                      onChange={(next) => set('lowAt', next as NotificationSettings['lowAt'])}
                    />
                  </Show>
                  <Switch
                    ariaLabel={t(`notifications.events.${row.id}.label` as CatalogKey)}
                    checked={s().events[row.id]}
                    disabled={!setting.ready() || off()}
                    onChange={(on) => setEvent(row.id, on)}
                  />
                </PropertyRow>
              )}
            </For>
          </PropertyGroup>
        </section>

        <section
          id={sectionId('sounds')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-notify-sounds"
        >
          <h3 id="ura-set-h-notify-sounds" class="ura-set-section-title">
            {t('notifications.sounds.title')}
          </h3>
          <PropertyGroup label={t('notifications.sounds.title')}>
            <SoundRow
              settingKey="doneSound"
              label={t('notifications.doneSound.label')}
              description={t('notifications.doneSound.info')}
              glyph={CircleCheck}
              value={s().doneSound}
              volume={s().volume}
              disabled={!setting.ready()}
              onChange={(next) => set('doneSound', next)}
            />
            <SoundRow
              settingKey="waitingSound"
              label={t('notifications.waitingSound.label')}
              description={t('notifications.waitingSound.info')}
              glyph={Hand}
              value={s().waitingSound}
              volume={s().volume}
              disabled={!setting.ready()}
              onChange={(next) => set('waitingSound', next)}
            />
            <PropertyRow
              label={t('notifications.volume.label')}
              description={t('notifications.volume.info')}
              settingId="notifications.volume"
              leading={rowIcon(Volume2)}
            >
              <span class="ura-set-volume">
                <RangeSlider
                  ariaLabel={t('notifications.volume.label')}
                  value={s().volume}
                  step={5}
                  valueText={`${s().volume}%`}
                  disabled={!setting.ready()}
                  onChange={(next) => set('volume', next)}
                />
              </span>
            </PropertyRow>
          </PropertyGroup>
        </section>

        <ResetSection
          id="notifications"
          action="reset"
          label={t('notifications.reset.label')}
          description={t('notifications.reset.description')}
          ariaLabel={t('notifications.reset.aria')}
          disabled={!setting.ready()}
          onConfirm={() => void setting.reset()}
        />
      </div>
      <Show when={toast()}>
        <div class="ura-set-toast" role="status">
          <span class="ura-set-row-icon">
            <CircleCheck class="stroke-icon w-4 h-4" aria-hidden="true" />
          </span>
          <div class="ura-set-toast-copy">
            <strong>{t(`notifications.test.sample.${s().content}Title` as CatalogKey)}</strong>
            <span>{t(`notifications.test.sample.${s().content}Body` as CatalogKey)}</span>
            <small>Usagii</small>
          </div>
          <IconButton
            ariaLabel={t('notifications.test.close')}
            icon={<X class="stroke-icon w-4 h-4" aria-hidden="true" />}
            onClick={() => setToast(false)}
          />
        </div>
      </Show>
    </div>
  );
}

function SoundRow(props: {
  readonly settingKey: 'doneSound' | 'waitingSound';
  readonly label: string;
  readonly description: string;
  readonly glyph: RowGlyph;
  readonly value: NotificationSound;
  readonly volume: number;
  readonly disabled: boolean;
  readonly onChange: (value: NotificationSound) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <PropertyRow
      label={props.label}
      description={props.description}
      settingId={`notifications.${props.settingKey}`}
      leading={rowIcon(props.glyph)}
    >
      <IconButton
        ariaLabel={t('notifications.play', { name: props.label })}
        dataTooltip={t('notifications.playTip')}
        disabled={props.value === 'none' || props.volume === 0}
        icon={<Volume2 class="stroke-icon w-4 h-4" aria-hidden="true" />}
        onClick={() => playSound(props.value, props.volume)}
      />
      <Select
        label={props.label}
        hideLabel
        value={props.value}
        options={soundOptions(t)}
        disabled={props.disabled}
        onChange={(next) => {
          const sound = next as NotificationSound;
          props.onChange(sound);
          playSound(sound, props.volume);
        }}
      />
    </PropertyRow>
  );
}
