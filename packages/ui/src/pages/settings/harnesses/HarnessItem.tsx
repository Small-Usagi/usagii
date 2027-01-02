/**
 * One harness in Settings → Harnesses: its switch, bin and, opened, what is known about it.
 */
import type { JSX } from '@solidjs/web';
import type { HarnessInstall, ProviderRecord } from '@usagii/shared';
import { createSignal, createUniqueId, For, Show } from 'solid-js';
import { SignInNote } from '../../../features/profiles/SignInNote';
import type { CatalogKey } from '../../../i18n/types';
import { HarnessLogo } from '../../../lib/HarnessLogo';
import type { getHarnessCliCommands } from '../../../lib/harness-icon-catalog';
import { Button, Switch, usePrimitiveTranslate } from '../../../primitives';
import { HoldToConfirmButton, IconButton } from '../../../primitives/controls';
import { ChevronDown, GripVertical, RefreshCw, Trash2 } from '../../../primitives/icon';
import { Collapse } from '../../../primitives/motion';
import { ProviderLogo } from '../../ProvidersPanel';
import type { HarnessRow } from '../HarnessesPage';
import { InstallStatus, megabytes } from '../shared/InstallStatus';
import { HARNESS_DATA_NOTES, HarnessWebsiteLink } from './HarnessFacts';

/** A click alone never removes a harness: once the Undo toast is gone, it can't be brought back. */
function HoldToRemove(props: {
  readonly name: string;
  readonly onConfirm: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <HoldToConfirmButton
      variant="destructive"
      label={t('settingsShared.remove.hold')}
      ariaLabel={t('harnessesPage.removeAria', { name: props.name })}
      holdingLabel={t('settingsShared.holding')}
      confirmedLabel={t('settingsShared.remove.done')}
      icon={<Trash2 class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
      onConfirm={() => props.onConfirm()}
    />
  );
}

export function HarnessItem(props: {
  readonly row: HarnessRow;
  readonly draggable: boolean;
  readonly dragging: boolean;
  readonly providers: readonly ProviderRecord[];
  readonly onOpenProvider?: (id: string) => void;
  readonly onRecheck: () => void;
  readonly rechecking: boolean;
  readonly shown: boolean;
  readonly onShown: (shown: boolean) => void;
  readonly commands: ReturnType<typeof getHarnessCliCommands>;
  /** What the engine's installer knows; missing for harnesses it can't install. */
  readonly install?: HarnessInstall;
  readonly onInstall: () => void;
  readonly onCancelInstall: () => void;
  readonly onRunCommand?: (command: string) => void;
  readonly onAuthenticate?: (methodId: string) => Promise<void>;
  readonly authenticating?: boolean;
  readonly authError?: string;
  readonly openLink?: (url: string) => void | Promise<boolean | void>;
  readonly onDrag?: (pointerY: number) => void;
  readonly onStep?: (by: -1 | 1) => void;
  readonly onRemove: () => void;
  /** For a copy that isn't Usagii's to delete. */
  readonly onTakeOffList: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [open, setOpen] = createSignal(false);
  const [asking, setAsking] = createSignal(false);
  const panelId = createUniqueId();
  const askId = createUniqueId();
  let bin: HTMLButtonElement | undefined;
  const row = (): HarnessRow => props.row;
  const needsSignIn = (): boolean =>
    row().installed && !row().usesKeys && row().statusKind === 'sign_in';
  const signInCommand = (): string | undefined => row().loginCommand ?? props.commands.connect;
  const firstAuthMethod = (): string | undefined => row().authMethods?.[0]?.id;
  const showSignIn = (): boolean =>
    needsSignIn() ||
    Boolean(row().custom && row().installed && (signInCommand() || firstAuthMethod()));
  const updating = (): boolean => Boolean(props.install?.job);
  /** Removable: added by the user, or installed by Usagii. A copy the user installed is theirs. */
  const removable = (): boolean =>
    row().custom || (Boolean(props.install?.installed) && !updating());
  const askInfo = (): CatalogKey =>
    row().custom
      ? 'harnessesPage.bin.custom'
      : props.install?.installed
        ? 'harnessesPage.bin.own'
        : 'harnessesPage.bin.list';
  const closeAsk = (): void => {
    bin?.focus();
    setAsking(false);
  };
  return (
    <li
      class="ura-harness-item"
      data-setting-id={`harnesses.roster.${row().id}`}
      data-flip-item={props.draggable ? '' : undefined}
      data-dragging={props.dragging ? 'true' : undefined}
    >
      <div class="ura-harness-card">
        <div class="ura-harness-row-head">
          <Show when={props.draggable}>
            <button
              type="button"
              class="ura-harness-drag-handle"
              aria-label={t('harnessesPage.move', { name: row().name })}
              data-tooltip={t('harnessesPage.dragTip')}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.preventDefault();
                props.onDrag?.(event.clientY);
              }}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                event.preventDefault();
                props.onStep?.(event.key === 'ArrowUp' ? -1 : 1);
              }}
            >
              <GripVertical class="stroke-icon w-4 h-4" aria-hidden="true" />
            </button>
          </Show>
          <span class="ura-set-row-icon">
            <HarnessLogo harnessId={row().id} compact />
          </span>
          <div class="ura-set-harness-copy">
            <button
              type="button"
              class="ura-set-harness-name"
              aria-expanded={open() ? 'true' : 'false'}
              aria-controls={panelId}
              onClick={() => setOpen(!open())}
            >
              {row().name}
              <ChevronDown
                class="ura-harness-chevron stroke-icon w-3 h-3"
                data-open={open() ? 'true' : undefined}
                aria-hidden="true"
              />
            </button>
            <span class="ura-set-harness-note">
              <Show when={props.install?.job || props.install?.error ? props.install : undefined}>
                {(install) => <InstallStatus install={install()} name={row().name} />}
              </Show>
              <span role="status" hidden={updating()}>
                <Show
                  when={!row().usesKeys && needsSignIn()}
                  fallback={
                    <Show
                      when={!row().custom && !row().usesKeys}
                      fallback={
                        <span>
                          {row().custom
                            ? t('harnessesPage.state.custom')
                            : t('harnessesPage.state.noSignIn')}
                        </span>
                      }
                    >
                      <span class="ura-set-signed-in">
                        {t(
                          row().statusKind === 'blocked'
                            ? 'harnessesPage.state.blocked'
                            : 'harnessesPage.state.ready',
                        )}
                      </span>
                    </Show>
                  }
                >
                  <span class="ura-set-error-text">{t('harnessesPage.state.signedOut')}</span>{' '}
                  <SignInNote harnessId={row().id} />
                </Show>
                <Show when={props.authError}>
                  {(err) => (
                    <span role="alert" class="ura-set-error-text">
                      {' '}
                      {err()}
                    </span>
                  )}
                </Show>
                <Show when={props.install?.update}>
                  {(version) => (
                    <> · {t('harnessesPage.update.available', { version: version() })}</>
                  )}
                </Show>
              </span>
            </span>
          </div>
          <div class="ura-harness-row-controls">
            <Show
              when={updating()}
              fallback={
                <Show when={props.install?.update}>
                  <Button
                    variant="secondary"
                    ariaLabel={t('harnessesPage.update.aria', { name: row().name })}
                    onClick={() => props.onInstall()}
                  >
                    {t('harnessesPage.update.button')}
                  </Button>
                </Show>
              }
            >
              <Button
                variant="ghost"
                ariaLabel={t('harnessesPage.install.cancelAria', { name: row().name })}
                onClick={() => props.onCancelInstall()}
              >
                {t('harnessesPage.install.cancel')}
              </Button>
            </Show>
            <Show when={showSignIn()}>
              <Show
                when={signInCommand()}
                fallback={
                  <Show when={firstAuthMethod() && props.onAuthenticate}>
                    <Button
                      variant="ghost"
                      loading={props.authenticating}
                      disabled={props.authenticating}
                      ariaLabel={t('harnessesPage.signInAria', { name: row().name })}
                      onClick={() => {
                        const methodId = firstAuthMethod();
                        if (methodId) void props.onAuthenticate?.(methodId);
                      }}
                    >
                      {t('harnessesPage.signIn')}
                    </Button>
                  </Show>
                }
              >
                {(command) => (
                  <Button
                    variant="ghost"
                    ariaLabel={t('harnessesPage.signInAria', { name: row().name })}
                    disabled={!props.onRunCommand}
                    onClick={() => props.onRunCommand?.(command())}
                  >
                    {t('harnessesPage.signIn')}
                  </Button>
                )}
              </Show>
            </Show>
            <IconButton
              ref={(element) => {
                bin = element;
              }}
              ariaLabel={t('harnessesPage.bin.aria', { name: row().name })}
              dataTooltip={t('settingsShared.remove.title')}
              ariaExpanded={asking()}
              ariaControls={askId}
              disabled={updating()}
              icon={<Trash2 class="stroke-icon w-4 h-4" aria-hidden="true" />}
              onClick={() => setAsking(!asking())}
            />
            <Switch
              ariaLabel={t('harnessesPage.showAria', { name: row().name })}
              checked={row().installed && props.shown}
              disabled={!row().installed}
              onChange={(on) => props.onShown(on)}
            />
          </div>
        </div>
        <Collapse id={askId} open={asking() && !updating()} lazy class="ura-divider-t">
          <div class="ura-set-harness-detail" data-indent={props.draggable ? 'wide' : undefined}>
            <p class="ura-set-harness-note m-0 flex-1 basis-52 self-center">{t(askInfo())}</p>
            <div class="ura-set-row-actions">
              <Button variant="ghost" onClick={closeAsk}>
                {t('harnessesPage.install.cancel')}
              </Button>
              <Show
                when={removable()}
                fallback={
                  <Button
                    variant="destructive"
                    onClick={() => {
                      closeAsk();
                      props.onTakeOffList();
                    }}
                  >
                    {t('harnessesPage.bin.takeOff')}
                  </Button>
                }
              >
                <HoldToRemove
                  name={row().name}
                  onConfirm={() => {
                    closeAsk();
                    props.onRemove();
                  }}
                />
              </Show>
            </div>
          </div>
        </Collapse>
        <Collapse id={panelId} open={open()} lazy class="ura-divider-t">
          <div class="ura-set-harness-detail" data-indent={props.draggable ? 'wide' : undefined}>
            <dl class="ura-set-harness-facts">
              <Show when={!row().custom}>
                <dt>{t('harnessesPage.facts.providers')}</dt>
                <dd class="ura-set-harness-providers">
                  <For
                    each={props.providers}
                    keyed={(provider) => provider.providerId}
                    fallback={t('harnessesPage.facts.noProviders')}
                  >
                    {(provider) => (
                      <button
                        type="button"
                        class="ura-set-text-link"
                        onClick={() => props.onOpenProvider?.(provider().providerId)}
                      >
                        <ProviderLogo record={provider()} compact />
                        {provider().displayName}
                      </button>
                    )}
                  </For>
                </dd>
              </Show>
              <Show when={!row().custom}>
                <dt>{t('harnessesPage.facts.installedBy')}</dt>
                <dd>
                  {props.install?.installed
                    ? t('harnessesPage.facts.byUsagii', {
                        size: megabytes(props.install.installed.bytes),
                      })
                    : t('harnessesPage.facts.byYou')}
                </dd>
              </Show>
              <Show when={HARNESS_DATA_NOTES[row().id]}>
                {(note) => (
                  <>
                    <dt>{t('harnessesPage.facts.data')}</dt>
                    <dd>{t(note())}</dd>
                  </>
                )}
              </Show>
              <dt>{t('harnessesPage.facts.command')}</dt>
              <dd>
                <code>{[row().command, row().args].filter((part) => part).join(' ')}</code>
              </dd>
              <Show when={row().version}>
                <dt>{t('harnessesPage.facts.version')}</dt>
                <dd class="ura-set-key-line" role="status">
                  {row().version}
                  <button
                    type="button"
                    class="ura-set-key-test"
                    aria-label={t('harnessesPage.recheckAria', { name: row().name })}
                    data-tooltip={t('harnessesPage.recheckTip')}
                    data-icon-only=""
                    data-busy={props.rechecking ? 'true' : undefined}
                    disabled={props.rechecking}
                    onClick={() => props.onRecheck()}
                  >
                    <RefreshCw class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </dd>
              </Show>
              <Show when={row().website}>
                {(url) => (
                  <>
                    <dt>{t('harnessesPage.facts.website')}</dt>
                    <dd>
                      <HarnessWebsiteLink name={row().name} url={url()} openLink={props.openLink} />
                    </dd>
                  </>
                )}
              </Show>
              <Show
                when={
                  row().statusKind === 'ready' && props.onRunCommand && props.commands.disconnect
                }
              >
                {(command) => (
                  <>
                    <dt>{t('harnessesPage.facts.account')}</dt>
                    <dd class="ura-set-key-line">
                      <button
                        type="button"
                        class="ura-set-key-test"
                        data-flush=""
                        data-tooltip={t('harnessesPage.signOutTip')}
                        aria-label={t('harnessesPage.signOutAria', { name: row().name })}
                        onClick={() => props.onRunCommand?.(command())}
                      >
                        {t('harnessesPage.signOut')}
                      </button>
                    </dd>
                  </>
                )}
              </Show>
            </dl>
            <Show when={removable()}>
              <div class="ura-set-row-actions">
                <HoldToRemove name={row().name} onConfirm={() => props.onRemove()} />
              </div>
            </Show>
          </div>
        </Collapse>
      </div>
    </li>
  );
}
