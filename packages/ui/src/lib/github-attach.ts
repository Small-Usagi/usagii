import {
  type AppEventData,
  type ChatPlace,
  decodeComposerRefArg,
  GITHUB_EXTRAS,
  type GithubExtra,
  type GithubItem,
  type GithubKind,
  parseUserTurnEnvelope,
} from '@usagii/shared';
import type { AppRpc } from './app-rpc';
import type { MentionDraftPart } from './ordered-draft';
import { createSyncedSignal } from './sync-signal';

/** Longer than the engine's own limits, so its answer about a slow GitHub comes first. */
const ANSWER_TIMEOUT_MS = 70_000;

export type GithubFound = AppEventData<'github.found'>;
export type GithubRead = AppEventData<'github.read'>;
/** A chip for the draft, with the item's text already in it. */
export type GithubMention = Omit<MentionDraftPart, 'id' | 'kind'>;

export interface GithubAttachRequest {
  /** The chat whose repository is searched; without it the open one. */
  readonly chat?: ChatPlace;
  /** The kind listed first. */
  readonly first: GithubKind;
  readonly onAttach: (mentions: readonly GithubMention[]) => void;
}

/**
 * @primitive githubAttachRequest
 * @invariants `null` while the window is closed. A composer opens it with `openGithubAttach`; `AppShell` shows it
 * through the modal registry, so a composer needs no window of its own.
 * @consumers `<Composer />`, `<SideChatPane />`, `AppShell.tsx`
 */
const [githubAttachRequest, setGithubAttachRequest] =
  createSyncedSignal<GithubAttachRequest | null>(null);

export { githubAttachRequest };
export const openGithubAttach = (request: GithubAttachRequest): void => {
  setGithubAttachRequest(() => request);
};
export const closeGithubAttach = (): void => {
  setGithubAttachRequest(null);
};

/**
 * @primitive createGithubClient
 * @invariants
 * - Turns the engine's answers by event (`github.found`, `github.read`) into promises, matched by id.
 * - Never rejects: no engine and no answer in time are the outcome `unreachable`.
 * - `dispose` drops what is still open; those promises never settle.
 * @consumers `<GithubAttachWindow />`, `<GithubChipMenu />`
 */
export function createGithubClient(rpc: AppRpc) {
  const prefix = crypto.randomUUID().slice(0, 8);
  let seq = 0;
  const waiting = new Map<string, (data: never) => void>();
  const settle = (data: GithubFound | GithubRead): void => {
    waiting.get(data.id)?.(data as never);
  };
  const off = [rpc.on('github.found', settle), rpc.on('github.read', settle)];

  const ask = <T extends GithubFound | GithubRead>(
    failed: (id: string) => T,
    call: (id: string) => Promise<unknown>,
  ): Promise<T> => {
    seq += 1;
    const id = `${prefix}-${seq}`;
    return new Promise<T>((resolve) => {
      const done = (data: T): void => {
        clearTimeout(timer);
        waiting.delete(id);
        resolve(data);
      };
      const timer = setTimeout(() => done(failed(id)), ANSWER_TIMEOUT_MS);
      waiting.set(id, done);
      call(id).catch(() => {
        if (waiting.has(id)) done(failed(id));
      });
    });
  };

  return {
    find: (chat: ChatPlace, query: string): Promise<GithubFound> =>
      ask(
        (id) => ({ id, outcome: 'unreachable', repo: null, items: [] }),
        (id) => rpc.call('github.find', { id, chat, query: query.slice(0, 1024) }),
      ),
    read: (
      item: Pick<GithubItem, 'repo' | 'kind' | 'number'>,
      include: readonly GithubExtra[],
    ): Promise<GithubRead> =>
      ask(
        (id) => ({ id, outcome: 'unreachable', content: '', tokens: 0, masked: 0, available: [] }),
        (id) =>
          rpc.call('github.read', {
            id,
            repo: item.repo,
            kind: item.kind,
            number: item.number,
            include: [...include],
          }),
      ),
    dispose: (): void => {
      for (const stop of off) stop();
      waiting.clear();
    },
  };
}
export type GithubClient = ReturnType<typeof createGithubClient>;

export const githubKey = (item: Pick<GithubItem, 'repo' | 'number'>): string =>
  `${item.repo}#${item.number}`.toLowerCase();

/** `!pr:12` in the chat's own repository, `!pr:acme/app/12` elsewhere. */
export function githubRef(item: GithubItem, ownRepo: string | null): string {
  const own = item.repo.toLowerCase() === ownRepo?.toLowerCase();
  return `!${item.kind}:${own ? '' : `${item.repo}/`}${item.number}`;
}

/** `#12` or `acme/app#12`, from the part of a ref after the colon. */
export function githubRefLabel(target: string): string {
  const path = decodeComposerRefArg(target);
  const cut = path.lastIndexOf('/');
  return `${path.slice(0, Math.max(0, cut))}#${path.slice(cut + 1)}`;
}

/** Titles of the pull requests and issues that went along with a message, by their reference. */
export function githubLabels(prompt: string): ReadonlyMap<string, string> {
  return new Map(
    parseUserTurnEnvelope(prompt)
      .refs.filter((ref) => ref.kind === 'pr' || ref.kind === 'issue')
      .map((ref) => [
        ref.ref,
        ref.label ?? githubRefLabel(ref.ref.slice(ref.ref.indexOf(':') + 1)),
      ]),
  );
}

/** The words of a message, with the title of each attached pull request or issue instead of its reference. */
export function promptWithTitles(prompt: string): string {
  const titles = githubLabels(prompt);
  return parseUserTurnEnvelope(prompt).prompt.replace(
    /(?<!\S)!(?:pr|issue):(?:[\w.-]+\/){0,2}\d+/g,
    (ref) => titles.get(ref) ?? ref,
  );
}

export function githubMention(
  item: GithubItem,
  read: GithubRead,
  ownRepo: string | null,
): GithubMention {
  return {
    prefix: '!',
    mentionKind: item.kind,
    ref: githubRef(item, ownRepo),
    label: `#${item.number} ${item.title}`.slice(0, 256),
    tokenCount: read.tokens,
    secretWarnings: read.masked,
    content: read.content,
    github: {
      repo: item.repo,
      kind: item.kind,
      number: item.number,
      include: read.available,
      available: read.available,
    },
  };
}

export { GITHUB_EXTRAS };

/** `12k`, or `null` below one thousand. */
export const tokensInThousands = (tokens: number): string | null =>
  tokens < 1000 ? null : `${Math.round(tokens / 1000)}k`;

const STEPS = [
  ['year', 31_536_000],
  ['month', 2_592_000],
  ['week', 604_800],
  ['day', 86_400],
  ['hour', 3600],
  ['minute', 60],
] as const;

/** `2 hours ago`, in the app's language. */
export function timeAgo(iso: string, locale: string | undefined, now = Date.now()): string {
  const seconds = Math.min(0, (Date.parse(iso) - now) / 1000);
  if (Number.isNaN(seconds)) return '';
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  for (const [unit, size] of STEPS) {
    if (-seconds >= size) return format.format(Math.round(seconds / size), unit);
  }
  return format.format(0, 'second');
}
