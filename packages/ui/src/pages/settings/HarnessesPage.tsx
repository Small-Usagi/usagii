/**
 * Settings → Harnesses: installed harnesses in the model picker's order (drag to reorder, switch to hide),
 * installed ones that are switched off, an install browser for the rest, and a custom ACP harness form.
 * Uses the existing ProviderSession / ChatSession data; the engine installs, updates and removes (HarnessInstalls).
 */
import type { JSX } from '@solidjs/web';
import {
  BUILTIN_HARNESS_MANIFESTS,
  type CustomAcpHarness,
  type HarnessRosterEntry,
  type ProviderRecord,
  providerBindingsOf,
  runsOnKeysOnly,
} from '@usagii/shared';
import { createMemo, createSignal, For, Show, untrack } from 'solid-js';
import type { CatalogKey } from '../../i18n/types';
import type { ChatSession } from '../../lib/chat-session';
import { getHarnessCliCommands } from '../../lib/harness-icon-catalog';
import type { HarnessInstalls } from '../../lib/harness-installs';
import type { ProviderSession } from '../../lib/provider-session';
import { Button, usePrimitiveTranslate } from '../../primitives';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import { ChevronRight, Download, SquareTerminal } from '../../primitives/icon';
import { BrowseHarnesses, countText, distrosOf, ON_WINDOWS } from './BrowseHarnesses';
import { HarnessSetupGuide, setupDescription } from './HarnessSetupGuide';
import { HarnessWslGuide, WSL_GUIDES } from './HarnessWslGuide';
import { CustomForm } from './harnesses/CustomHarnessForm';
import { HarnessDetailPage } from './harnesses/HarnessDetailPage';
import { HarnessItem } from './harnesses/HarnessItem';
import { createOffList } from './harnesses/off-list';
import { isBeingRemoved, removeWithUndo } from './harnesses/undoable-removal';
import { ListHead, useSubpage } from './shared/ItemList';
import { createListDrag } from './shared/list-drag';
import { rowIcon } from './shared/SettingsRows';
import { ListSkeleton } from './shared/Skeletons';

type View = 'list' | 'install' | 'custom' | 'guide' | 'detail';

const PAGES: Record<'install' | 'custom', { title: CatalogKey; description: CatalogKey }> = {
  install: {
    title: 'harnessesPage.install.title',
    description: 'harnessesPage.install.description',
  },
  custom: { title: 'harnessesPage.custom.title', description: 'harnessesPage.custom.description' },
};

export interface HarnessRow {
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
  return {
    id: manifest.harnessId,
    name: manifest.displayName,
    installed,
    command: entry.binaryPath ?? win32[0] ?? wsl[0] ?? '',
    args: manifest.acpArgs.join(' '),
    version: (inWsl ? wslVersion : manifest.certification.verifiedVersion) ?? '',
    custom,
    usesKeys: runsOnKeysOnly(manifest),
    wslOnly,
    ...(manifest.vendorDocsUrl ? { website: manifest.vendorDocsUrl } : {}),
    statusKind: inWsl ? 'ready' : statusKindFor(entry, installed),
  };
}

export interface HarnessesPageProps {
  readonly session: ProviderSession;
  readonly chat: ChatSession;
  readonly installs: HarnessInstalls;
  readonly openLink?: (url: string) => void | Promise<boolean | void>;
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
  /** What the guide or detail page is about, and the distro picked on the install page. */
  const [guide, setGuide] = createSignal({ id: '', name: '', distro: ON_WINDOWS });
  const inWsl = (): boolean => WSL_GUIDES.has(guide().id);
  const back = (): void => {
    setView(view() === 'guide' || view() === 'detail' ? 'install' : 'list');
  };
  const browse = (): void => {
    setGuide({ id: '', name: '', distro: ON_WINDOWS });
    setView('install');
  };
  useSubpage(
    () => {
      const current = view();
      if (current === 'detail') {
        return {
          title: guide().name,
          parentLabel: t('harnessesPage.install.title'),
          description: t('harnessesPage.install.description'),
        };
      }
      if (current === 'guide') {
        return {
          title: t(inWsl() ? 'harnessesPage.guide.title' : 'harnessesPage.setup.title', {
            name: guide().name,
          }),
          description: t(
            inWsl() ? 'harnessesPage.guide.description' : setupDescription(guide().id),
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
      const manifest = BUILTIN_HARNESS_MANIFESTS.find((m) => m.harnessId === harness.harnessId);
      list.push({
        id: harness.harnessId,
        name: harness.displayName,
        installed: harness.availability === 'available',
        command:
          manifest?.executableCandidates.win32[0] ??
          manifest?.executableCandidates.wsl[0] ??
          harness.harnessId,
        args: manifest?.acpArgs.join(' ') ?? '',
        version: '',
        custom: harness.harnessId.startsWith('custom:'),
        usesKeys: manifest ? runsOnKeysOnly(manifest) : false,
        wslOnly: manifest ? manifest.executableCandidates.win32.length === 0 : false,
        ...(manifest?.vendorDocsUrl ? { website: manifest.vendorDocsUrl } : {}),
        statusKind: harness.availability === 'available' ? 'ready' : 'sign_in',
      });
    }
    return list;
  });

  /** Taken off the page by the user. The program is still installed, so Browse can put it back. */
  const offList = createOffList();
  const isOffList = (id: string): boolean =>
    offList.has(id) && props.chat.harnessPicker().hidden.includes(id);
  const activeIds = createMemo(() => {
    const hidden = new Set(props.chat.harnessPicker().hidden);
    return rows()
      .filter((row) => row.installed && !hidden.has(row.id) && !isBeingRemoved(row.id))
      .map((row) => row.id);
  });
  const inactiveIds = createMemo(() => {
    const hidden = new Set(props.chat.harnessPicker().hidden);
    return rows()
      .filter((row) => row.installed && hidden.has(row.id))
      .filter((row) => !offList.has(row.id) && !isBeingRemoved(row.id))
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

  const setListed = (id: string, listed: boolean): void => {
    offList.set(id, !listed);
    setShown(id, listed);
  };
  /** Installing one that was taken off the list also puts it back. */
  const install = (id: string): void => {
    if (isOffList(id)) setListed(id, true);
    props.installs.install(id);
  };

  const recheck = async (): Promise<void> => {
    await props.session.probeHarnesses();
    await props.chat.refreshHarnesses();
  };
  const remove = ({ id, name }: HarnessRow): void => {
    const { installs, onRemoveCustomHarness } = props;
    removeWithUndo({
      id,
      removed: t('harnessesPage.removed', { name }),
      undo: t('harnessesPage.removed.undo'),
      failed: t('harnessesPage.removeFailed', { name }),
      remove: async () =>
        id.startsWith('custom:') ? onRemoveCustomHarness?.(id) : installs.uninstall(id),
    });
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
          onShown={(shown) => {
            // It is on the page, so an entry left by a save that only half worked must not take it off.
            offList.set(id, false);
            setShown(id, shown);
          }}
          commands={getHarnessCliCommands(id, Boolean(props.installs.of(id)?.installed))}
          install={props.installs.of(id)}
          onInstall={() => props.installs.install(id)}
          onCancelInstall={() => props.installs.cancel(id)}
          onRunCommand={props.onRunCommand}
          openLink={props.openLink}
          onRemove={() => remove(row())}
          onTakeOffList={() => setListed(id, false)}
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
              when={view() === 'detail'}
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
                      harness={props.chat
                        .harnesses()
                        .find((entry) => entry.harnessId === guide().id)}
                      distros={distrosOf(props.chat.harnesses())}
                      distro={guide().distro}
                      onRunCommand={props.onRunCommand}
                    />
                  </Show>
                </Show>
              }
            >
              <Show when={rowById().get(guide().id)}>
                {(row) => (
                  <HarnessDetailPage
                    row={row()}
                    summary={props.chat.harnesses().find((entry) => entry.harnessId === row().id)}
                    distro={guide().distro}
                    installs={props.installs}
                    onInstall={install}
                    onAdd={isOffList(row().id) ? () => setListed(row().id, true) : undefined}
                    openLink={props.openLink}
                    onGuide={(next, distro) => {
                      setGuide({ id: next.id, name: next.name, distro });
                      setView('guide');
                    }}
                    onRunCommand={props.onRunCommand}
                  />
                )}
              </Show>
            </Show>
          }
        >
          <BrowseHarnesses
            rows={rows()}
            installs={props.installs}
            onInstall={install}
            isOffList={isOffList}
            onAdd={(id) => setListed(id, true)}
            inWsl={props.chat.harnesses()}
            startAt={untrack(guide).distro}
            onOpenDetail={(row, distro) => {
              setGuide({ id: row.id, name: row.name, distro });
              setView('detail');
            }}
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
