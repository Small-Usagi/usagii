import type { JSX } from '@solidjs/web';
import {
  type PlanHarnessAccess,
  planHarnessEntries,
  planLockReason,
  providerBindingsOf,
} from '@usagii/shared';
import { createMemo, createSignal, For, Show } from 'solid-js';
import type { SupportedLocale } from '../i18n/types';
import { HarnessLogo } from '../lib/HarnessLogo';
import { getHarnessCliCommands } from '../lib/harness-icon-catalog';
import type { ProviderSession } from '../lib/provider-session';
import { Button } from '../primitives';
import { InlineAlert } from '../primitives/controls';
import { Check, Download, Plus, SquareLock } from '../primitives/icon';
import { usePrimitiveTranslate } from '../primitives/shared';
import { SpinnerIcon } from '../primitives/shared-icons';

export interface PlanHarnessPickerProps {
  readonly session: ProviderSession;
  /** A consumer subscription's provider id. */
  readonly providerId: string;
  readonly locale?: SupportedLocale;
  readonly disabled?: boolean;
  /** Runs a harness's own command in the user's terminal. It may close Settings. */
  readonly onRunCommand?: (command: string) => void;
}

type Mark = 'locked' | 'install' | 'busy' | 'on' | 'off';

interface Note {
  readonly text: string;
  readonly action?: { readonly label: string; readonly run: () => void };
}

/**
 * "Use your plan in": the harnesses a subscription may run in, one button each.
 *
 * @feature PlanHarnessPicker
 * @invariants
 * - Offers only the vendor-allowed harnesses of `planHarnessEntries`. A plan with one harness is shown locked
 *   with the reason, and partners Usagii can't run yet are named, not offered.
 * - A choice is saved at once and before any terminal command, because running one closes Settings.
 * - The last chosen harness can't be turned off (`provider.bindings.set` needs at least one).
 * - Shows states only. Signing in happens in the harness's own command, never here.
 * @consumers `ProvidersPanel` (subscription view)
 */
export function PlanHarnessPicker(props: PlanHarnessPickerProps): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const [savingId, setSavingId] = createSignal<string | null>(null);
  const [failed, setFailed] = createSignal(false);

  const record = createMemo(() =>
    props.session.providers().find((provider) => provider.providerId === props.providerId),
  );
  const access = createMemo(() =>
    props.session.planAccess().find((plan) => plan.providerId === props.providerId),
  );
  const entries = createMemo(() => planHarnessEntries(props.providerId));
  // Ids, not entries: each sign-in check returns new objects, and keying on those would remount the buttons.
  const ids = createMemo(() =>
    entries()
      .filter((entry) => entry.relation === 'own' || entry.signIn !== undefined)
      .map((entry) => entry.harnessId),
  );
  const lock = createMemo(() => planLockReason(props.providerId));
  const chosenIds = createMemo(() => {
    const provider = record();
    const bound = provider ? providerBindingsOf(provider) : [];
    return ids().filter((id) => bound.includes(id));
  });

  const infoOf = (id: string): PlanHarnessAccess | undefined =>
    access()?.harnesses.find((harness) => harness.harnessId === id);
  const isPartner = (id: string): boolean =>
    entries().some((entry) => entry.harnessId === id && entry.relation === 'partner');
  const isChosen = (id: string): boolean => chosenIds().includes(id);
  const isInstalled = (id: string): boolean => infoOf(id)?.installed ?? true;
  const isOnlyChoice = (id: string): boolean => isChosen(id) && chosenIds().length === 1;
  const nameOf = (id: string): string =>
    props.session.harnesses().find((harness) => harness.manifest.harnessId === id)?.manifest
      .displayName ?? id;
  const listNames = (list: readonly string[]): string =>
    new Intl.ListFormat(props.locale ?? 'en', { type: 'conjunction' }).format(list.map(nameOf));

  const markOf = (id: string): Mark => {
    if (lock() !== null) return 'locked';
    if (savingId() === id) return 'busy';
    if (!isInstalled(id) && !isChosen(id)) return 'install';
    if (!isChosen(id)) return 'off';
    return infoOf(id)?.signIn === 'signing_in' ? 'busy' : 'on';
  };

  const statusOf = (id: string): string | undefined => {
    const info = infoOf(id);
    if (!info) {
      if (!isPartner(id)) return undefined;
      return t(
        props.session.planAccessLoading()
          ? 'providers.plan.state.checking'
          : 'providers.plan.state.unknown',
      );
    }
    if (!info.installed) return t('providers.plan.state.notInstalled');
    if (info.signIn === 'signed_in') return t('providers.plan.state.signedIn');
    if (info.signIn === 'signing_in' && isChosen(id)) return t('providers.plan.state.signingIn');
    // Several vendor CLIs don't report their sign-in; that is no fault to show on the plan's own harness.
    if (info.signIn === 'unknown') {
      return isPartner(id) ? t('providers.plan.state.unknown') : undefined;
    }
    return t('providers.plan.state.signedOut');
  };

  const install = (id: string): void => {
    const command = getHarnessCliCommands(id).install;
    if (command) props.onRunCommand?.(command);
  };

  const signIn = async (id: string): Promise<void> => {
    const command = infoOf(id)?.signInCommand;
    if (!command || !props.onRunCommand) return;
    const run = props.onRunCommand;
    await props.session.startPlanSignIn(props.providerId, id);
    run(command);
  };

  const toggle = async (id: string): Promise<void> => {
    if (props.disabled || savingId() !== null || lock() !== null || isOnlyChoice(id)) return;
    const adding = !isChosen(id);
    if (adding && !isInstalled(id)) {
      install(id);
      return;
    }
    // In list order, so the plan's own harness stays first when it is chosen.
    const next = ids().filter((other) => (other === id ? adding : isChosen(other)));
    const needsSignIn = adding && isPartner(id) && infoOf(id)?.signIn === 'signed_out';
    setSavingId(id);
    setFailed(false);
    let saved = false;
    try {
      saved = (await props.session.setProviderBindings(props.providerId, next)) !== null;
      if (saved && needsSignIn) await signIn(id);
    } catch {
      // The saved record stays authoritative, so the button already shows the real choice.
    } finally {
      setSavingId(null);
    }
    if (!saved) setFailed(true);
  };

  const recheck = (): void => void props.session.refreshPlanAccess();

  /** What still stops a chosen partner from running the plan, with the way to fix it. */
  const noteOf = (id: string): Note | undefined => {
    if (!isPartner(id) || !isChosen(id)) return undefined;
    const info = infoOf(id);
    const harness = nameOf(id);
    const retry = { label: t('harnesses.action.probe'), run: recheck };
    const loading = props.session.planAccessLoading();
    if (!info) {
      return loading
        ? undefined
        : { text: t('providers.plan.note.unknown', { harness }), action: retry };
    }
    if (!info.installed) {
      return {
        text: t('providers.subscription.notInstalledError', { harness }),
        ...(getHarnessCliCommands(id).install && props.onRunCommand
          ? { action: { label: t('harnesses.action.install'), run: () => install(id) } }
          : {}),
      };
    }
    const canSignIn = info.signInCommand !== null && props.onRunCommand !== undefined;
    if (info.signIn === 'signed_out') {
      return {
        text: t('providers.plan.note.signedOut', { harness }),
        ...(canSignIn
          ? { action: { label: t('harnesses.state.signIn'), run: () => void signIn(id) } }
          : {}),
      };
    }
    if (info.signIn === 'signing_in') {
      return {
        text: t('providers.plan.note.signingIn', { harness }),
        ...(canSignIn
          ? { action: { label: t('providers.plan.signInAgain'), run: () => void signIn(id) } }
          : {}),
      };
    }
    if (info.signIn === 'unknown') {
      return { text: t('providers.plan.note.unknown', { harness }), action: retry };
    }
    // `chosen` comes with the same answer as `models`; right after a change the list is still on its way.
    if (record()?.enabled && info.chosen && !loading && info.models.length === 0) {
      return { text: t('providers.plan.note.noModels', { harness }), action: retry };
    }
    return undefined;
  };
  const notedIds = createMemo(() => ids().filter((id) => noteOf(id) !== undefined));

  const hint = (): string => {
    const own = nameOf(ids()[0] ?? '');
    const reason = lock();
    if (reason === 'vendor_own_apps_only') {
      return t('providers.plan.lockedVendor', { harness: own });
    }
    if (reason === 'single_harness') return t('providers.plan.lockedSingle', { harness: own });
    return t('providers.plan.hint');
  };
  const unsupported = (): readonly string[] =>
    entries()
      .filter((entry) => entry.relation === 'partner' && entry.signIn === undefined)
      .map((entry) => entry.harnessId);

  const cardContent = (id: string): JSX.Element => (
    <>
      <HarnessLogo harnessId={id} compact />
      <span class="ura-harness-select-copy">
        <span class="ura-harness-select-label">{nameOf(id)}</span>
        <Show when={statusOf(id)}>
          {(status) => <span class="ura-plan-harness-status">{status()}</span>}
        </Show>
      </span>
      <span class="ura-plan-harness-mark" data-mark={markOf(id)} aria-hidden="true">
        <span data-for="off">
          <Plus class="stroke-icon w-3.5 h-3.5" />
        </span>
        <span data-for="on">
          <Check class="stroke-icon w-3.5 h-3.5" />
        </span>
        <span data-for="install">
          <Download class="stroke-icon w-3.5 h-3.5" />
        </span>
        <span data-for="locked">
          <SquareLock class="stroke-icon w-3.5 h-3.5" />
        </span>
        <span data-for="busy">
          <Show when={markOf(id) === 'busy'}>
            <SpinnerIcon />
          </Show>
        </span>
      </span>
    </>
  );

  return (
    <div class="flex flex-col gap-3">
      <p class="ura-plan-harness-caption">{hint()}</p>
      <fieldset
        aria-label={t('providers.plan.useIn')}
        class="ura-harness-select-grid border-0 m-0 p-0"
      >
        <For each={ids()}>
          {(id) => (
            <Show
              when={lock() === null}
              fallback={
                <div class="ura-harness-select-card ura-plan-harness-card" data-locked="true">
                  {cardContent(id)}
                </div>
              }
            >
              <button
                type="button"
                class="ura-harness-select-card ura-plan-harness-card"
                aria-pressed={
                  markOf(id) === 'install' ? undefined : isChosen(id) ? 'true' : 'false'
                }
                aria-label={
                  markOf(id) === 'install'
                    ? t('providers.plan.install', { harness: nameOf(id) })
                    : undefined
                }
                aria-busy={markOf(id) === 'busy' ? 'true' : undefined}
                aria-disabled={isOnlyChoice(id) ? 'true' : undefined}
                title={isOnlyChoice(id) ? t('providers.plan.needsOne') : undefined}
                disabled={props.disabled === true}
                data-selected={isChosen(id) ? 'true' : undefined}
                onClick={() => void toggle(id)}
              >
                {cardContent(id)}
              </button>
            </Show>
          )}
        </For>
      </fieldset>
      <Show when={failed()}>
        <InlineAlert tone="error" message={t('providers.enable.failed')} />
      </Show>
      <div role="status" class="ura-plan-harness-notes">
        <For each={notedIds()}>
          {(id) => (
            <div class="ura-plan-harness-note">
              <span>{noteOf(id)?.text}</span>
              <Show when={noteOf(id)?.action}>
                {(action) => (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={props.disabled === true || savingId() !== null}
                    onClick={() => action().run()}
                  >
                    {action().label}
                  </Button>
                )}
              </Show>
            </div>
          )}
        </For>
      </div>
      <Show when={unsupported().length > 0}>
        <p class="ura-plan-harness-caption">
          {t('providers.plan.unsupported', { harnesses: listNames(unsupported()) })}
        </p>
      </Show>
    </div>
  );
}
