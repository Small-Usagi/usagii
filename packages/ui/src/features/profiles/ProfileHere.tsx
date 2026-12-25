import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives';
import { useProfiles } from '../../lib/profile-session';
import { ProfileTile } from './ProfileTile';

/** Names the open profile above everything that signs in. Shown only when there is more than one. */
export function ProfileHere(): JSX.Element {
  const t = usePrimitiveTranslate();
  const profiles = useProfiles();
  return (
    <Show when={profiles?.several() ? profiles.open() : undefined}>
      {(profile) => (
        <p class="ura-profile-here">
          <ProfileTile icon={profile().icon} color={profile().color} />
          <span>{t('profiles.here', { name: profile().name })}</span>
        </p>
      )}
    </Show>
  );
}

/** Next to a sign-in that may replace the one of another profile. */
export function SignInNote(props: { readonly harnessId: string }): JSX.Element {
  const t = usePrimitiveTranslate();
  const profiles = useProfiles();
  return (
    <Show when={profiles?.mayShareSignIn(props.harnessId)}>
      <span class="ura-profile-sign-in-note">{t('profiles.signInNote')}</span>
    </Show>
  );
}
