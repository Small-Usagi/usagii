import type { JSX } from '@solidjs/web';
import { createSignal, Show } from 'solid-js';
import { Button, Input, usePrimitiveTranslate } from '../../../primitives';
import { PropertyRow } from '../../../primitives/form';
import { Globe } from '../../../primitives/icon';
import { rowIcon } from '../shared/SettingsRows';

/** `gitlab.example.com` from whatever was typed, or `null`. */
function hostIn(typed: string): string | null {
  const address = /^https?:\/\//i.test(typed) ? typed : `https://${typed}`;
  try {
    const { host } = new URL(address);
    return /^[a-z0-9.-]+\.[a-z0-9.-]+(:\d+)?$/i.test(host) ? host : null;
  } catch {
    return null;
  }
}

/** Needs a button: leaving the field must not open a browser window. */
export function OwnServerRow(props: { readonly onConnect: (host: string) => void }): JSX.Element {
  const t = usePrimitiveTranslate();
  const [address, setAddress] = createSignal('');
  const [bad, setBad] = createSignal(false);
  const submit = () => {
    const host = hostIn(address().trim());
    setBad(host === null);
    if (host === null) return;
    props.onConnect(host);
    setAddress('');
  };
  return (
    <PropertyRow
      label={t('integrations.own.label')}
      description={
        <Show when={bad()} fallback={t('integrations.own.info')}>
          <span class="ura-set-error-text">{t('mcp.error.invalid_address')}</span>
        </Show>
      }
      settingId="integrations.server"
      leading={rowIcon(Globe)}
    >
      <span class="ura-set-own-server">
        <Input
          label={t('integrations.own.address')}
          hideLabel
          value={address()}
          placeholder="gitlab.example.com"
          spellcheck={false}
          onInput={(value) => {
            setAddress(value);
            setBad(false);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') submit();
          }}
        />
      </span>
      <Button variant="ghost" disabled={address().trim() === ''} onClick={submit}>
        {t('mcp.signIn.label')}
      </Button>
    </PropertyRow>
  );
}
