import type { ComposerMentionKind } from '@usagii/shared';
import type { ComposerContextSource } from './mention-resolver';

/** Git context provider: `@diff`, `@staged`, `@commit:<sha>`, `@branch:<name>`. */
export interface DiffProvider {
  workingDiff(): Promise<string>;
  stagedDiff(): Promise<string>;
  commit?(sha: string): Promise<string | null>;
  branchDiff?(name: string): Promise<string | null>;
  listCommits?(query: string): Promise<readonly { sha: string; subject: string }[]>;
  listBranches?(query: string): Promise<readonly string[]>;
}

/**
 * @primitive createDiffSources (`@diff`, `@staged`, `@commit:<sha>`, `@branch:<name>`)
 * @invariants
 * - Every git source is secret-masked: a diff shows the same worktree text as `@file`.
 * - `@commit:` and `@branch:` exist only when the `DiffProvider` can read them.
 * @consumers `createDefaultComposerResolver`
 */
export function createDiffSources(provider: DiffProvider): ComposerContextSource[] {
  const sources: ComposerContextSource[] = [
    createSingleSource({
      kind: 'diff',
      label: 'Working tree diff',
      read: () => provider.workingDiff(),
      maskSecrets: true,
    }),
    createSingleSource({
      kind: 'staged',
      label: 'Staged diff',
      read: () => provider.stagedDiff(),
      maskSecrets: true,
    }),
  ];
  const { commit, branchDiff } = provider;
  if (commit) {
    sources.push({
      prefix: '@',
      kind: 'commit',
      mode: 'scoped',
      label: 'Commits',
      maskSecrets: true,
      search: async (query) =>
        ((await provider.listCommits?.(query)) ?? []).map((c) => ({
          prefix: '@',
          kind: 'commit',
          ref: `@commit:${c.sha}`,
          label: c.sha.slice(0, 12),
          detail: c.subject,
        })),
      resolve: async (sha) => {
        if (!/^[0-9a-f]{4,64}$/i.test(sha)) return null;
        const text = await commit.call(provider, sha);
        return text === null ? null : { label: sha.slice(0, 12), content: text };
      },
    });
  }
  if (branchDiff) {
    sources.push({
      prefix: '@',
      kind: 'branch',
      mode: 'scoped',
      label: 'Branches',
      maskSecrets: true,
      search: async (query) =>
        ((await provider.listBranches?.(query)) ?? []).map((b) => ({
          prefix: '@',
          kind: 'branch',
          ref: `@branch:${b}`,
          label: b,
        })),
      resolve: async (name) => {
        if (!/^[\w./-]{1,200}$/.test(name) || name.includes('..')) return null;
        const text = await branchDiff.call(provider, name);
        return text === null ? null : { label: name, content: text };
      },
    });
  }
  return sources;
}

/** A fixed `@kind` item (`@errors`, `@terminal`, `@runtime`, …). */
export function createSingleSource(input: {
  readonly kind: ComposerMentionKind;
  readonly label: string;
  readonly read: () => Promise<string | null> | string | null;
  readonly maskSecrets?: boolean;
  readonly maxTokens?: number;
}): ComposerContextSource {
  return {
    prefix: '@',
    kind: input.kind,
    mode: 'single',
    label: input.label,
    ...(input.maskSecrets ? { maskSecrets: true } : {}),
    ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
    search: () => [
      {
        prefix: '@',
        kind: input.kind,
        ref: `@${input.kind}`,
        label: input.kind,
        detail: input.label,
      },
    ],
    resolve: async () => {
      const content = await input.read();
      return content === null ? null : { label: input.label, content };
    },
  };
}

/** `@terminal`: recent scrollback of the active terminal session, always secret-masked. */
export function createTerminalSource(read: () => Promise<string | null> | string | null) {
  return createSingleSource({
    kind: 'terminal',
    label: 'Terminal output',
    read,
    maskSecrets: true,
    maxTokens: 4_000,
  });
}
