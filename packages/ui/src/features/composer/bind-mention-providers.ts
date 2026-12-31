import {
  COMPOSER_HARNESS_TARGETS,
  type ComposerMentionKind,
  type ContextPreview,
  DEFAULT_SUBAGENT_PROFILES,
  encodeComposerRefArg,
  threadRef,
  threadSlug,
} from '@usagii/shared';
import type {
  MentionCandidate,
  MentionPrefix,
  MentionProviderRegistration,
  MentionProviderRegistry,
} from '../../registries/mentionRegistry';

/** Live data the composer already has; every source is optional. */
export interface ComposerMentionSources {
  readonly agents?: () => readonly { readonly id: string; readonly name: string }[];
  /** `detail` tells sessions with the same name apart, e.g. their project. */
  readonly threads?: () => readonly {
    readonly threadId: string;
    readonly title: string;
    readonly detail?: string;
  }[];
  /** Skills that are switched on. */
  readonly skills?: () => Promise<
    readonly { readonly name: string; readonly description?: string }[]
  >;
  /** Saved texts for `#name`, with their `{{variable}}` places. */
  readonly snippets?: () => Promise<
    readonly { readonly name: string; readonly description: string; readonly body: string }[]
  >;
  /** Best matches in the whole project, already ranked (`@file` / `@folder` suggestions). */
  readonly searchProject?: (kind: 'file' | 'folder', query: string) => Promise<readonly string[]>;
  readonly commits?: () => readonly { readonly oid: string; readonly subject: string }[];
  readonly branches?: () => readonly string[];
  /** Enables `@diff` / `@staged` (expanded by the engine against the thread's worktree). */
  readonly hasGitRepo?: () => boolean;
  /** Recent terminal scrollback; masked by the engine before dispatch. */
  readonly terminalOutput?: () => string;
  /** Asks the engine what a reference (or this text) would send, for the chip's preview. */
  readonly readContext?: (
    ref: string,
    kind: ComposerMentionKind,
    content?: string,
  ) => Promise<ContextPreview | null>;
}

const TERMINAL_TAIL_CHARS = 8_000;

/**
 * Last {@link TERMINAL_TAIL_CHARS} of `raw`, starting on a whole line. A cut inside a line could drop
 * a credential's label (`token=`) and leave its value unrecognisable to the engine's masker, so a
 * truncated tail drops its partial first line; a tail with no newline at all is omitted.
 */
export function terminalTail(raw: string): string {
  if (raw.length <= TERMINAL_TAIL_CHARS) return raw;
  const tail = raw.slice(-TERMINAL_TAIL_CHARS);
  // A cut that lands exactly on a line start keeps that line.
  if (raw.charAt(raw.length - TERMINAL_TAIL_CHARS - 1) === '\n') return tail;
  const newline = tail.indexOf('\n');
  return newline >= 0 ? tail.slice(newline + 1) : '';
}

function rank<T>(items: readonly T[], query: string, textOf: (item: T) => string, limit = 50): T[] {
  const q = query.toLowerCase();
  return items.filter((item) => !q || textOf(item).toLowerCase().includes(q)).slice(0, limit);
}

/** An item people know by its name; what goes into the message is `ref`. */
interface NamedItem {
  readonly name: string;
  readonly ref: string;
  /** Another way to type it. */
  readonly keyword?: string | undefined;
  readonly detail?: string | undefined;
}

/** Items found by name: directly after the prefix (`$tdd`), or after a scope (`@agent:explore`). */
function byName(input: {
  readonly prefix: MentionPrefix;
  readonly kind: ComposerMentionKind;
  readonly label: string;
  readonly scope?: string;
  readonly direct?: 'typed';
  readonly items: () => readonly NamedItem[] | Promise<readonly NamedItem[]>;
}): MentionProviderRegistration {
  const { prefix, kind, label, scope, direct } = input;
  return {
    prefix,
    kind,
    mode: scope ? 'scoped' : 'named',
    label,
    ...(scope ? { scope } : {}),
    ...(direct ? { direct } : {}),
    search: async (query) =>
      rank(await input.items(), query, (item) => `${item.name}\n${item.keyword ?? ''}`).map(
        ({ name, ref, keyword, detail }): MentionCandidate => ({
          id: `${kind}:${ref}`,
          prefix,
          kind,
          ref,
          label: name,
          ...(keyword ? { keyword } : {}),
          ...(detail ? { detail } : {}),
        }),
      ),
  };
}

/** Scoped (`@kind:<arg>`) provider; without `find`, the typed argument is offered as a literal row. */
function scoped(input: {
  readonly kind: ComposerMentionKind;
  readonly label: string;
  readonly direct?: 'always';
  readonly items?: () => readonly {
    readonly value: string;
    /** Shown instead of `value`, which then becomes the detail. */
    readonly name?: string;
  }[];
  /** Ranked matches from elsewhere, used instead of filtering `items`. */
  readonly find?: (query: string) => Promise<readonly string[]>;
  /** Checked live; when false the kind shows as unavailable and its scope lists nothing. */
  readonly available?: () => boolean;
}): MentionProviderRegistration {
  const { kind } = input;
  const row = (value: string, name?: string): MentionCandidate => ({
    id: `@${kind}:${value}`,
    prefix: '@',
    kind,
    // Percent-escaped, so a path with spaces or a trailing dot is read back whole.
    ref: `@${kind}:${encodeComposerRefArg(value)}`,
    label: name || value,
    ...(name ? { detail: value } : {}),
  });
  return {
    prefix: '@',
    kind,
    mode: 'scoped',
    label: input.label,
    ...(input.direct ? { direct: input.direct } : {}),
    ...(input.available ? { available: input.available } : {}),
    search: async (query) => {
      const literal = query.trim();
      if (input.find) return (await input.find(literal)).map((value) => row(value));
      const found = rank(input.items?.() ?? [], query, (i) => `${i.value}\n${i.name ?? ''}`);
      const typed = literal && !/\s/.test(literal) && !found.some((i) => i.value === literal);
      return [
        ...found.map((i) => row(i.value, i.name)),
        ...(typed ? [{ ...row(literal), literal: true }] : []),
      ];
    },
  };
}

const previewOf = ({ secrets, text, truncated }: ContextPreview) => ({
  secretWarnings: secrets,
  preview: { text, truncated },
});

function single(
  kind: ComposerMentionKind,
  label: string,
  available: () => boolean = () => true,
): MentionProviderRegistration {
  return {
    prefix: '@',
    kind,
    mode: 'single',
    label,
    search: () => [
      {
        id: `@${kind}`,
        prefix: '@',
        kind,
        ref: `@${kind}`,
        label: kind,
        detail: label,
        ...(available() ? {} : { disabled: true }),
      },
    ],
  };
}

/** Kinds of context the grammar has a name for and nothing provides yet. They show as unavailable. */
const never = (): boolean => false;
const NOT_CONNECTED: readonly MentionProviderRegistration[] = [
  single('errors', 'Errors', never),
  single('runtime', 'Running app', never),
  single('browser', 'Browser page', never),
  scoped({ kind: 'project', label: 'Projects', available: never }),
  scoped({ kind: 'docs', label: 'Docs', available: never }),
  scoped({ kind: 'mcp', label: 'MCP resources', available: never }),
];

/** `$skill`: the skills that are switched on. */
function skillProvider(skills: NonNullable<ComposerMentionSources['skills']>) {
  return byName({
    prefix: '$',
    kind: 'skill',
    label: 'Skills',
    items: async () =>
      (await skills()).map(({ name, description }) => ({
        name,
        ref: `$${name}`,
        detail: description,
      })),
  });
}

/** `#snippet`: picking one puts its text into the message instead of a chip, so it resolves to that text. */
function snippetProvider(
  snippets: NonNullable<ComposerMentionSources['snippets']>,
): MentionProviderRegistration {
  return {
    ...byName({
      prefix: '#',
      kind: 'snippet',
      label: 'Snippets',
      items: async () =>
        (await snippets()).map(({ name, description }) => ({
          name,
          ref: `#${name}`,
          detail: description,
        })),
    }),
    resolve: async (ref) => {
      const found = (await snippets()).find(({ name }) => `#${name}` === ref);
      return found ? { id: ref, ref, label: found.name, content: found.body, tokenCount: 0 } : null;
    },
  };
}

function terminalProvider(
  output: () => string,
  readContext: ComposerMentionSources['readContext'],
): MentionProviderRegistration {
  return {
    ...single('terminal', 'Terminal output'),
    resolve: async (ref) => {
      const content = terminalTail(output());
      if (!content.trim()) return null;
      // Raw tail: the engine re-masks `@terminal` content with `{{API_KEY_<hash>}}` on send.
      // Until it has masked the preview, there is none, so the raw text is never shown.
      const read = await readContext?.(ref, 'terminal', content).catch(() => null);
      return {
        id: ref,
        ref,
        label: 'Terminal output',
        content,
        tokenCount: read?.tokens ?? 0,
        ...(read ? previewOf(read) : { preview: { text: '', truncated: false } }),
      };
    },
  };
}

/**
 * Binds the composer's built-in trigger providers into `registry`: under `@` project files (also without a
 * scope) and folders, symbols, git changes, the terminal, subagents and execution targets (`@agent:`) and sessions
 * (`@thread:`, by title; the engine adds a `< 400`-token `HandoffCompiler` slice); `$` skills; `#` snippets. Pills
 * carry refs; the engine resolves, token-counts and secret-masks on send, and with `readContext` also right after a
 * pick, only to show it. Returns one disposer for everything registered.
 */
export function bindComposerMentionProviders(
  registry: MentionProviderRegistry,
  sources: ComposerMentionSources,
): () => void {
  const { threads, skills, snippets, searchProject, commits, branches, terminalOutput } = sources;
  const { readContext } = sources;
  // Checked live (git status loads after binding); rows render disabled outside a repo.
  const hasGitRepo = (): boolean => sources.hasGitRepo?.() ?? true;
  // A search that fails leaves out its own rows, not those of every other kind under `@`.
  const find = (kind: 'file' | 'folder') => async (query: string) =>
    (await searchProject?.(kind, query).catch(() => [])) ?? [];
  const regs: MentionProviderRegistration[] = [
    scoped({ kind: 'file', label: 'Files', direct: 'always', find: find('file') }),
    scoped({ kind: 'folder', label: 'Folders', find: find('folder') }),
    scoped({ kind: 'symbol', label: 'Symbols' }),
    single('diff', 'Unstaged changes', hasGitRepo),
    single('staged', 'Staged changes', hasGitRepo),
    ...(commits
      ? [
          scoped({
            kind: 'commit',
            label: 'Commits',
            items: () => commits().map((c) => ({ value: c.oid.slice(0, 12), name: c.subject })),
          }),
        ]
      : []),
    ...(branches || sources.hasGitRepo
      ? [
          // Without a branch list the typed name is still offered as a literal row (engine-resolved).
          scoped({
            kind: 'branch',
            label: 'Branches',
            items: () => (branches?.() ?? []).map((value) => ({ value })),
            available: hasGitRepo,
          }),
        ]
      : []),
    ...(terminalOutput ? [terminalProvider(terminalOutput, readContext)] : []),
    byName({
      prefix: '@',
      kind: 'agent',
      scope: 'agent',
      direct: 'typed',
      label: 'Agents',
      items: () =>
        (sources.agents?.() ?? DEFAULT_SUBAGENT_PROFILES).map(({ id, name }) => ({
          name,
          keyword: id,
          ref: `@agent:${id}`,
        })),
    }),
    byName({
      prefix: '@',
      kind: 'harness',
      scope: 'agent',
      direct: 'typed',
      label: 'Execution targets',
      items: () =>
        COMPOSER_HARNESS_TARGETS.map(({ name, detail }) => ({
          name,
          detail,
          ref: `@agent:${name}`,
        })),
    }),
    ...(threads
      ? [
          byName({
            prefix: '@',
            kind: 'thread',
            scope: 'thread',
            label: 'Sessions',
            items: () =>
              threads().map(({ threadId, title, detail }) => ({
                name: title,
                // Typed text has no spaces, so `@thread:auth-refactor` finds "Auth refactor" too.
                keyword: threadSlug(title),
                detail,
                // The stable id, not the title: equal titles must not resolve to the wrong session.
                ref: threadRef(threadId),
              })),
          }),
        ]
      : []),
    ...NOT_CONNECTED,
    ...(skills ? [skillProvider(skills)] : []),
    ...(snippets ? [snippetProvider(snippets)] : []),
  ];
  const disposers = regs.map((reg) => {
    const { kind } = reg;
    // Agents and execution targets send no text to show.
    if (!readContext || reg.resolve || kind === 'agent' || kind === 'harness') {
      return registry.register(reg);
    }
    return registry.register({
      ...reg,
      resolve: async (ref) => {
        const read = await readContext(ref, kind as ComposerMentionKind);
        // No `content`: the message sends the reference, and the agent gets what it says then.
        return read && { id: ref, ref, label: ref, tokenCount: read.tokens, ...previewOf(read) };
      },
    });
  });
  return () => {
    for (const dispose of disposers) dispose();
  };
}
