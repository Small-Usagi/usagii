/**
 * Settings → Notifications: when to notify, about what, taskbar alerts, and the sounds that play. Every choice is
 * saved in the `notifications` app setting; "Send test" sends a real
 * notification with sample text and plays its sound.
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
import { For, Show, useContext } from 'solid-js';
import type { CatalogKey } from '../../i18n/types';
import { AppRpcContext } from '../../lib/app-rpc';
import { useAppSetting } from '../../lib/app-settings';
import { playSound } from '../../lib/notification-sounds';
import { Button, SegmentedControl, Select, Switch, usePrimitiveTranslate } from '../../primitives';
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
  Laptop,
  ListChecks,
  Monitor,
  ShieldAlert,
  Volume2,
  Zap,
} from '../../primitives/icon';
import { Collapse } from '../../primitives/motion';
import { spawnToast } from '../../primitives/shared';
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
  const rpc = useContext(AppRpcContext);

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
    const title = t(`notifications.test.sample.${s().content}Title` as CatalogKey);
    const body = t(`notifications.test.sample.${s().content}Body` as CatalogKey);
    playSound(s().doneSound, s().volume);
    rpc?.call('notifications.test', { title, body }).catch(() => {
      spawnToast('error', t('notifications.test.failed'));
    });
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
              label={t('notifications.system.label')}
              description={t(
                s().system ? 'notifications.system.info' : 'notifications.system.off.info',
              )}
              settingId="notifications.system"
              leading={rowIcon(Laptop)}
              disabled={off()}
            >
              <Switch
                ariaLabel={t('notifications.system.label')}
                checked={s().system}
                disabled={!setting.ready() || off()}
                onChange={(on) => set('system', on)}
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
              <Switch
                ariaLabel={t('notifications.done.label')}
                checked={s().events.done}
                disabled={!setting.ready() || off()}
                onChange={(on) => setEvent('done', on)}
              />
            </PropertyRow>
            <Collapse open={s().events.done} fade class="ura-prop-nested">
              <PropertyRow label={t('notifications.minSeconds.short')} disabled={off()}>
                <Select
                  label={t('notifications.minSeconds.label')}
                  hideLabel
                  disabled={!setting.ready() || off()}
                  value={s().minSeconds}
                  options={(['0', '30', '60', '300'] as const).map((value) => ({
                    value,
                    label: t(`notifications.minSeconds.${value}` as CatalogKey),
                  }))}
                  onChange={(next) => set('minSeconds', next as NotificationSettings['minSeconds'])}
                />
              </PropertyRow>
            </Collapse>
            <For each={EVENT_ROWS}>
              {(row) => (
                <>
                  <PropertyRow
                    label={t(`notifications.events.${row.id}.label` as CatalogKey)}
                    description={t(`notifications.events.${row.id}.info` as CatalogKey)}
                    settingId={`notifications.${row.id}`}
                    leading={rowIcon(row.glyph)}
                    disabled={off()}
                  >
                    <Switch
                      ariaLabel={t(`notifications.events.${row.id}.label` as CatalogKey)}
                      checked={s().events[row.id]}
                      disabled={!setting.ready() || off()}
                      onChange={(on) => setEvent(row.id, on)}
                    />
                  </PropertyRow>
                  <Show when={row.id === 'limits'}>
                    <Collapse open={s().events.limits} fade class="ura-prop-nested">
                      <PropertyRow label={t('notifications.lowAt.short')} disabled={off()}>
                        <Select
                          label={t('notifications.lowAt.label')}
                          hideLabel
                          disabled={!setting.ready() || off()}
                          value={s().lowAt}
                          options={(['25', '10', '5'] as const).map((value) => ({
                            value,
                            label: t(`notifications.lowAt.${value}` as CatalogKey),
                          }))}
                          onChange={(next) => set('lowAt', next as NotificationSettings['lowAt'])}
                        />
                      </PropertyRow>
                    </Collapse>
                  </Show>
                </>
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
