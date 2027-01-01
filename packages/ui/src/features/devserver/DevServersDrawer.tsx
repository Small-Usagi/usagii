import type { JSX } from '@solidjs/web';
import type { DevTarget } from '@usagii/shared';
import { createEffect, createMemo, createSignal, createUniqueId, For, Show } from 'solid-js';
import {
  EmptyState,
  IconButton,
  PillButton,
  UnstyledButton,
  usePrimitiveTranslate,
} from '../../primitives';
import {
  ComputerProgramming,
  Globe,
  MagicWand,
  Play,
  Replay,
  Square,
  Terminal,
} from '../../primitives/icon';
import { Collapse, createFlipList } from '../../primitives/motion';
import { spanText, useClock, useDevServers } from './host';
import { isLive, serverKey } from './runs';
import { type DevServerEntry, previewUrl } from './useDevServerStore';

const ICON = 'stroke-icon w-3.5 h-3.5 shrink-0';

function ServerRow(props: {
  readonly entry: DevServerEntry;
  readonly open: boolean;
  readonly now: number;
  readonly onToggle: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const { store, placeOf, sessionTitle, openSession, askToFix, report } = useDevServers();
  const target = (): DevTarget => props.entry.target;
  const live = (): boolean => isLive(target());
  const regionId = createUniqueId();
  const about = (): string => {
    const place = placeOf(props.entry.path);
    if (target().status === 'idle') return place;
    const state =
      target().status === 'running'
        ? spanText(t, props.now - (target().startedAt ?? props.now))
        : t(target().status === 'error' ? 'devserver.row.crashed' : 'devserver.row.starting');
    return `${place}, ${state ?? t('devserver.row.running')}`;
  };
  const start = (): void =>
    report(
      target().status === 'idle'
        ? store.launch(target().id, props.entry.path)
        : store.restart(props.entry.path, target().id),
    );

  return (
    <li
      class="ura-dev-row"
      data-flip-item
      data-status={target().status}
      data-open={props.open ? 'true' : undefined}
    >
      <div class="ura-dev-row-top">
        <UnstyledButton
          variant="summary-row"
          aria-expanded={props.open ? 'true' : 'false'}
          aria-controls={regionId}
          onClick={() => props.onToggle()}
        >
          <span class="ura-dev-name">{target().label}</span>
          <span class="ura-dev-line">{about()}</span>
        </UnstyledButton>
        <IconButton
          size="sm"
          ariaLabel={t(live() ? 'devserver.restart' : 'devserver.start')}
          icon={
            <span class="ura-dev-swap" data-live={live() ? 'true' : undefined}>
              <Play class="stroke-icon w-4 h-4" aria-hidden="true" />
              <Replay class="stroke-icon w-4 h-4" aria-hidden="true" />
            </span>
          }
          onClick={start}
        />
        <Show when={live()}>
          <IconButton
            size="sm"
            ariaLabel={t('devserver.stop')}
            icon={<Square class="stroke-icon w-4 h-4" aria-hidden="true" />}
            onClick={() => report(store.stop(target().id, props.entry.path))}
          />
        </Show>
      </div>
      <Collapse open={props.open} lazy id={regionId}>
        <div class="ura-dev-details">
          <Show when={target().status === 'error' && target().errorMessage}>
            {(reason) => <span class="ura-dev-row-reason">{reason()}</span>}
          </Show>
          <Show when={target().threadId}>
            {(threadId) => (
              <Show when={sessionTitle(threadId())}>
                {(title) => (
                  <span>
                    {t('devserver.startedIn')}{' '}
                    <UnstyledButton variant="inline-link" onClick={() => openSession(threadId())}>
                      {title()}
                    </UnstyledButton>
                  </span>
                )}
              </Show>
            )}
          </Show>
          <code class="ura-dev-command" title={target().command}>
            {target().command}
          </code>
          <Show when={target().status !== 'idle'}>
            <div class="ura-dev-actions">
              <Show when={target().status === 'error'}>
                <PillButton
                  size="xs"
                  variant="secondary"
                  leadingIcon={<MagicWand class={ICON} aria-hidden="true" />}
                  onClick={() => askToFix(props.entry)}
                >
                  {t('devserver.fix')}
                </PillButton>
              </Show>
              <Show when={target().status === 'running' && previewUrl(target())}>
                <PillButton
                  size="xs"
                  variant="secondary"
                  leadingIcon={<Globe class={ICON} aria-hidden="true" />}
                  onClick={() => store.openPreview(target())}
                >
                  {t('devserver.preview')}
                </PillButton>
              </Show>
              <Show when={target().ptyId}>
                {(ptyId) => (
                  <PillButton
                    size="xs"
                    variant="secondary"
                    leadingIcon={<Terminal class={ICON} aria-hidden="true" />}
                    onClick={() => store.focusTerminal(ptyId())}
                  >
                    {t('devserver.terminal')}
                  </PillButton>
                )}
              </Show>
            </div>
          </Show>
        </div>
      </Collapse>
    </li>
  );
}

/** Stop all, for the drawer's header; only there while two or more servers are up. */
export function DevServersHeaderActions(): JSX.Element {
  const t = usePrimitiveTranslate();
  const { store, stopAll } = useDevServers();
  return (
    <Show when={store.entries().filter(({ target }) => isLive(target)).length > 1}>
      <PillButton size="xs" variant="ghost" onClick={stopAll}>
        {t('devserver.stopAll')}
      </PillButton>
    </Show>
  );
}

const READY = 'ready';
type Item = DevServerEntry | typeof READY;
const keyOf = (item: Item): string =>
  item === READY ? READY : serverKey(item.path, item.target.id);

/**
 * @feature DevServersDrawer
 * @invariants
 * - One list of the dev servers of every project: the ones that are up or crashed first, in the order they were started,
 *   then those ready to start. A server is never in it twice, so starting one moves its row up.
 * - A row is a name, a place and a state, with start (restart once it is up) and stop. A click opens its session,
 *   command, preview and terminal; one row is open at a time.
 * - Says that there are no servers only after every project was looked at, and says so when one could not be.
 * - A server that crashes opens its own row and says why.
 * @consumers `shellDevServers.tsx` (the `devservers` drawer)
 */
export function DevServersDrawer(): JSX.Element {
  const t = usePrimitiveTranslate();
  const { store, offers, folders, readFolders, drawerOpen } = useDevServers();
  const [openKey, setOpenKey] = createSignal<string | null>(null);
  const now = useClock(() => store.entries().some(({ target }) => target.status === 'running'));
  const flip = createFlipList({ spring: 'soft', enterFrom: 'none' });

  const items = createMemo((): readonly Item[] => {
    const all = store.entries();
    const active = all
      .filter(({ target }) => target.status !== 'idle')
      .toSorted((a, b) => (a.target.startedAt ?? 0) - (b.target.startedAt ?? 0));
    const idle = all.filter(({ path, target }) => target.status === 'idle' && offers(path));
    return idle.length > 0 ? [...active, READY, ...idle] : active;
  });

  const [looked, setLooked] = createSignal<'all' | 'some' | null>(null);
  let opened = false;
  const toRead = () => (drawerOpen() ? folders() : 'closed');
  // Looks again each time it opens, as its note promises.
  createEffect(toRead, (paths) => {
    const first = !opened;
    opened = paths !== 'closed';
    if (paths === 'closed') return undefined;
    if (paths === null) {
      setLooked('some');
      if (first) readFolders();
    }
    if (!paths) return undefined;
    let current = true;
    void Promise.allSettled(paths.map((path) => store.refresh(path))).then((reads) => {
      if (current) setLooked(reads.every((read) => read.status === 'fulfilled') ? 'all' : 'some');
    });
    return () => {
      current = false;
    };
  });

  let crashed: readonly string[] = [];
  createEffect(
    () =>
      items().flatMap((item) =>
        item !== READY && item.target.status === 'error' ? [keyOf(item)] : [],
      ),
    (keys) => {
      const fresh = keys.find((key) => !crashed.includes(key));
      crashed = keys;
      if (fresh) setOpenKey(fresh);
    },
  );

  return (
    <div class="ura-dev-drawer">
      <Show when={looked() && items().length === 0}>
        <EmptyState
          compact
          icon={<ComputerProgramming class="stroke-icon w-5 h-5" aria-hidden="true" />}
          title={t(looked() === 'all' ? 'devserver.empty.title' : 'devserver.unread.title')}
          description={t(looked() === 'all' ? 'devserver.empty.text' : 'devserver.unread.text')}
        />
      </Show>
      <Show when={looked() === 'some' && items().length > 0}>
        <p class="ura-dev-note" role="status">
          {t('devserver.unread.some')}
        </p>
      </Show>
      <ul class="ura-dev-rows" ref={flip}>
        <For each={items()} keyed={keyOf}>
          {(item) => (
            <Show
              when={item() !== READY && (item() as DevServerEntry)}
              fallback={
                <li class="ura-dev-heading" data-flip-item>
                  {t('devserver.ready')}
                </li>
              }
            >
              {(entry) => (
                <ServerRow
                  entry={entry()}
                  now={now()}
                  open={openKey() === keyOf(entry())}
                  onToggle={() =>
                    setOpenKey((prev) => (prev === keyOf(entry()) ? null : keyOf(entry())))
                  }
                />
              )}
            </Show>
          )}
        </For>
      </ul>
    </div>
  );
}
