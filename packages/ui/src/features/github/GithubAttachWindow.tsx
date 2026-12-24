import type { JSX } from '@solidjs/web';
import type { ChatPlace, GithubItem, GithubKind } from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { useAppRpc } from '../../lib/app-rpc';
import { createCopyFeedback } from '../../lib/copy-feedback';
import {
  createGithubClient,
  GITHUB_EXTRAS,
  type GithubFound,
  type GithubMention,
  type GithubRead,
  githubKey,
  githubMention,
  timeAgo,
  tokensInThousands,
} from '../../lib/github-attach';
import {
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandRoot,
} from '../../primitives/command';
import { PillButton } from '../../primitives/controls/PillButton';
import { UnstyledButton } from '../../primitives/controls/UnstyledButton';
import { Check, Copy, GitMerge, GitPullRequest, IssueDot, X } from '../../primitives/icon';

const SEARCH_DELAY_MS = 250;
/** Together more than a message can hold: sending cuts the longest. */
const ROOM_CHARS = 120_000;
const PROGRAM_PAGE = 'https://cli.github.com';

export interface GithubAttachWindowProps {
  readonly chat: ChatPlace;
  readonly first: GithubKind;
  readonly onAttach: (mentions: readonly GithubMention[]) => void;
  readonly onClose: () => void;
  readonly openUrl: (url: string) => void;
}

interface Pick {
  readonly item: GithubItem;
  /** `null` while its text is loading. */
  readonly read: GithubRead | null;
}
interface Group {
  readonly id: 'pr' | 'issue' | 'closed';
  readonly items: readonly GithubItem[];
}
type SignIn = { readonly state: 'off' | 'waiting' | 'failed'; readonly code: string | null };

const isLink = (text: string): boolean => /github\.com\/|^[\w-]+\/[\w.-]+#\d/i.test(text);

/** Your branch first, then as GitHub ordered them; what is closed goes last. */
function groupItems(items: readonly GithubItem[], first: GithubKind): Group[] {
  const open = (kind: GithubKind): GithubItem[] =>
    items
      .filter((item) => item.kind === kind && item.state === 'open')
      .sort((a, b) => Number(b.yourBranch) - Number(a.yourBranch));
  const kinds: GithubKind[] = first === 'issue' ? ['issue', 'pr'] : ['pr', 'issue'];
  return [
    ...kinds.map((kind) => ({ id: kind, items: open(kind) })),
    { id: 'closed' as const, items: items.filter((item) => item.state !== 'open') },
  ].filter((group) => group.items.length > 0);
}

function KindIcon(props: { readonly item: GithubItem }): JSX.Element {
  return (
    <span class="ura-gh-icon" data-state={props.item.state} aria-hidden="true">
      <Show when={props.item.kind === 'pr'} fallback={<IssueDot class="w-4 h-4" />}>
        <Show when={props.item.state === 'merged'} fallback={<GitPullRequest class="w-4 h-4" />}>
          <GitMerge class="w-4 h-4" />
        </Show>
      </Show>
    </span>
  );
}

/**
 * @feature GithubAttachWindow (`github-attach` in the shell's `ModalRegistry`)
 * @invariants
 * - One field and one list. Typing filters the open items at once and asks GitHub shortly after, closed ones
 *   included; a pasted link or a number finds exactly that item, from any repository.
 * - Up and Down move, Enter picks and clears the field, Backspace in an empty field drops the last pick.
 * - A pick loads its text right away, so the footer shows its real size and Attach hands over finished chips.
 *   Attach pressed before that waits for the rest.
 * - Signed out, no `gh`, no connection and a project that is not on GitHub each say what to do next. Signing in
 *   runs in GitHub's own program; the window only shows its one-time code. Closing the window ends a sign-in.
 * @consumers `AppShell.tsx`, `packages/ui/test/github-attach.test.tsx`
 */
export function GithubAttachWindow(props: GithubAttachWindowProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const rpc = useAppRpc();
  const client = createGithubClient(rpc);
  const copy = createCopyFeedback();
  const chat = untrack(() => props.chat);
  const first = untrack(() => props.first);

  const [query, setQuery] = createSignal('');
  /** The open items, and the answer to the last search. */
  const [open, setOpen] = createSignal<GithubFound | null>(null);
  const [found, setFound] = createSignal<{ query: string; result: GithubFound } | null>(null);
  const [picks, setPicks] = createSignal<readonly Pick[]>([]);
  const [attaching, setAttaching] = createSignal(false);
  const [signIn, setSignIn] = createSignal<SignIn>({ state: 'off', code: null });
  let field: HTMLInputElement | undefined;

  const words = (): string => query().trim();
  const answer = (): GithubFound | null => {
    const last = found();
    return last && last.query === words() ? last.result : null;
  };

  const loadOpen = (): void => {
    setOpen(null);
    setFound(null);
    void client.find(chat, '').then(setOpen);
  };
  void client.find(chat, '').then(setOpen);

  createEffect(words, (text) => {
    if (!text) return undefined;
    const timer = setTimeout(() => {
      void client.find(chat, text).then((result) => setFound({ query: text, result }));
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  });

  const stopEvents = rpc.on('github.signIn', ({ state, code }) => {
    if (signIn().state !== 'waiting') return;
    if (state === 'done') {
      setSignIn({ state: 'off', code: null });
      loadOpen();
    } else {
      setSignIn({ state: state === 'code' ? 'waiting' : 'failed', code });
    }
  });
  const startSignIn = (): void => {
    setSignIn({ state: 'waiting', code: null });
    rpc.call('github.signIn').catch(() => setSignIn({ state: 'failed', code: null }));
  };
  const stopSignIn = (): void => {
    void rpc.call('github.stopSignIn').catch(() => undefined);
  };
  onCleanup(() => {
    stopEvents();
    client.dispose();
    if (untrack(signIn).state === 'waiting') stopSignIn();
  });

  /** What stands in the way of any answer, whatever was typed. */
  const problem = (): 'signed_out' | 'no_program' | 'unreachable' | null => {
    const outcome = (answer() ?? open())?.outcome;
    return outcome === 'signed_out' || outcome === 'no_program' || outcome === 'unreachable'
      ? outcome
      : null;
  };

  const rows = createMemo((previous: { gen: number; groups: Group[] } | undefined) => {
    const text = words().toLowerCase();
    const listed = open()?.items ?? [];
    const matching = !text
      ? listed
      : listed.filter((item) =>
          `#${item.number} ${item.title} ${item.author}`.toLowerCase().includes(text),
        );
    const more = text ? (answer()?.items ?? []) : [];
    const known = new Set(more.map(githubKey));
    const all = [...more, ...matching.filter((item) => !known.has(githubKey(item)))];
    // A new list gets new row ids, so the arrow keys follow the order on screen.
    return { gen: (previous?.gen ?? 0) + 1, groups: groupItems(all, first) };
  });
  const waiting = (): boolean => (words() ? answer() === null : open() === null);

  const isPicked = (item: GithubItem): boolean =>
    picks().some((pick) => githubKey(pick.item) === githubKey(item));
  const drop = (item: GithubItem): void => {
    setPicks((all) => all.filter((pick) => githubKey(pick.item) !== githubKey(item)));
  };
  const failedPick = (): Pick | undefined =>
    picks().find((pick) => pick.read && pick.read.outcome !== 'ok');
  const loading = (): boolean => picks().some((pick) => pick.read === null);
  const tokens = (): number => picks().reduce((sum, pick) => sum + (pick.read?.tokens ?? 0), 0);
  const tooLong = (): boolean =>
    picks().reduce((sum, pick) => sum + (pick.read?.content.length ?? 0), 0) > ROOM_CHARS;

  const attach = (): void => {
    const chosen = untrack(picks);
    if (chosen.length === 0) return;
    if (chosen.some((pick) => pick.read === null)) {
      setAttaching(true);
      return;
    }
    if (chosen.some((pick) => pick.read?.outcome !== 'ok')) {
      setAttaching(false);
      return;
    }
    const own = untrack(open)?.repo ?? untrack(found)?.result.repo ?? null;
    props.onAttach(chosen.map((pick) => githubMention(pick.item, pick.read as GithubRead, own)));
    props.onClose();
  };
  const toggle = (item: GithubItem): void => {
    if (isPicked(item)) {
      drop(item);
    } else {
      setPicks((all) => [...all, { item, read: null }]);
      void client.read(item, GITHUB_EXTRAS).then((read) => {
        const key = githubKey(item);
        const settled = untrack(picks).map((pick) =>
          githubKey(pick.item) === key ? { ...pick, read } : pick,
        );
        setPicks(settled);
        if (untrack(attaching)) queueMicrotask(attach);
      });
    }
    setQuery('');
    field?.focus();
  };

  const status = (item: GithubItem): string => {
    if (item.state !== 'open') return t(`github.state.${item.state}`);
    if (!item.checks) return '';
    return item.checks.state === 'failed'
      ? t('github.checks.failed', { count: Math.max(1, item.checks.failed) })
      : t(`github.checks.${item.checks.state}`);
  };

  const row = (item: GithubItem): JSX.Element => (
    <CommandItem
      id={`${rows().gen}:${githubKey(item)}`}
      value={item.title}
      checked={isPicked(item)}
      onSelect={() => toggle(item)}
    >
      <KindIcon item={item} />
      <span class="ura-gh-text">
        <span class="ura-gh-title">{item.title}</span>
        <span class="ura-gh-meta">
          {t('github.by', {
            number: item.number,
            author: item.author,
            time: timeAgo(item.updatedAt, document.documentElement.lang || undefined),
          })}
          <Show when={item.draft}>{` · ${t('github.draft')}`}</Show>
        </span>
      </span>
      <Show when={item.yourBranch}>
        <span class="ura-gh-branch">{t('github.yourBranch')}</span>
      </Show>
      <Show when={status(item)}>
        <span class="ura-gh-status" data-check={item.checks?.state}>
          {status(item)}
        </span>
      </Show>
      <span class="ura-gh-tick" aria-hidden="true">
        <Show when={isPicked(item)}>
          <Check class="w-4 h-4" />
        </Show>
      </span>
    </CommandItem>
  );

  const chips = (): JSX.Element => (
    <For each={picks()}>
      {(pick) => (
        <span
          class="ura-chat-ref-chip ura-gh-chip"
          data-failed={pick.read && pick.read.outcome !== 'ok' ? 'true' : undefined}
          title={pick.item.title}
        >
          <KindIcon item={pick.item} />
          <span class="truncate">{`#${pick.item.number} ${pick.item.title}`}</span>
          <UnstyledButton
            variant="ref-chip-remove"
            aria-label={t('github.remove', { number: pick.item.number })}
            onClick={() => {
              drop(pick.item);
              field?.focus();
            }}
          >
            <X class="w-3 h-3" aria-hidden="true" />
          </UnstyledButton>
        </span>
      )}
    </For>
  );

  const note = (): string => {
    const text = words();
    if (waiting()) return text ? t('github.searching') : '';
    if ((answer() ?? open())?.outcome === 'no_repo') return t('github.noRepo');
    if (!text) return t('github.nothingOpen');
    return isLink(text) ? t('github.linkNotFound') : t('github.noMatch');
  };

  const summary = (): JSX.Element => {
    const failed = failedPick();
    if (failed) return t('github.readFailed', { number: failed.item.number });
    const count = picks().length;
    if (loading()) return t('github.reading', { count });
    if (tooLong()) return t('github.tooLong', { count });
    const size = tokensInThousands(tokens());
    return size
      ? t('github.selected', { count, tokens: size })
      : t('github.selectedSmall', { count });
  };

  const heading = (): string =>
    signIn().state !== 'off' && problem() === 'signed_out'
      ? t(`github.signIn.${signIn().state === 'failed' ? 'failed' : 'waiting'}.title`)
      : t(`github.problem.${problem() ?? 'unreachable'}.title`);
  const explanation = (): string =>
    signIn().state !== 'off' && problem() === 'signed_out'
      ? t(`github.signIn.${signIn().state === 'failed' ? 'failed' : 'waiting'}.text`)
      : t(`github.problem.${problem() ?? 'unreachable'}.text`);

  // The field is gone here: Enter should do the helpful thing, which is the last button.
  let actions: HTMLDivElement | undefined;
  createEffect(
    () => (problem() ? signIn().state : null),
    (state) => {
      if (state === null) return undefined;
      const frame = requestAnimationFrame(() =>
        Array.from(actions?.querySelectorAll('button') ?? [])
          .at(-1)
          ?.focus(),
      );
      return () => cancelAnimationFrame(frame);
    },
  );

  return (
    <div class="ura-gh">
      <Show
        when={!problem()}
        fallback={
          <div class="ura-gh-problem">
            <h2 class="ura-gh-problem-title">{heading()}</h2>
            <p class="ura-gh-problem-text" role="status">
              {explanation()}
            </p>
            <Show when={problem() === 'signed_out' && signIn().code}>
              {(code) => (
                <div class="ura-gh-code">
                  <code>{code()}</code>
                  <PillButton
                    variant="secondary"
                    leadingIcon={<Copy class="w-3.5 h-3.5" aria-hidden="true" />}
                    onClick={() => void copy.copy('code', code())}
                  >
                    {copy.copiedKey() === 'code'
                      ? t('github.signIn.copied')
                      : t('github.signIn.copy')}
                  </PillButton>
                </div>
              )}
            </Show>
            <div
              class="ura-gh-problem-actions"
              ref={(el) => {
                actions = el;
              }}
            >
              <PillButton variant="ghost" onClick={() => props.onClose()}>
                {t('github.cancel')}
              </PillButton>
              <Show when={problem() === 'signed_out' && signIn().state !== 'waiting'}>
                <PillButton variant="primary" onClick={startSignIn}>
                  {t('github.signIn.start')}
                </PillButton>
              </Show>
              <Show when={problem() === 'no_program'}>
                <PillButton variant="secondary" onClick={() => props.openUrl(PROGRAM_PAGE)}>
                  {t('github.getProgram')}
                </PillButton>
              </Show>
              <Show when={problem() !== 'signed_out'}>
                <PillButton variant="primary" onClick={loadOpen}>
                  {t('github.tryAgain')}
                </PillButton>
              </Show>
            </div>
          </div>
        }
      >
        <CommandRoot
          label={t('github.title')}
          filter={false}
          search={query()}
          onSearchChange={setQuery}
          onEscape={() => props.onClose()}
        >
          <CommandInput
            autoFocus
            before={chips()}
            inputRef={(el) => {
              field = el;
            }}
            placeholder={picks().length > 0 ? t('github.addAnother') : t('github.placeholder')}
            onKeyDown={(event) => {
              if (event.key !== 'Backspace' || query() !== '' || event.isComposing) return;
              const last = picks().at(-1);
              if (!last) return;
              event.preventDefault();
              drop(last.item);
            }}
          />
          <CommandList ariaLabel={t('github.title')}>
            <For each={rows().groups}>
              {(group) => (
                <CommandGroup heading={t(`github.group.${group.id}`)}>
                  <For each={group.items}>{row}</For>
                </CommandGroup>
              )}
            </For>
            <Show when={!words() && open() === null}>
              <div class="ura-gh-skeleton" aria-hidden="true">
                <For each={[1, 2, 3, 4, 5, 6]}>
                  {() => (
                    <div>
                      <span />
                      <span />
                    </div>
                  )}
                </For>
              </div>
            </Show>
            <div class="ura-gh-note" role="status">
              <Show when={!words() && open() === null}>
                <span class="sr-only">{t('github.searching')}</span>
              </Show>
              <Show when={rows().groups.length === 0}>{note()}</Show>
            </div>
          </CommandList>
          <div class="ura-gh-foot">
            <div
              class="ura-gh-summary"
              data-failed={failedPick() ? 'true' : undefined}
              role="status"
            >
              <Show
                when={picks().length > 0}
                fallback={
                  <span class="ura-palette-hint" aria-hidden="true">
                    <kbd class="ura-command-kbd">↑</kbd>
                    <kbd class="ura-command-kbd">↓</kbd>
                    {t('github.hint.move')}
                    <kbd class="ura-command-kbd">Enter</kbd>
                    {t('github.hint.select')}
                  </span>
                }
              >
                {summary()}
              </Show>
            </div>
            <PillButton variant="ghost" onClick={() => props.onClose()}>
              {t('github.cancel')}
            </PillButton>
            <PillButton
              variant="primary"
              disabled={picks().length === 0 || failedPick() !== undefined}
              loading={attaching() && loading()}
              loadingLabel={t('github.attach')}
              onClick={attach}
            >
              {t('github.attach')}
            </PillButton>
          </div>
        </CommandRoot>
      </Show>
    </div>
  );
}
