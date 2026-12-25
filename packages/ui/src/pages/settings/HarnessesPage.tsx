/**
 * Settings → Harnesses: installed harnesses in the model picker's order (drag to reorder, switch to hide),
 * installed ones that are switched off, an install browser for the rest, and a custom ACP harness form.
 * Uses the existing ProviderSession / ChatSession data; the engine installs, updates and removes (HarnessInstalls).
 */
import type { JSX } from '@solidjs/web';
import {
  ACP_CERTIFIABLE_HARNESS_IDS,
  type CustomAcpHarness,
  customAcpHarnessSchema,
  type HarnessInstall,
  type HarnessRosterEntry,
  type HarnessSummary,
  type ProviderRecord,
  providerBindingsOf,
} from '@usagii/shared';
import {
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  Show,
  Switch as Switcher,
  untrack,
} from 'solid-js';
import { Button, Switch, usePrimitiveTranslate } from '../../components/primitives';
import { SignInNote } from '../../features/profiles/SignInNote';
import type { CatalogKey } from '../../i18n/types';
import type { ChatSession } from '../../lib/chat-session';
import { HarnessLogo } from '../../lib/HarnessLogo';
import {
  getHarnessCliCommands,
  getWslHarnessCommands,
  wslCommand,
} from '../../lib/harness-icon-catalog';
import type { HarnessInstalls } from '../../lib/harness-installs';
import type { ProviderSession } from '../../lib/provider-session';
import { ProviderLogo } from '../../pages/ProvidersPanel';
import { ExpandingSearch, HoldToConfirmButton, SegmentedControl } from '../../primitives/controls';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import {
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  GripVertical,
  Pencil,
  RefreshCw,
  SlidersHorizontal,
  SquareTerminal,
  Terminal,
  Trash2,
} from '../../primitives/icon';
import { Collapse } from '../../primitives/motion';
import { HarnessSetupGuide, SETUP_GUIDES } from './HarnessSetupGuide';
import { HarnessWslGuide, WSL_GUIDES } from './HarnessWslGuide';
import { InstallStatus, megabytes } from './shared/InstallStatus';
import { ListHead, useSubpage } from './shared/ItemList';
import { createListDrag } from './shared/list-drag';
import { FieldRow, rowIcon } from './shared/SettingsRows';
import { ListSkeleton } from './shared/Skeletons';

type View = 'list' | 'install' | 'custom' | 'guide';

const PAGES: Record<'install' | 'custom', { title: CatalogKey; description: CatalogKey }> = {
  install: {
    title: 'harnessesPage.install.title',
    description: 'harnessesPage.install.description',
  },
  custom: { title: 'harnessesPage.custom.title', description: 'harnessesPage.custom.description' },
};

interface HarnessRow {
  readonly id: string;
  readonly name: string;
  readonly installed: boolean;
  readonly command: string;
  readonly args: string;
  readonly version: string;
  readonly custom: boolean;
  readonly usesKeys: boolean;
  /** It has no Windows build, so it runs only in projects inside WSL. */
  readonly wslOnly: boolean;
  readonly website?: string;
  readonly statusKind: 'ready' | 'sign_in' | 'blocked' | 'not_installed';
}

function entryInstalled(entry: HarnessRosterEntry): boolean {
  const { blocker } = entry.manifest.certification;
  if (blocker === 'binary_not_found') return false;
  // A copy that is broken or too old counts as missing, so the page offers a working one.
  const replaceable = blocker === 'uncertified_build' || blocker === 'version_unsupported';
  if (replaceable && !entry.manifest.harnessId.startsWith('custom:')) return false;
  return (
    entry.manifest.certification.state === 'available' ||
    Boolean(entry.binaryPath) ||
    Boolean(entry.manifest.certification.verifiedVersion)
  );
}

function statusKindFor(entry: HarnessRosterEntry, installed: boolean): HarnessRow['statusKind'] {
  if (entry.manifest.certification.state === 'available') return 'ready';
  if (entry.manifest.certification.blocker === 'auth_required') return 'sign_in';
  return installed ? 'blocked' : 'not_installed';
}

/**
 * `own`: Usagii installed it, so it stays listed (and removable) even when it stopped working.
 * `wslVersion`: set when it can be used in a project inside WSL. Only counts for one without a Windows build.
 */
function toRow(
  entry: HarnessRosterEntry,
  own: boolean,
  wslVersion: string | undefined,
): HarnessRow {
  const manifest = entry.manifest;
  const { win32, wsl } = manifest.executableCandidates;
  const wslOnly = win32.length === 0;
  const inWsl = wslOnly && wslVersion !== undefined;
  const installed = own || inWsl || entryInstalled(entry);
  const custom = manifest.harnessId.startsWith('custom:');
  const usesKeys = manifest.customEndpoint !== undefined && !manifest.models?.length;
  return {
    id: manifest.harnessId,
    name: manifest.displayName,
    installed,
    command: entry.binaryPath ?? win32[0] ?? wsl[0] ?? '',
    args: manifest.acpArgs.join(' '),
    version: (inWsl ? wslVersion : manifest.certification.verifiedVersion) ?? '',
    custom,
    usesKeys,
    wslOnly,
    ...(manifest.vendorDocsUrl ? { website: manifest.vendorDocsUrl } : {}),
    statusKind: inWsl ? 'ready' : statusKindFor(entry, installed),
  };
}

export interface HarnessesPageProps {
  readonly session: ProviderSession;
  readonly chat: ChatSession;
  readonly installs: HarnessInstalls;
  readonly onOpenProvider?: (providerId: string) => void;
  /** `distro`: run it inside WSL. */
  readonly onRunCommand?: (command: string, distro?: string) => void;
  readonly onAddCustomHarness?: (harness: CustomAcpHarness) => Promise<void>;
  readonly onRemoveCustomHarness?: (harnessId: string) => Promise<void>;
}

/** Settings → Harnesses. */
export function HarnessesPage(props: HarnessesPageProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [view, setView] = createSignal<View>('list');
  /** What the guide is about, and the distro picked on the install page, so going back keeps it. */
  const [guide, setGuide] = createSignal({ id: '', name: '', distro: ON_WINDOWS });
  const inWsl = (): boolean => WSL_GUIDES.has(guide().id);
  const back = (): void => {
    setView(view() === 'guide' ? 'install' : 'list');
  };
  const browse = (): void => {
    setGuide({ id: '', name: '', distro: ON_WINDOWS });
    setView('install');
  };
  useSubpage(
    () => {
      const current = view();
      if (current === 'guide') {
        return {
          title: t(inWsl() ? 'harnessesPage.guide.title' : 'harnessesPage.setup.title', {
            name: guide().name,
          }),
          description: t(
            inWsl() ? 'harnessesPage.guide.description' : 'harnessesPage.setup.description',
          ),
        };
      }
      return current === 'list'
        ? null
        : { title: t(PAGES[current].title), description: t(PAGES[current].description) };
    },
    () => back(),
  );

  const rows = createMemo((): HarnessRow[] => {
    const entries = props.session.harnesses();
    const byId = new Map(entries.map((entry) => [entry.manifest.harnessId, entry]));
    const wslVersions = new Map(
      props.chat.harnesses().map((harness) => {
        const there = harness.wsl?.find((entry) => entry.availability === 'available');
        return [harness.harnessId, there && (there.verifiedVersion ?? '')];
      }),
    );
    const ordered: string[] = [];
    for (const id of props.chat.harnessPicker().order) {
      if (byId.has(id) && !ordered.includes(id)) ordered.push(id);
    }
    for (const entry of entries) {
      const id = entry.manifest.harnessId;
      if (!ordered.includes(id)) ordered.push(id);
    }
    const list: HarnessRow[] = [];
    for (const id of ordered) {
      const entry = byId.get(id);
      if (entry) {
        list.push(toRow(entry, Boolean(props.installs.of(id)?.installed), wslVersions.get(id)));
      }
    }
    for (const harness of props.chat.harnesses()) {
      if (list.some((row) => row.id === harness.harnessId)) continue;
      list.push({
        id: harness.harnessId,
        name: harness.displayName,
        installed: harness.availability === 'available',
        command: harness.harnessId,
        args: '',
        version: '',
        custom: harness.harnessId.startsWith('custom:'),
        usesKeys: false,
        wslOnly: false,
        statusKind: harness.availability === 'available' ? 'ready' : 'sign_in',
      });
    }
    return list;
  });

  const activeIds = createMemo(() => {
    const hidden = new Set(props.chat.harnessPicker().hidden);
    return rows()
      .filter((row) => row.installed && !hidden.has(row.id))
      .map((row) => row.id);
  });
  const inactiveIds = createMemo(() => {
    const hidden = new Set(props.chat.harnessPicker().hidden);
    return rows()
      .filter((row) => row.installed && hidden.has(row.id))
      .map((row) => row.id);
  });
  const rowById = createMemo(() => new Map(rows().map((row) => [row.id, row])));
  const missing = (): number =>
    rows().filter((row) => !row.installed && props.installs.of(row.id)).length;

  const moveRow = (id: string, target: string): void => {
    const next = reorderTo(props.chat, rows(), id, target);
    props.chat.setHarnessPicker(next);
  };
  const drag = createListDrag(activeIds, moveRow);

  const setShown = (id: string, shown: boolean): void => {
    const current = props.chat.harnessPicker();
    const hidden = new Set(current.hidden);
    if (shown) hidden.delete(id);
    else hidden.add(id);
    props.chat.setHarnessPicker({ ...current, hidden: [...hidden] });
  };

  const recheck = async (): Promise<void> => {
    await props.session.probeHarnesses();
    await props.chat.refreshHarnesses();
  };
  const [removeFailed, setRemoveFailed] = createSignal(false);
  const remove = (id: string): void => {
    setRemoveFailed(false);
    const removing = id.startsWith('custom:')
      ? props.onRemoveCustomHarness?.(id)
      : props.installs.uninstall(id);
    removing?.catch(() => setRemoveFailed(true));
  };
  const item = (id: string, active: boolean): JSX.Element => (
    <Show when={rowById().get(id)}>
      {(row) => (
        <HarnessItem
          row={row()}
          draggable={active}
          dragging={active && drag.dragging() === id}
          onDrag={(pointerY) => drag.start(id, pointerY)}
          onStep={(by) => {
            const target = activeIds()[activeIds().indexOf(id) + by];
            if (target) moveRow(id, target);
          }}
          providers={providersOf(props.session.providers(), id)}
          onOpenProvider={props.onOpenProvider}
          onRecheck={() => void recheck()}
          rechecking={props.session.busy()}
          shown={active}
          onShown={(shown) => setShown(id, shown)}
          commands={getHarnessCliCommands(id, Boolean(props.installs.of(id)?.installed))}
          install={props.installs.of(id)}
          onInstall={() => props.installs.install(id)}
          onCancelInstall={() => props.installs.cancel(id)}
          onRunCommand={props.onRunCommand}
          onRemove={() => remove(id)}
        />
      )}
    </Show>
  );

  return (
    <Show
      when={view() === 'list'}
      fallback={
        <Show
          when={view() === 'install'}
          fallback={
            <Show
              when={view() === 'guide'}
              fallback={
                <CustomForm
                  rows={rows()}
                  onAdd={props.onAddCustomHarness}
                  onDone={back}
                  onCancel={back}
                />
              }
            >
              <Show
                when={inWsl()}
                fallback={
                  <HarnessSetupGuide
                    harnessId={guide().id}
                    name={guide().name}
                    entry={props.session
                      .harnesses()
                      .find((entry) => entry.manifest.harnessId === guide().id)}
                    onRunCommand={props.onRunCommand}
                  />
                }
              >
                <HarnessWslGuide
                  harnessId={guide().id}
                  name={guide().name}
                  harness={props.chat.harnesses().find((entry) => entry.harnessId === guide().id)}
                  distros={distrosOf(props.chat.harnesses())}
                  distro={guide().distro}
                  onRunCommand={props.onRunCommand}
                />
              </Show>
            </Show>
          }
        >
          <InstallPage
            rows={rows()}
            installs={props.installs}
            inWsl={props.chat.harnesses()}
            startAt={untrack(guide).distro}
            onGuide={(row, distro) => {
              setGuide({ id: row.id, name: row.name, distro });
              setView('guide');
            }}
            onRunCommand={props.onRunCommand}
          />
        </Show>
      }
    >
      <div class="ura-set-sections ura-set-sections-single">
        <section
          class="ura-set-section"
          aria-labelledby="ura-set-h-harness-active"
          data-setting-id="harnesses.picker"
        >
          <ListHead
            first
            id="ura-set-h-harness-active"
            title={t('harnessesPage.active.title')}
            note={t('harnessesPage.active.note')}
          />
          <Show
            when={activeIds().length > 0}
            fallback={
              <Show
                when={rows().length === 0 && props.session.loading()}
                fallback={<p class="ura-set-gallery-note">{t('harnessesPage.active.empty')}</p>}
              >
                <ListSkeleton />
              </Show>
            }
          >
            <ol
              ref={drag.ref}
              class="ura-harness-list ura-set-harness-list"
              aria-label={t('harnessesPage.active.label')}
            >
              <For each={activeIds()}>{(id) => item(id, true)}</For>
            </ol>
          </Show>
        </section>

        <Show when={removeFailed()}>
          <p class="ura-set-error-text" role="status">
            {t('harnessesPage.removeFailed')}
          </p>
        </Show>

        <Show when={inactiveIds().length > 0}>
          <section class="ura-set-section" aria-labelledby="ura-set-h-harness-inactive">
            <div class="ura-set-section-head">
              <h3 id="ura-set-h-harness-inactive" class="ura-set-section-title">
                {t('harnessesPage.inactive.title')}
              </h3>
              <p class="ura-set-section-note">{t('harnessesPage.inactive.note')}</p>
            </div>
            <ul
              class="ura-harness-list ura-set-harness-list"
              aria-label={t('harnessesPage.inactive.title')}
            >
              <For each={inactiveIds()}>{(id) => item(id, false)}</For>
            </ul>
          </section>
        </Show>

        <section class="ura-set-section" aria-labelledby="ura-set-h-harness-more">
          <h3 id="ura-set-h-harness-more" class="ura-set-section-title">
            {t('harnessesPage.addMore')}
          </h3>
          <PropertyGroup label={t('harnessesPage.addMore')}>
            <PropertyRow
              label={t('harnessesPage.install.label')}
              description={countText(t, props.installs, missing())}
              settingId="harnesses.install"
              leading={rowIcon(Download)}
            >
              <Button
                variant="secondary"
                ariaLabel={t('harnessesPage.install.aria')}
                trailingIcon={<ChevronRight class="stroke-icon w-4 h-4" aria-hidden="true" />}
                onClick={browse}
              >
                {t('harnessesPage.browse')}
              </Button>
            </PropertyRow>
            <PropertyRow
              label={t('harnessesPage.custom.label')}
              description={t('harnessesPage.custom.info')}
              settingId="harnesses.custom"
              leading={rowIcon(SquareTerminal)}
            >
              <Button
                variant="secondary"
                ariaLabel={t('harnessesPage.custom.aria')}
                trailingIcon={<ChevronRight class="stroke-icon w-4 h-4" aria-hidden="true" />}
                disabled={!props.onAddCustomHarness}
                onClick={() => setView('custom')}
              >
                {t('harnessesPage.setUp')}
              </Button>
            </PropertyRow>
          </PropertyGroup>
        </section>
      </div>
    </Show>
  );
}

function reorderTo(
  chat: ChatSession,
  rows: readonly HarnessRow[],
  id: string,
  target: string,
): ReturnType<ChatSession['harnessPicker']> {
  const current = chat.harnessPicker();
  const ids = rows.map((row) => row.id);
  const from = ids.indexOf(id);
  const to = ids.indexOf(target);
  if (from < 0 || to < 0) return current;
  const [moved] = ids.splice(from, 1);
  if (!moved) return current;
  ids.splice(to, 0, moved);
  const extras = current.order.filter((saved) => !ids.includes(saved));
  return { ...current, order: [...ids, ...extras] };
}

function providersOf(all: readonly ProviderRecord[], harnessId: string): ProviderRecord[] {
  return all.filter(
    (provider) => provider.enabled && providerBindingsOf(provider).includes(harnessId),
  );
}

function HarnessItem(props: {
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
  readonly onDrag?: (pointerY: number) => void;
  readonly onStep?: (by: -1 | 1) => void;
  readonly onRemove: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [open, setOpen] = createSignal(false);
  const panelId = createUniqueId();
  const row = (): HarnessRow => props.row;
  const needsSignIn = (): boolean =>
    row().installed && !row().usesKeys && row().statusKind === 'sign_in';
  const signInCommand = (): string | undefined => props.commands.connect;
  const updating = (): boolean => Boolean(props.install?.job);
  /** Removable: added by the user, or installed by Usagii. A copy the user installed is theirs. */
  const removable = (): boolean =>
    row().custom || (Boolean(props.install?.installed) && !updating());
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
                  when={!row().custom && !row().usesKeys && needsSignIn()}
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
            <Show when={needsSignIn()}>
              <Show when={signInCommand()}>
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
            <Switch
              ariaLabel={t('harnessesPage.showAria', { name: row().name })}
              checked={row().installed && props.shown}
              disabled={!row().installed}
              onChange={(on) => props.onShown(on)}
            />
          </div>
        </div>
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
                      <a
                        class="ura-set-text-link"
                        href={url()}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={t('harnessesPage.websiteAria', { name: row().name })}
                      >
                        {new URL(url()).host.replace(/^www\./, '')}
                        <ExternalLink class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
                      </a>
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
                <HoldToConfirmButton
                  variant="destructive"
                  label={t('settingsShared.remove.hold')}
                  ariaLabel={t('harnessesPage.removeAria', { name: row().name })}
                  holdingLabel={t('settingsShared.holding')}
                  confirmedLabel={t('settingsShared.remove.done')}
                  icon={<Trash2 class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
                  onConfirm={() => props.onRemove()}
                />
              </div>
            </Show>
          </div>
        </Collapse>
      </div>
    </li>
  );
}

/** Never "0 more" when the engine simply didn't answer. */
function countText(
  t: ReturnType<typeof usePrimitiveTranslate>,
  installs: HarnessInstalls,
  count: number,
): string {
  if (installs.loaded()) return t('harnessesPage.install.count', { count });
  return installs.failed() ? t('harnessesPage.install.unavailable') : '';
}

const ON_WINDOWS = '';
/** Harnesses whose own check tells whether they are signed in. */
const REPORTS_SIGN_IN = new Set(['claude-code', 'codex', 'opencode', 'kiro-cli']);

function distrosOf(harnesses: readonly HarnessSummary[]): string[] {
  return [
    ...new Set(harnesses.flatMap((harness) => harness.wsl?.map((there) => there.distro) ?? [])),
  ];
}

function InstallPage(props: {
  readonly rows: readonly HarnessRow[];
  readonly installs: HarnessInstalls;
  readonly inWsl: readonly HarnessSummary[];
  /** The distro to show first. */
  readonly startAt: string;
  readonly onGuide: (row: HarnessRow, distro: string) => void;
  readonly onRunCommand?: (command: string, distro?: string) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [query, setQuery] = createSignal('');
  const [picked, setPicked] = createSignal(untrack(() => props.startAt));
  const distros = createMemo(() => distrosOf(props.inWsl));
  /** Back to Windows when the last project of the picked distro is gone. */
  const distro = (): string => (distros().includes(picked()) ? picked() : ON_WINDOWS);
  // Fixed while the page is open, so a finished install turns into "Installed" instead of vanishing.
  // One with a guide always stays: its testers come back for the later steps and the report.
  const listed = untrack(
    () =>
      new Set(
        props.rows.filter((row) => !row.installed || WSL_GUIDES.has(row.id)).map((row) => row.id),
      ),
  );
  /** What can be installed first, then what works here once installed by hand, then the rest. */
  const rank = (id: string): number =>
    props.installs.of(id) || id in SETUP_GUIDES ? 0 : ACP_CERTIFIABLE_HARNESS_IDS.has(id) ? 1 : 2;
  const available = (): number => [...listed].filter((id) => props.installs.of(id)).length;
  const hits = createMemo(() => {
    const text = query().trim().toLowerCase();
    return props.rows
      .filter((row) => listed.has(row.id) && row.name.toLowerCase().includes(text))
      .sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name));
  });
  return (
    <div class="ura-set-gallery ura-set-sections-single">
      <div class="ura-set-toolbar">
        <Show when={distros().length > 0}>
          <SegmentedControl
            ariaLabel={t('harnessesPage.install.place')}
            value={distro()}
            options={[
              { value: ON_WINDOWS, label: 'Windows' },
              ...distros().map((name) => ({ value: name, label: name })),
            ]}
            onChange={setPicked}
          />
        </Show>
        <p class="ura-set-gallery-note">
          {distro()
            ? t('harnessesPage.install.inDistro', { distro: distro() })
            : countText(t, props.installs, available())}
        </p>
        <ExpandingSearch
          label={t('harnessesPage.install.search')}
          value={query()}
          onInput={setQuery}
        />
      </div>
      <Show when={distro()}>
        <WslInstallList
          distro={distro()}
          query={query()}
          rows={props.rows}
          harnesses={props.inWsl}
          onGuide={(row) => props.onGuide(row, distro())}
          onRunCommand={props.onRunCommand}
        />
      </Show>
      <Show
        when={!distro() && hits().length > 0}
        fallback={
          <Show when={!distro()}>
            <p class="ura-set-kb-empty">{t('harnessesPage.install.none')}</p>
          </Show>
        }
      >
        <div class="ura-set-form ura-set-install-list">
          <PropertyGroup label={t('harnessesPage.install.title')}>
            <For each={hits()} keyed={(row) => row.id}>
              {(row) => {
                const install = () => props.installs.of(row().id);
                const own = () => Boolean(install()?.installed);
                const installed = () => row().installed || own();
                const commands = () => getHarnessCliCommands(row().id, own());
                const signIn = () =>
                  row().installed && row().statusKind === 'sign_in' && !row().usesKeys
                    ? commands().connect
                    : undefined;
                return (
                  <PropertyRow
                    label={row().name}
                    description={
                      <Show
                        when={install()}
                        fallback={
                          props.installs.loaded() &&
                          t(
                            WSL_GUIDES.has(row().id)
                              ? 'harnessesPage.guide.row'
                              : row().id in SETUP_GUIDES
                                ? 'harnessesPage.setup.row'
                                : row().wslOnly
                                  ? 'harnessesPage.install.needsWsl'
                                  : ACP_CERTIFIABLE_HARNESS_IDS.has(row().id)
                                    ? 'harnessesPage.install.byHand'
                                    : 'harnessesPage.install.notYet',
                            { size: `${SETUP_GUIDES[row().id]} MB` },
                          )
                        }
                      >
                        {(state) => (
                          <InstallStatus install={state()} name={row().name}>
                            {installed()
                              ? t(
                                  signIn()
                                    ? 'harnessesPage.install.doneSignIn'
                                    : 'harnessesPage.install.done',
                                )
                              : t('harnessesPage.install.size', {
                                  size: megabytes(state().approxBytes),
                                })}
                            <Show when={signIn()}>
                              {' '}
                              <SignInNote harnessId={row().id} />
                            </Show>
                          </InstallStatus>
                        )}
                      </Show>
                    }
                    settingId={`harnesses.install.${row().id}`}
                    leading={
                      <span class="ura-set-row-icon">
                        <HarnessLogo harnessId={row().id} compact />
                      </span>
                    }
                  >
                    <Show when={row().website}>
                      {(url) => <WebsiteLink url={url()} name={row().name} />}
                    </Show>
                    <Show
                      when={WSL_GUIDES.has(row().id) || (row().id in SETUP_GUIDES && !signIn())}
                    >
                      <GuideButton
                        name={row().name}
                        onClick={() => props.onGuide(row(), ON_WINDOWS)}
                      />
                    </Show>
                    <Switcher>
                      <Match when={install()?.job}>
                        <Button
                          variant="ghost"
                          ariaLabel={t('harnessesPage.install.cancelAria', { name: row().name })}
                          onClick={() => props.installs.cancel(row().id)}
                        >
                          {t('harnessesPage.install.cancel')}
                        </Button>
                      </Match>
                      <Match when={props.onRunCommand && signIn()}>
                        {(command) => (
                          <Button
                            variant="secondary"
                            ariaLabel={t('harnessesPage.signInAria', { name: row().name })}
                            onClick={() => props.onRunCommand?.(command())}
                          >
                            {t('harnessesPage.signIn')}
                          </Button>
                        )}
                      </Match>
                      <Match when={!installed() && install()}>
                        <Button
                          variant="ghost"
                          ariaLabel={t('harnessesPage.install.ariaRow', { name: row().name })}
                          onClick={() => props.installs.install(row().id)}
                        >
                          {t(
                            install()?.error
                              ? 'harnessesPage.install.again'
                              : 'harnessesPage.install.button',
                          )}
                        </Button>
                      </Match>
                    </Switcher>
                  </PropertyRow>
                );
              }}
            </For>
          </PropertyGroup>
        </div>
      </Show>
    </div>
  );
}

/** Harnesses inside one distro. The vendor's own command runs in a terminal there, where the user sees all of it. */
function WslInstallList(props: {
  readonly distro: string;
  readonly query: string;
  readonly rows: readonly HarnessRow[];
  readonly harnesses: readonly HarnessSummary[];
  readonly onGuide: (row: HarnessRow) => void;
  readonly onRunCommand?: (command: string, distro?: string) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const items = createMemo(() => {
    const text = props.query.trim().toLowerCase();
    return props.rows
      .filter((row) => !row.custom && row.name.toLowerCase().includes(text))
      .map((row) => {
        const harness = props.harnesses.find((entry) => entry.harnessId === row.id);
        const there = harness?.wsl?.find((entry) => entry.distro === props.distro);
        const usable = ACP_CERTIFIABLE_HARNESS_IDS.has(row.id);
        const signedOut = there?.blocker === 'auth_required';
        const works = there?.availability === 'available' || signedOut;
        const commands = getWslHarnessCommands(row.id);
        const run = (command: string | undefined) =>
          command
            ? () => props.onRunCommand?.(wslCommand(command, there?.commandDir), props.distro)
            : undefined;
        return {
          row,
          works,
          signedOut,
          usable,
          version: there?.verifiedVersion ?? '',
          broken: !works && there !== undefined && there.blocker !== 'binary_not_found',
          script: commands.install?.startsWith('curl ') === true,
          guided: WSL_GUIDES.has(row.id),
          install: usable && !works ? run(commands.install) : undefined,
          // Most harnesses can't say whether they are signed in, so the button stays.
          signIn:
            works && (signedOut || !REPORTS_SIGN_IN.has(row.id))
              ? run(commands.connect)
              : undefined,
        };
      })
      .sort(
        (a, b) =>
          Number(b.usable) - Number(a.usable) ||
          Number(b.works) - Number(a.works) ||
          a.row.name.localeCompare(b.row.name),
      );
  });
  const about = (item: ReturnType<typeof items>[number]): string => {
    if (!item.usable) return t('harnessesPage.install.notYet');
    if (item.signedOut) return t('harnessesPage.install.doneSignIn');
    if (item.works) {
      return item.version
        ? t('harnessesPage.install.doneVersion', { version: item.version })
        : t('harnessesPage.install.done');
    }
    if (item.broken) return t('harnessesPage.install.broken');
    if (!item.install) return t('harnessesPage.install.byHand');
    return t(item.script ? 'harnessesPage.install.runsScript' : 'harnessesPage.install.runsNpm');
  };
  return (
    <Show
      when={items().length > 0}
      fallback={<p class="ura-set-kb-empty">{t('harnessesPage.install.none')}</p>}
    >
      <div class="ura-set-form ura-set-install-list">
        <PropertyGroup label={t('harnessesPage.install.inDistro', { distro: props.distro })}>
          <For each={items()} keyed={(item) => item.row.id}>
            {(item) => (
              <PropertyRow
                label={item().row.name}
                description={about(item())}
                settingId={`harnesses.install.${item().row.id}`}
                leading={
                  <span class="ura-set-row-icon">
                    <HarnessLogo harnessId={item().row.id} compact />
                  </span>
                }
              >
                <Show when={item().row.website}>
                  {(url) => <WebsiteLink url={url()} name={item().row.name} />}
                </Show>
                <Show when={props.onRunCommand && !item().guided && item().signIn}>
                  {(signIn) => (
                    <Button
                      variant="secondary"
                      ariaLabel={t('harnessesPage.signInAria', { name: item().row.name })}
                      onClick={() => signIn()()}
                    >
                      {t('harnessesPage.signIn')}
                    </Button>
                  )}
                </Show>
                <Show when={item().guided}>
                  <GuideButton name={item().row.name} onClick={() => props.onGuide(item().row)} />
                </Show>
                <Show when={props.onRunCommand && !item().guided && item().install}>
                  {(install) => (
                    <Button
                      variant="ghost"
                      ariaLabel={t('harnessesPage.install.ariaRow', { name: item().row.name })}
                      onClick={() => install()()}
                    >
                      {t('harnessesPage.install.button')}
                    </Button>
                  )}
                </Show>
              </PropertyRow>
            )}
          </For>
        </PropertyGroup>
      </div>
    </Show>
  );
}

/** The guide has the Install and Sign in buttons itself. */
function GuideButton(props: { readonly name: string; readonly onClick: () => void }): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <Button
      variant="secondary"
      ariaLabel={t('harnessesPage.guide.aria', { name: props.name })}
      trailingIcon={<ChevronRight class="stroke-icon w-4 h-4" aria-hidden="true" />}
      onClick={() => props.onClick()}
    >
      {t('harnessesPage.setUp')}
    </Button>
  );
}

function WebsiteLink(props: { readonly url: string; readonly name: string }): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <a
      class="ura-set-website"
      data-tooltip={t('harnessesPage.facts.website')}
      href={props.url}
      target="_blank"
      rel="noreferrer"
      aria-label={t('harnessesPage.websiteAria', { name: props.name })}
    >
      <ExternalLink class="stroke-icon w-4 h-4" aria-hidden="true" />
    </a>
  );
}

function CustomForm(props: {
  readonly rows: readonly HarnessRow[];
  readonly onAdd?: (harness: CustomAcpHarness) => Promise<void>;
  readonly onDone: () => void;
  readonly onCancel: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [name, setName] = createSignal('');
  const [command, setCommand] = createSignal('');
  const [args, setArgs] = createSignal('');
  const [tried, setTried] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<CatalogKey | null>(null);
  const submit = async (): Promise<void> => {
    setTried(true);
    if (name().trim() === '' || command().trim() === '' || busy()) return;
    const slug =
      name()
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'agent';
    let id = `custom:${slug}`;
    let seq = 2;
    while (props.rows.some((row) => row.id === id)) {
      id = `custom:${slug}-${seq}`;
      seq += 1;
    }
    const parsed = customAcpHarnessSchema.safeParse({
      harnessId: id,
      displayName: name().trim(),
      command: command().trim(),
      args: args().trim().split(/\s+/).filter(Boolean),
      envAllowlist: [],
    });
    if (!parsed.success) {
      setError('harnessesPage.custom.invalid');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await props.onAdd?.(parsed.data);
      props.onDone();
    } catch {
      setError('harnessesPage.custom.failed');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="ura-set-gallery ura-set-sections-single ura-set-form">
      <PropertyGroup label={t('harnessesPage.custom.title')}>
        <FieldRow
          label={t('harnessesPage.custom.name.label')}
          description={t('harnessesPage.custom.name.info')}
          settingId="harnesses.custom.name"
          glyph={Pencil}
          value=""
          placeholder={t('harnessesPage.custom.name.placeholder')}
          error={
            tried() && name().trim() === '' ? t('harnessesPage.custom.name.missing') : undefined
          }
          onSave={() => undefined}
          onDraft={setName}
        />
        <FieldRow
          label={t('harnessesPage.custom.command.label')}
          description={t('harnessesPage.custom.command.info')}
          settingId="harnesses.custom.command"
          glyph={Terminal}
          monospace
          value=""
          placeholder={t('harnessesPage.custom.command.placeholder')}
          error={
            tried() && command().trim() === ''
              ? t('harnessesPage.custom.command.missing')
              : undefined
          }
          onSave={() => undefined}
          onDraft={setCommand}
        />
        <FieldRow
          label={t('harnessesPage.custom.args.label')}
          description={t('harnessesPage.custom.args.info')}
          settingId="harnesses.custom.args"
          glyph={SlidersHorizontal}
          monospace
          value=""
          placeholder={t('harnessesPage.custom.args.placeholder')}
          onSave={() => undefined}
          onDraft={setArgs}
        />
      </PropertyGroup>
      <Show when={error()}>
        {(key) => (
          <p class="ura-set-error-text" role="status">
            {t(key())}
          </p>
        )}
      </Show>
      <footer class="ura-set-kb-footer">
        <p class="ura-set-kb-footer-status" role="status" />
        <Button variant="primary" loading={busy()} onClick={() => void submit()}>
          {t('harnessesPage.custom.add')}
        </Button>
      </footer>
    </div>
  );
}
