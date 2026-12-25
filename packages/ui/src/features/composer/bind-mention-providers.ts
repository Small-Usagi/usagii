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
  readonly projects?: () => readonly { readonly name: string; readonly rootPath?: string }[];
  /** Best matches in the whole project, already ranked (`!file` / `!folder` suggestions). */
  readonly searchProject?: (kind: 'file' | 'folder', query: string) => Promise<readonly string[]>;
  readonly commits?: () => readonly { readonly oid: string; readonly subject: string }[];
  readonly branches?: () => readonly string[];
  /** Enables `!diff` / `!staged` (expanded by the engine against the thread's worktree). */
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

function named<T>(input: {
  readonly prefix: MentionPrefix;
  readonly kind: string;
  readonly label: string;
  readonly items: () => readonly T[] | Promise<readonly T[]>;
  /** The name people know the item by; it is what the menu and the tag show. */
  readonly nameOf: (item: T) => string;
  /** Another way to type it (default: only the name). */
  readonly keywordOf?: (item: T) => string;
  readonly detailOf?: (item: T) => string | undefined;
  /** Canonical ref of a picked item (default `<prefix><name>`), e.g. `#thread:<id>`. */
  readonly refOf?: (item: T) => string;
  /** Listed but not pickable (the engine cannot resolve this kind yet). */
  readonly disabled?: boolean;
}): MentionProviderRegistration {
  return {
    prefix: input.prefix,
    kind: input.kind,
    mode: 'named',
    label: input.label,
    search: async (query) => {
      const textOf = (item: T): string => `${input.nameOf(item)}\n${input.keywordOf?.(item) ?? ''}`;
      const rows = rank(await input.items(), query, textOf).map((item): MentionCandidate => {
        const name = input.nameOf(item);
        const keyword = input.keywordOf?.(item);
        const detail = input.detailOf?.(item);
        const ref = input.refOf?.(item) ?? `${input.prefix}${name}`;
        return {
          id: `${input.prefix}${input.kind}:${ref}`,
          prefix: input.prefix,
          kind: input.kind,
          ref,
          label: name,
          ...(keyword ? { keyword } : {}),
          ...(detail ? { detail } : {}),
          ...(input.disabled ? { disabled: true } : {}),
        };
      });
      return rows;
    },
  };
}

/** Scoped (`!kind:<arg>`) provider; without `find`, the typed argument is offered as a literal row. */
function scoped(input: {
  readonly kind: string;
  readonly label: string;
  readonly items?: () => readonly {
    readonly value: string;
    /** Shown instead of `value`, which then becomes the detail. */
    readonly name?: string;
  }[];
  /** Ranked matches from elsewhere, used instead of filtering `items`. */
  readonly find?: (query: string) => Promise<readonly string[]>;
  /** Checked live; when false every row, the typed literal included, renders disabled. */
  readonly available?: () => boolean;
}): MentionProviderRegistration {
  return {
    prefix: '!',
    kind: input.kind,
    mode: 'scoped',
    label: input.label,
    search: async (query) => {
      const disabled = input.available ? !input.available() : false;
      const found: readonly { readonly value: string; readonly name?: string }[] = input.find
        ? (await input.find(query.trim())).map((value) => ({ value }))
        : rank(input.items?.() ?? [], query, (i) => `${i.value}\n${i.name ?? ''}`);
      const rows = found.map(
        (i): MentionCandidate => ({
          id: `!${input.kind}:${i.value}`,
          prefix: '!',
          kind: input.kind,
          // Percent-escaped so paths with spaces survive the trigger grammar intact.
          ref: `!${input.kind}:${encodeComposerRefArg(i.value)}`,
          label: i.name || i.value,
          ...(i.name ? { detail: i.value } : {}),
          ...(disabled ? { disabled: true } : {}),
        }),
      );
      const literal = query.trim();
      // A search that found nothing has nothing to attach.
      if (
        !input.find &&
        literal &&
        !/\s/.test(literal) &&
        !found.some((i) => i.value === literal)
      ) {
        rows.push({
          id: `!${input.kind}:${literal}`,
          prefix: '!',
          kind: input.kind,
          // Encoded like the listed rows, so a typed `notes.` is not read back as `notes`.
          ref: `!${input.kind}:${encodeComposerRefArg(literal)}`,
          label: literal,
          ...(disabled ? { disabled: true } : {}),
        });
      }
      return rows;
    },
  };
}

const previewOf = ({ secrets, text, truncated }: ContextPreview) => ({
  secretWarnings: secrets,
  preview: { text, truncated },
});

function single(
  kind: string,
  label: string,
  available: () => boolean = () => true,
): MentionProviderRegistration {
  return {
    prefix: '!',
    kind,
    mode: 'single',
    label,
    search: () => [
      {
        id: `!${kind}`,
        prefix: '!',
        kind,
        ref: `!${kind}`,
        label: kind,
        detail: label,
        ...(available() ? {} : { disabled: true }),
      },
    ],
  };
}

/**
 * Binds the composer's built-in trigger providers into `registry`: `@` agents (subagent profiles)
 * and execution targets (`@codex`, `@claude`, `@gemini`); `#` sessions (by title; the engine
 * injects a `< 400`-token `HandoffCompiler` slice) and projects; `!` workspace context (`file`,
 * `folder`, `symbol`, `commit`, `branch`, `diff`, `staged`, `terminal`). Workspace context binds
 * exclusively under `!`. Pills carry refs; the engine resolves, token-counts and secret-masks on
 * send, and with `readContext` also right after a pick, only to show it. Returns one disposer for
 * everything registered.
 */
export function bindComposerMentionProviders(
  registry: MentionProviderRegistry,
  sources: ComposerMentionSources,
): () => void {
  const regs: MentionProviderRegistration[] = [
    named({
      prefix: '@',
      kind: 'agent',
      label: 'Subagents',
      items: sources.agents ?? (() => DEFAULT_SUBAGENT_PROFILES),
      nameOf: (p) => p.name,
      keywordOf: (p) => p.id,
      refOf: (p) => `@${p.id}`,
    }),
    named({
      prefix: '@',
      kind: 'harness',
      label: 'Execution targets',
      items: () => COMPOSER_HARNESS_TARGETS,
      nameOf: (h) => h.name,
      detailOf: (h) => h.detail,
    }),
  ];
  const { threads, projects, skills, searchProject, commits, branches, terminalOutput } = sources;
  if (skills) {
    regs.push(
      named({
        prefix: '$',
        kind: 'skill',
        label: 'Skills',
        items: skills,
        nameOf: (s) => s.name,
        detailOf: (s) => s.description,
      }),
    );
  }
  if (threads) {
    regs.push(
      named({
        prefix: '#',
        kind: 'thread',
        label: 'Sessions',
        items: threads,
        nameOf: (t) => t.title,
        // A typed tag has no spaces, so `#auth-refactor` finds "Auth refactor" too.
        keywordOf: (t) => threadSlug(t.title),
        detailOf: (t) => t.detail,
        // The stable id, not the title: equal titles must not resolve to the wrong session.
        refOf: (t) => threadRef(t.threadId),
      }),
    );
  }
  if (projects) {
    regs.push(
      named({
        prefix: '#',
        kind: 'project',
        label: 'Projects',
        items: projects,
        nameOf: (p) => p.name,
        keywordOf: (p) => threadSlug(p.name),
        refOf: (p) => `#${threadSlug(p.name)}`,
        // Listed as a hint only: the engine has no project source to resolve it yet.
        disabled: true,
      }),
    );
  }
  regs.push(
    scoped({
      kind: 'file',
      label: 'Files',
      find: async (query) => (await searchProject?.('file', query)) ?? [],
    }),
    scoped({
      kind: 'folder',
      label: 'Folders',
      find: async (query) => (await searchProject?.('folder', query)) ?? [],
    }),
    scoped({ kind: 'symbol', label: 'Symbols' }),
  );
  if (commits) {
    regs.push(
      scoped({
        kind: 'commit',
        label: 'Commits',
        items: () => commits().map((c) => ({ value: c.oid.slice(0, 12), name: c.subject })),
      }),
    );
  }
  // Checked live (git status loads after binding); rows render disabled outside a repo.
  const hasGitRepo = (): boolean => sources.hasGitRepo?.() ?? true;
  if (branches || sources.hasGitRepo) {
    // Without a branch list the typed name is still offered as a literal row (engine-resolved).
    regs.push(
      scoped({
        kind: 'branch',
        label: 'Branches',
        items: () => (branches && hasGitRepo() ? branches().map((b) => ({ value: b })) : []),
        // Outside a repo the typed `!branch:<name>` literal is a disabled hint, never pickable.
        available: hasGitRepo,
      }),
    );
  }
  regs.push(
    single('diff', 'Working tree diff', hasGitRepo),
    single('staged', 'Staged diff', hasGitRepo),
  );
  if (terminalOutput) {
    regs.push({
      ...single('terminal', 'Terminal output'),
      resolve: async (ref) => {
        const content = terminalTail(terminalOutput());
        if (!content.trim()) return null;
        // Raw tail: the engine re-masks `!terminal` content with `{{API_KEY_<hash>}}` on send.
        // Until it has masked the preview, there is none, so the raw text is never shown.
        const read = await sources.readContext?.(ref, 'terminal', content).catch(() => null);
        return {
          id: ref,
          ref,
          label: 'Terminal output',
          content,
          tokenCount: read?.tokens ?? 0,
          ...(read ? previewOf(read) : { preview: { text: '', truncated: false } }),
        };
      },
    });
  }
  const { readContext } = sources;
  const previewed = regs.map((reg): MentionProviderRegistration => {
    // Agents and harnesses send no text, and projects can't be read yet.
    if (!readContext || reg.resolve || reg.prefix === '@' || reg.kind === 'project') return reg;
    return {
      ...reg,
      resolve: async (ref) => {
        const read = await readContext(ref, reg.kind as ComposerMentionKind);
        // No `content`: the message sends the reference, and the agent gets what it says then.
        return read && { id: ref, ref, label: ref, tokenCount: read.tokens, ...previewOf(read) };
      },
    };
  });
  const disposers = previewed.map((r) => registry.register(r));
  return () => {
    for (const dispose of disposers) dispose();
  };
}
