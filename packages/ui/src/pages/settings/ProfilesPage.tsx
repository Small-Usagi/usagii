/** Settings > Profiles: the profiles, a page to edit one, and a page to add one. */
import type { JSX } from '@solidjs/web';
import { PROFILE_COLORS, PROFILE_ICONS, type Profile } from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show, untrack } from 'solid-js';
import { switchErrorKey } from '../../features/profiles/ProfileSwitcher';
import { PROFILE_GLYPHS, ProfileMark, ProfileTile } from '../../features/profiles/ProfileTile';
import type { CatalogKey } from '../../i18n/types';
import { AppCallError } from '../../lib/app-rpc';
import type { ProfileLook, ProfileLookChange, ProfileSession } from '../../lib/profile-session';
import { SQUARE_IMAGE_TYPES, squareImage } from '../../lib/square-image';
import { DashedAddButton, FilePickButton } from '../../primitives/controls';
import { Button } from '../../primitives/controls/Button';
import { Badge } from '../../primitives/display/Badge';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import { Image, ImageAdd, Pencil } from '../../primitives/icon';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { ListHead, useSubpage } from './shared/ItemList';
import { LookPickerRow } from './shared/LookPickerRow';
import { FieldRow, ResetSection, rowIcon } from './shared/SettingsRows';

const isProfileName = (name: string): boolean => name !== '' && name.length <= 40;

const ERRORS: Readonly<Record<string, CatalogKey>> = {
  name_taken: 'profiles.error.name_taken',
  too_many_profiles: 'profiles.error.too_many_profiles',
  profile_open: 'profiles.error.profile_open',
  profile_in_use: 'profiles.error.profile_in_use',
  host_profile_in_use: 'profiles.error.profile_in_use',
};
const errorKey = (error: unknown): CatalogKey =>
  (error instanceof AppCallError ? ERRORS[error.code] : undefined) ?? 'profiles.error.failed';

type View = 'list' | 'new' | { readonly edit: string };

export interface ProfilesPageProps {
  readonly session: ProfileSession;
  /** Opens on the page for a new profile, e.g. from the rail. */
  readonly startNew?: boolean;
  readonly onConsumedStartNew?: () => void;
}

/** Settings > Profiles. */
export function ProfilesPage(props: ProfilesPageProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const session = props.session;
  const [view, setView] = createSignal<View>('list');
  const [error, setError] = createSignal<CatalogKey>();
  const [draft, setDraft] = createSignal<ProfileLook>(untrack(newLook));
  /** The name field saves when it is left; what is in it now decides whether a profile can be made. */
  const [typedName, setTypedName] = createSignal<string>();
  const [creating, setCreating] = createSignal(false);

  function newLook(): ProfileLook {
    const taken = new Set(session.list().map((profile) => profile.name.toLowerCase()));
    const first = t('profiles.new.name');
    let name = first;
    for (let n = 2; taken.has(name.toLowerCase()); n += 1) name = `${first} ${n}`;
    return {
      name,
      icon: 'briefcase',
      color:
        PROFILE_COLORS.find((color) => !session.list().some((other) => other.color === color)) ??
        'sky',
    };
  }
  const show = (next: View): void => {
    setError(undefined);
    setTypedName(undefined);
    if (next === 'new') setDraft(untrack(newLook));
    setView(next);
  };
  createEffect(
    () => props.startNew === true,
    (start) => {
      if (!start) return;
      show('new');
      props.onConsumedStartNew?.();
    },
  );

  const edited = createMemo(() => {
    const current = view();
    return typeof current === 'object'
      ? session.list().find((profile) => profile.id === current.edit)
      : undefined;
  });
  useSubpage(
    () => {
      if (view() === 'new') {
        return { title: t('profiles.new'), description: t('profiles.new.info') };
      }
      const profile = edited();
      return profile
        ? {
            title: profile.name,
            description: t('profiles.edit.info'),
          }
        : null;
    },
    () => show('list'),
  );

  const attempt = async (act: () => Promise<void>): Promise<void> => {
    setError(undefined);
    try {
      await act();
    } catch (failure) {
      setError(errorKey(failure));
    }
  };
  const create = async (open: boolean): Promise<void> => {
    if (creating()) return;
    const name = typedName() ?? draft().name;
    if (!isProfileName(name)) return;
    setCreating(true);
    await attempt(async () => {
      const profile = await session.create({ ...draft(), name });
      setView('list');
      if (open) await session.switchTo(profile.id, 'ask', true);
    });
    setCreating(false);
  };

  const Failure = (): JSX.Element => {
    const message = (): string | undefined => {
      const own = error();
      if (own) return t(own);
      const code = session.switchError();
      return code && t(switchErrorKey(code));
    };
    return (
      <Show when={message()}>
        {(text) => (
          <p class="ura-set-error-text" role="alert">
            {text()}
          </p>
        )}
      </Show>
    );
  };

  return (
    <Show
      when={view() === 'new'}
      fallback={
        <Show
          when={edited()}
          fallback={
            <div class="ura-set-sections ura-set-sections-single">
              <section class="ura-set-section" aria-labelledby="ura-set-h-profiles">
                <ListHead id="ura-set-h-profiles" title={t('profiles.list.title')} />
                <Failure />
                <PropertyGroup label={t('profiles.list.title')}>
                  <For each={session.list()} keyed={(profile) => profile.id}>
                    {(profile) => (
                      <ProfileRow
                        session={session}
                        profile={profile()}
                        onEdit={() => show({ edit: profile().id })}
                      />
                    )}
                  </For>
                </PropertyGroup>
                <DashedAddButton bare label={t('profiles.new')} onClick={() => show('new')} />
              </section>
            </div>
          }
        >
          {(profile) => (
            <div class="ura-set-sections ura-set-sections-single ura-set-form">
              <LookRows
                look={profile()}
                onChange={(change) => void attempt(() => session.update(profile().id, change))}
              />
              <Failure />
              <Show when={!profile().isDefault}>
                <Show
                  when={profile().id !== session.open()?.id}
                  fallback={<p class="ura-set-section-note">{t('profiles.delete.openFirst')}</p>}
                >
                  <ResetSection
                    id="profile"
                    action="delete"
                    label={t('profiles.delete.label', { name: profile().name })}
                    description={t('profiles.delete.info')}
                    ariaLabel={t('profiles.delete.label', { name: profile().name })}
                    onConfirm={() =>
                      void attempt(async () => {
                        await session.remove(profile().id);
                        setView('list');
                      })
                    }
                  />
                </Show>
              </Show>
            </div>
          )}
        </Show>
      }
    >
      <div class="ura-set-sections ura-set-sections-single ura-set-form">
        <LookRows
          look={draft()}
          onChange={({ image = draft().image, ...change }) =>
            setDraft({ ...draft(), ...change, image: image ?? undefined })
          }
          onNameDraft={setTypedName}
        />
        <Failure />
        <div class="ura-profile-actions">
          <Button variant="primary" loading={creating()} onClick={() => void create(true)}>
            {t('profiles.new.createAndSwitch')}
          </Button>
          <Button variant="ghost" disabled={creating()} onClick={() => void create(false)}>
            {t('profiles.new.createOnly')}
          </Button>
        </div>
      </div>
    </Show>
  );
}

function ProfileRow(props: {
  readonly session: ProfileSession;
  readonly profile: Profile;
  readonly onEdit: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const isOpen = (): boolean => props.session.open()?.id === props.profile.id;
  const isWaiting = (): boolean => props.session.waitingFor()?.id === props.profile.id;
  return (
    <PropertyRow
      label={props.profile.name}
      description={isWaiting() ? t('profiles.waiting') : undefined}
      settingId={`profiles.${props.profile.id}`}
      leading={<ProfileTile {...props.profile} />}
    >
      <Show when={!isOpen()} fallback={<Badge tone="success">{t('profiles.active')}</Badge>}>
        <Show
          when={!isWaiting()}
          fallback={
            <Button variant="secondary" onClick={() => props.session.cancelWaiting()}>
              {t('profiles.cancel')}
            </Button>
          }
        >
          <Button
            variant="secondary"
            ariaLabel={t('profiles.switchTo', { name: props.profile.name })}
            onClick={() => void props.session.switchTo(props.profile.id)}
          >
            {t('profiles.switch')}
          </Button>
        </Show>
      </Show>
      <Button
        variant="ghost"
        ariaLabel={t('profiles.editName', { name: props.profile.name })}
        onClick={() => props.onEdit()}
      >
        {t('profiles.edit')}
      </Button>
    </PropertyRow>
  );
}

/** Name, image, icon and color. */
function LookRows(props: {
  readonly look: Pick<Profile, 'name' | 'icon' | 'color' | 'image'>;
  readonly onChange: (change: ProfileLookChange) => void;
  /** Every keystroke in the name field. */
  readonly onNameDraft?: (name: string) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [reading, setReading] = createSignal(false);
  const [unreadable, setUnreadable] = createSignal(false);
  const useImage = async (file: File): Promise<void> => {
    if (reading()) return;
    setReading(true);
    setUnreadable(false);
    try {
      props.onChange({ image: await squareImage(file) });
    } catch {
      setUnreadable(true);
    }
    setReading(false);
  };
  return (
    <PropertyGroup label={t('profiles.look')}>
      <FieldRow
        label={t('profiles.name')}
        description={t('profiles.name.info')}
        settingId="profiles.name"
        glyph={Pencil}
        value={props.look.name}
        validate={(value) => (isProfileName(value) ? undefined : t('profiles.name.error'))}
        onDraft={(name) => props.onNameDraft?.(name)}
        onSave={(name) => props.onChange({ name })}
      />
      <LookPickerRow
        settingId="profiles.looks"
        icons={PROFILE_ICONS}
        colors={PROFILE_COLORS}
        glyphs={PROFILE_GLYPHS}
        icon={props.look.icon}
        color={props.look.color}
        preview={<ProfileMark profiles={[{ icon: props.look.icon, color: props.look.color }]} />}
        colorLabel={(color) => t(`profiles.color.${color}`)}
        iconLabel={(icon) => t(`profiles.icon.${icon}`)}
        round
        disabled={props.look.image !== undefined}
        onChange={(change) => props.onChange(change)}
      />
      <PropertyRow
        label={t('profiles.image')}
        description={
          <Show when={unreadable()} fallback={t('profiles.image.info')}>
            <span class="ura-set-error-text" role="alert">
              {t('profiles.image.error')}
            </span>
          </Show>
        }
        settingId="profiles.image"
        leading={
          <Show when={props.look.image} fallback={rowIcon(Image)}>
            <ProfileTile {...props.look} />
          </Show>
        }
      >
        <Show when={props.look.image}>
          <Button variant="ghost" onClick={() => props.onChange({ image: null })}>
            {t('profiles.image.remove')}
          </Button>
        </Show>
        <FilePickButton
          label={t(props.look.image ? 'profiles.image.change' : 'profiles.image.upload')}
          icon={<ImageAdd class="stroke-icon w-4 h-4" aria-hidden="true" />}
          accept={SQUARE_IMAGE_TYPES}
          loading={reading()}
          onPick={(file) => void useImage(file)}
        />
      </PropertyRow>
    </PropertyGroup>
  );
}
