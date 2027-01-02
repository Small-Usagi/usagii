/**
 * Direct vendor-approved OAuth account row for provider settings.
 * @invariants
 * - Renders safe metadata only for vendor-approved direct OAuth accounts (never tokens or raw authorization URLs).
 * - Catches and displays start/open-browser failures inline and fires `onSignedIn` once per transition to `'signed_in'`.
 * @consumers `ProviderDetail`, `provider-oauth-ui.test.tsx`
 */
import type { JSX } from '@solidjs/web';
import { type OAuthAccountStatus, supportsDirectOAuth } from '@usagii/shared';
import { createEffect, createSignal, Show } from 'solid-js';
import type { ProviderOAuthClient } from '../../../lib/provider-oauth';
import { Button, usePrimitiveTranslate } from '../../../primitives';
import { PropertyRow } from '../../../primitives/form';
import { Lock } from '../../../primitives/icon';
import { rowIcon, SignedIn } from '../shared/SettingsRows';

export function DirectOAuthRow(props: {
  readonly providerId: string;
  readonly oauth?: ProviderOAuthClient;
  readonly onSignedIn?: () => void;
}): JSX.Element {
  return (
    <Show when={supportsDirectOAuth(props.providerId) ? props.oauth : undefined}>
      {(oauth) => (
        <DirectOAuthRowBody
          providerId={props.providerId}
          oauth={oauth()}
          onSignedIn={props.onSignedIn}
        />
      )}
    </Show>
  );
}

function DirectOAuthRowBody(props: {
  readonly providerId: string;
  readonly oauth: ProviderOAuthClient;
  readonly onSignedIn?: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [busy, setBusy] = createSignal(false);
  const [startError, setStartError] = createSignal<string>();
  const account = (): OAuthAccountStatus | undefined => props.oauth.of(props.providerId);
  const status = () => account()?.status ?? 'signed_out';
  let lastStatus = status();

  createEffect(status, (next) => {
    if (lastStatus !== 'signed_in' && next === 'signed_in') {
      props.onSignedIn?.();
    }
    lastStatus = next;
  });

  const start = async (mode: 'new' | 'reauth'): Promise<void> => {
    if (busy()) return;
    setBusy(true);
    setStartError(undefined);
    try {
      await props.oauth.start(props.providerId, mode);
    } catch (error) {
      const code =
        error instanceof Error && /^[a-z0-9_:-]+$/i.test(error.message)
          ? error.message
          : 'oauth_failed';
      setStartError(code);
    } finally {
      setBusy(false);
    }
  };

  const signOut = async (): Promise<void> => {
    if (busy()) return;
    setBusy(true);
    setStartError(undefined);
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
    const err = startError() ?? (status() === 'error' ? current?.errorCode : undefined);
    if (err) {
      return (
        <span class="ura-set-error-text">{t('providersPage.oauth.error', { code: err })}</span>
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
