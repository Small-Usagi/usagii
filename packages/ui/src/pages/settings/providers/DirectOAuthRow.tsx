/**
 * Direct vendor-approved OAuth connection row inside a provider's detail page (e.g. OpenAI SIWC).
 * Renders safe metadata only; never handles tokens or raw authorization URLs in component state.
 */
import type { JSX } from '@solidjs/web';
import type { OAuthAccountStatus } from '@usagii/shared';
import { createSignal, Show } from 'solid-js';
import type { ProviderOAuthClient } from '../../../lib/provider-oauth';
import { Button, usePrimitiveTranslate } from '../../../primitives';
import { PropertyRow } from '../../../primitives/form';
import { Lock } from '../../../primitives/icon';
import { rowIcon, SignedIn } from '../shared/SettingsRows';

export function DirectOAuthRow(props: {
  readonly providerId: string;
  readonly oauth: ProviderOAuthClient;
  readonly onSignedIn?: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [busy, setBusy] = createSignal(false);
  const account = (): OAuthAccountStatus | undefined => props.oauth.of(props.providerId);
  const status = () => account()?.status ?? 'signed_out';

  const start = async (mode: 'new' | 'reauth'): Promise<void> => {
    if (busy()) return;
    setBusy(true);
    try {
      await props.oauth.start(props.providerId, mode);
    } finally {
      setBusy(false);
    }
  };

  const signOut = async (): Promise<void> => {
    if (busy()) return;
    setBusy(true);
    try {
      await props.oauth.signOut(props.providerId);
    } finally {
      setBusy(false);
    }
  };

  const description = (): JSX.Element => {
    const current = account();
    if (status() === 'signing_in') {
      return t('providersPage.oauth.signingIn');
    }
    if (status() === 'signed_in') {
      const label = current?.email ?? current?.accountLabel;
      return (
        <span class="ura-set-status-line">
          <SignedIn />
          {label
            ? t('providersPage.oauth.signedInAs', { account: label })
            : t('providersPage.oauth.signedIn')}
        </span>
      );
    }
    if (status() === 'error') {
      return (
        <span class="ura-set-error-text">
          {t('providersPage.oauth.error', { code: current?.errorCode ?? 'oauth_failed' })}
        </span>
      );
    }
    if (current?.remoteRevocationConfirmed === false) {
      return t('providersPage.oauth.revokeUnconfirmed');
    }
    return t('providersPage.oauth.description');
  };

  return (
    <PropertyRow
      label={t('providersPage.oauth.label')}
      description={<span role="status">{description()}</span>}
      settingId="providers.directOAuth"
      leading={rowIcon(Lock)}
    >
      <Show when={status() === 'signing_in'}>
        <Button variant="ghost" onClick={() => void props.oauth.cancel(props.providerId)}>
          {t('providersPage.cancel')}
        </Button>
      </Show>
      <Show
        when={status() === 'signed_in'}
        fallback={
          <Button
            variant="secondary"
            loading={busy() || status() === 'signing_in'}
            loadingLabel={t('providersPage.oauth.signingInLabel')}
            onClick={() => void start(account()?.email ? 'reauth' : 'new')}
          >
            {t('providersPage.oauth.signIn')}
          </Button>
        }
      >
        <Button variant="secondary" loading={busy()} onClick={() => void signOut()}>
          {t('providersPage.plan.signOut')}
        </Button>
      </Show>
    </PropertyRow>
  );
}
