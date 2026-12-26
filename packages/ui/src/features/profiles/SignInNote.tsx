import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { useProfiles } from '../../lib/profile-session';
import { usePrimitiveTranslate } from '../../primitives/shared';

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
