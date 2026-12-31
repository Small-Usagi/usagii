import type { JSX } from '@solidjs/web';
import { createEffect, createSignal } from 'solid-js';
import type { ProviderSession } from '../../../lib/provider-session';
import { Button, usePrimitiveTranslate } from '../../../primitives';
import { DownloadTray } from '../../../primitives/icon';
import { endpointError } from '../../CustomEndpoints';

/** The engine's codes for a list that failed, where a connection test has a text for the same thing. */
const SAME_AS_TEST: Readonly<Record<string, string>> = {
  auth_failed: 'unauthorized',
  network_offline: 'network',
};
const HAS_TEXT: ReadonlySet<string> = new Set(['key_required', 'rate_limited', 'timeout']);

/** Why the last list of this provider failed, whether a new key or Find models asked for it. */
export function listError(
  t: ReturnType<typeof usePrimitiveTranslate>,
  session: Pick<ProviderSession, 'lastDiff'>,
  providerId: string,
): string | undefined {
  const diff = session.lastDiff(providerId);
  // Another list can stand in for one that failed; the reason counts then too.
  if (!diff?.errorCode) return undefined;
  const code = SAME_AS_TEST[diff.errorCode] ?? diff.errorCode;
  return HAS_TEXT.has(code) || code !== diff.errorCode
    ? endpointError(t, code)
    : t('providers.endpoint.noList');
}

/** Asks the provider for its list again and says what came of it, right beside the button. */
export function FindModels(props: {
  readonly session: ProviderSession;
  readonly providerId: string;
  readonly onFailed: (code: string | undefined) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [looking, setLooking] = createSignal(false);
  const [result, setResult] = createSignal('');
  createEffect(result, (text) => {
    if (!text) return;
    const timer = setTimeout(() => setResult(''), 4000);
    return () => clearTimeout(timer);
  });
  const find = async (): Promise<void> => {
    if (looking()) return;
    setLooking(true);
    setResult('');
    props.onFailed(undefined);
    const diff = await props.session.fetchModels(props.providerId);
    setLooking(false);
    // A list that failed shows through `listError`.
    if (!diff) props.onFailed(props.session.errorCode() ?? 'failed');
    if (!diff?.ok || (diff.errorCode && diff.added.length === 0)) return;
    setResult(
      diff.added.length > 0
        ? t('providersPage.models.found', { count: diff.added.length })
        : t('providersPage.models.upToDate'),
    );
  };
  return (
    <>
      <span class="ura-set-models-result" role="status" data-shown={result() ? 'true' : undefined}>
        {result()}
      </span>
      <Button
        variant="secondary"
        loading={looking()}
        loadingLabel={t('providersPage.models.finding')}
        leadingIcon={<DownloadTray class="stroke-icon w-4 h-4" aria-hidden="true" />}
        onClick={() => void find()}
      >
        {t('providersPage.models.find')}
      </Button>
    </>
  );
}
