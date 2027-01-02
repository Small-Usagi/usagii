/**
 * Settings > Harnesses > Browse: what can still be installed, as cards. A card opens the vendor's website; only its
 * button installs, signs in or opens the guide.
 */
import type { JSX } from '@solidjs/web';
import {
  ACP_CERTIFIABLE_HARNESS_IDS,
  BUILTIN_HARNESS_MANIFESTS,
  type HarnessSummary,
} from '@usagii/shared';
import { createMemo, createSignal, Match, Show, Switch as Switcher, untrack } from 'solid-js';
import { SignInNote } from '../../features/profiles/SignInNote';
import { HarnessLogo } from '../../lib/HarnessLogo';
import {
  getHarnessCliCommands,
  getWslHarnessCommands,
  wslCommand,
} from '../../lib/harness-icon-catalog';
import type { HarnessInstalls } from '../../lib/harness-installs';
import { useProfiles } from '../../lib/profile-session';
import { Button, usePrimitiveTranslate } from '../../primitives';
import { ActionCardGrid, ExpandingSearch, SegmentedControl } from '../../primitives/controls';
import { ChevronRight } from '../../primitives/icon';
import type { HarnessRow } from './HarnessesPage';
import { SETUP_GUIDES } from './HarnessSetupGuide';
import { WSL_GUIDES } from './HarnessWslGuide';
import { formatWebsiteHost } from './harnesses/HarnessFacts';
import { createCards } from './shared/cards';
import { InstallStatus, megabytes } from './shared/InstallStatus';

export function countText(
  t: ReturnType<typeof usePrimitiveTranslate>,
  installs: HarnessInstalls,
  count: number,
): string {
  if (installs.loaded()) return t('harnessesPage.install.count', { count });
  return installs.failed() ? t('harnessesPage.install.unavailable') : '';
}

export const ON_WINDOWS = '';

export function distrosOf(harnesses: readonly HarnessSummary[]): string[] {
  return [
    ...new Set(harnesses.flatMap((harness) => harness.wsl?.map((there) => there.distro) ?? [])),
  ];
}

export function BrowseHarnesses(props: {
  readonly rows: readonly HarnessRow[];
  readonly installs: HarnessInstalls;
  readonly onInstall: (id: string) => void;
  /** Installed, but the user took it off the Harnesses page. */
  readonly isOffList: (id: string) => boolean;
  readonly onAdd: (id: string) => void;
  readonly inWsl: readonly HarnessSummary[];
  /** The distro to show first. */
  readonly startAt: string;
  readonly onGuide: (row: HarnessRow, distro: string) => void;
  readonly onOpenDetail?: (row: HarnessRow, distro: string) => void;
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
  const offList = untrack(
    () =>
      new Set(
        props.rows.filter((row) => row.installed && props.isOffList(row.id)).map((row) => row.id),
      ),
  );
  const listed = untrack(
    () =>
      new Set(
        props.rows
          .filter((row) => !row.installed || WSL_GUIDES.has(row.id) || offList.has(row.id))
          .map((row) => row.id),
      ),
  );
  /** What was taken off the list first, then what can be installed, then what works here once installed by hand, then the rest. */
  const rank = (id: string): number =>
    offList.has(id)
      ? 0
      : props.installs.of(id) || id in SETUP_GUIDES
        ? 1
        : ACP_CERTIFIABLE_HARNESS_IDS.has(id)
          ? 2
          : 3;
  const available = (): number =>
    [...listed].filter((id) => props.installs.of(id) && !offList.has(id)).length;
  const hits = createMemo(() => {
    const text = query().trim().toLowerCase();
    return props.rows
      .filter((row) => listed.has(row.id) && row.name.toLowerCase().includes(text))
      .sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name));
  });
  const profiles = useProfiles();
  const byId = createMemo(() => new Map(props.rows.map((row) => [row.id, row])));
  // The card outlives the row it was made from, so everything is read by id.
  const cardOf = createCards<HarnessRow>(
    (row) => row.id,
    ({ id, name }) => {
      const row = () => byId().get(id);
      const install = () => props.installs.of(id);
      const own = () => Boolean(install()?.installed);
      const installed = () => row()?.installed || own();
      const canAdd = () => Boolean(row()?.installed) && props.isOffList(id);
      const signIn = () => {
        const now = row();
        return now?.installed && now.statusKind === 'sign_in' && !now.usesKeys
          ? getHarnessCliCommands(id, own()).connect
          : undefined;
      };
      const unavailable = () => {
        if (!props.installs.loaded()) return '';
        if (offList.has(id)) return t('harnessesPage.install.done');
        if (WSL_GUIDES.has(id)) return t('harnessesPage.guide.row');
        if (id in SETUP_GUIDES) {
          const size = SETUP_GUIDES[id];
          return size
            ? t('harnessesPage.setup.row', { size: `${size} MB` })
            : t('harnessesPage.setup.rowPlain');
        }
        if (row()?.wslOnly) return t('harnessesPage.install.needsWsl');
        return t(
          ACP_CERTIFIABLE_HARNESS_IDS.has(id)
            ? 'harnessesPage.install.byHand'
            : 'harnessesPage.install.notYet',
        );
      };
      return {
        id,
        label: name,
        get description() {
          return formatWebsiteHost(row()?.website);
        },
        get error() {
          return Boolean(install()?.error) && !install()?.job;
        },
        leading: () => <HarnessLogo harnessId={id} compact />,
        trailing: () => (
          <Switcher>
            <Match when={canAdd()}>
              <Button
                variant="secondary"
                ariaLabel={t('harnessesPage.offList.addAria', { name })}
                onClick={() => props.onAdd(id)}
              >
                {t('harnessesPage.offList.add')}
              </Button>
            </Match>
            <Match when={WSL_GUIDES.has(id) || (id in SETUP_GUIDES && !signIn())}>
              <GuideButton
                name={name}
                onClick={() => {
                  const now = row();
                  if (now) props.onGuide(now, ON_WINDOWS);
                }}
              />
            </Match>
            <Match when={install()?.job}>
              <Button
                variant="ghost"
                ariaLabel={t('harnessesPage.install.cancelAria', { name })}
                onClick={() => props.installs.cancel(id)}
              >
                {t('harnessesPage.install.cancel')}
              </Button>
            </Match>
            <Match when={props.onRunCommand && signIn()}>
              {(command) => (
                <Button
                  variant="secondary"
                  ariaLabel={t('harnessesPage.signInAria', { name })}
                  onClick={() => props.onRunCommand?.(command())}
                >
                  {t('harnessesPage.signIn')}
                </Button>
              )}
            </Match>
            <Match when={!installed() && install()}>
              <Button
                variant="ghost"
                ariaLabel={t('harnessesPage.install.ariaRow', { name })}
                onClick={() => props.onInstall(id)}
              >
                {t(
                  install()?.error ? 'harnessesPage.install.again' : 'harnessesPage.install.button',
                )}
              </Button>
            </Match>
          </Switcher>
        ),
        footer: () => (
          <Show
            when={!canAdd() && install()}
            fallback={canAdd() ? t('harnessesPage.offList.note') : unavailable()}
          >
            {(state) => (
              <InstallStatus install={state()} name={name}>
                <Switcher
                  fallback={t('harnessesPage.install.size', {
                    size: megabytes(state().approxBytes),
                  })}
                >
                  {/* The button already says to sign in, so the warning takes the line. */}
                  <Match when={signIn() && profiles?.mayShareSignIn(id)}>
                    <SignInNote harnessId={id} />
                  </Match>
                  <Match when={signIn()}>{t('harnessesPage.install.doneSignIn')}</Match>
                  <Match when={installed()}>{t('harnessesPage.install.done')}</Match>
                </Switcher>
              </InstallStatus>
            )}
          </Show>
        ),
      };
    },
  );
  const cards = createMemo(() => hits().map(cardOf));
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
        <WslCards
          distro={distro()}
          query={query()}
          rows={props.rows}
          harnesses={props.inWsl}
          onGuide={(row) => props.onGuide(row, distro())}
          onOpenDetail={
            props.onOpenDetail ? (row) => props.onOpenDetail?.(row, distro()) : undefined
          }
          onRunCommand={props.onRunCommand}
        />
      </Show>
      <Show when={!distro()}>
        <div class="ura-set-cards ura-set-install-cards">
          <ActionCardGrid
            ariaLabel={t('harnessesPage.install.title')}
            density="tall"
            animated
            items={cards()}
            onOpen={
              props.onOpenDetail
                ? (id) => {
                    const row = byId().get(id);
                    if (row) props.onOpenDetail?.(row, ON_WINDOWS);
                  }
                : undefined
            }
            empty={<p class="ura-set-kb-empty">{t('harnessesPage.install.none')}</p>}
          />
        </div>
      </Show>
    </div>
  );
}

/** Harnesses that work only on Windows itself. */
const NEVER_IN_WSL: ReadonlySet<string> = new Set(
  BUILTIN_HARNESS_MANIFESTS.filter((m) => m.executableCandidates.wsl.length === 0).map(
    (m) => m.harnessId,
  ),
);

/** Harnesses inside one distro. The vendor's own command runs in a terminal there, where the user sees all of it. */
function WslCards(props: {
  readonly distro: string;
  readonly query: string;
  readonly rows: readonly HarnessRow[];
  readonly harnesses: readonly HarnessSummary[];
  readonly onGuide: (row: HarnessRow) => void;
  readonly onOpenDetail?: (row: HarnessRow) => void;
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
        const usable = ACP_CERTIFIABLE_HARNESS_IDS.has(row.id) && !NEVER_IN_WSL.has(row.id);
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
          // Only hide sign-in when availability strictly proves a vendor login succeeded; unknown stays actionable.
          signIn:
            works &&
            (signedOut ||
              !BUILTIN_HARNESS_MANIFESTS.find((m) => m.harnessId === row.id)?.requiresVendorLogin)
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
  const byId = createMemo(() => new Map(items().map((item) => [item.row.id, item])));
  const cardOf = createCards<ReturnType<typeof items>[number]>(
    (item) => item.row.id,
    ({ row: { id, name }, guided }) => {
      const item = () => byId().get(id);
      return {
        id,
        label: name,
        get description() {
          return formatWebsiteHost(item()?.row.website);
        },
        get error() {
          const now = item();
          return Boolean(now?.usable && now.broken);
        },
        leading: () => <HarnessLogo harnessId={id} compact />,
        trailing: () => (
          <Switcher>
            <Match when={guided}>
              <GuideButton
                name={name}
                onClick={() => {
                  const now = item();
                  if (now) props.onGuide(now.row);
                }}
              />
            </Match>
            <Match when={props.onRunCommand && item()?.signIn}>
              <Button
                variant="secondary"
                ariaLabel={t('harnessesPage.signInAria', { name })}
                onClick={() => item()?.signIn?.()}
              >
                {t('harnessesPage.signIn')}
              </Button>
            </Match>
            <Match when={props.onRunCommand && item()?.install}>
              <Button
                variant="ghost"
                ariaLabel={t('harnessesPage.install.ariaRow', { name })}
                onClick={() => item()?.install?.()}
              >
                {t('harnessesPage.install.button')}
              </Button>
            </Match>
          </Switcher>
        ),
        footer: () => <Show when={item()}>{(now) => <>{about(now())}</>}</Show>,
      };
    },
  );
  const cards = createMemo(() => items().map(cardOf));
  return (
    <div class="ura-set-cards ura-set-install-cards">
      <ActionCardGrid
        ariaLabel={t('harnessesPage.install.inDistro', { distro: props.distro })}
        density="tall"
        animated
        items={cards()}
        onOpen={
          props.onOpenDetail
            ? (id) => {
                const found = byId().get(id);
                if (found) props.onOpenDetail?.(found.row);
              }
            : undefined
        }
        empty={<p class="ura-set-kb-empty">{t('harnessesPage.install.none')}</p>}
      />
    </div>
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
