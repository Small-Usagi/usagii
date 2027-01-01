import { z } from 'zod';
import {
  CJK_SENTENCE_CHARS,
  type ComposerTriggerPrefix,
  composerTriggerPrefixOf,
  splitScope,
  TRAILING_PUNCT_CHARS,
  trimCharsEnd,
} from './composer-grammar';

/**
 * @primitive ComposerRefs (what a chip refers to)
 * @invariants
 * - Kinds are disjoint per prefix (`COMPOSER_TRIGGER_KINDS`): files, workspace and runtime context, agents,
 *   sessions and knowledge under `@`; skills under `$`; snippets under `#`. `!` holds none: it is a shell command.
 * - A written ref is `@<kind>`, `@<kind>:<argument>` or `$<skill>`. Agents and execution targets share the scope
 *   `@agent:`; the kind tells them apart.
 * - Chats and drafts from before this grammar hold `!file:…`, `#thread:…` and `@explore`. They are still read:
 *   `parseComposerRef` and `canonicalComposerRef` accept them, and nothing writes them any more.
 * @consumers `composer.ts`, `ComposerMentionResolver`, `dedupeAttachedFiles`, `buildContextItems` (engine),
 *   `bindComposerMentionProviders`, `ordered-draft.ts`, `restored-prompt.ts` (UI)
 */
export const COMPOSER_TRIGGER_KINDS = {
  '@': [
    'file',
    'folder',
    'symbol',
    'diff',
    'staged',
    'commit',
    'branch',
    'pr',
    'issue',
    'errors',
    'terminal',
    'runtime',
    'browser',
    'checklist',
    'pinned',
    'agent',
    'harness',
    'thread',
    'project',
    'docs',
    'mcp',
  ],
  '/': ['command', 'workflow', 'spawn'],
  $: ['skill'],
  '#': ['snippet'],
  '!': [],
} as const satisfies Record<ComposerTriggerPrefix, readonly string[]>;

export const composerMentionKindSchema = z.enum([
  ...COMPOSER_TRIGGER_KINDS['@'],
  ...COMPOSER_TRIGGER_KINDS['/'],
  ...COMPOSER_TRIGGER_KINDS.$,
  ...COMPOSER_TRIGGER_KINDS['#'],
  // Only in stored chats.
  'rule',
  'image',
]);
export type ComposerMentionKind = z.infer<typeof composerMentionKindSchema>;

/** The prefix a chip of this kind is written with today. */
export function composerPrefixForKind(kind: string): ComposerTriggerPrefix {
  if (kind === 'skill' || kind === 'rule') return '$';
  if (kind === 'snippet') return '#';
  return kind === 'command' || kind === 'workflow' || kind === 'spawn' ? '/' : '@';
}

const AT_KINDS: ReadonlySet<string> = new Set(COMPOSER_TRIGGER_KINDS['@']);

/**
 * Thread slug used to find a session by what is typed (lowercase, dash-separated title, max 64 chars, starting
 * with a letter: `2026 Planning` → `t-2026-planning`). For search and display only: a picked thread is
 * referenced by {@link threadRef} (its stable id).
 */
export function threadSlug(title: string): string {
  const dashed = title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const slug = trimCharsEnd(dashed.startsWith('-') ? dashed.slice(1) : dashed, '-').slice(0, 64);
  if (!slug) return 'thread';
  return /^[a-z]/.test(slug) ? slug : trimCharsEnd(`t-${slug}`.slice(0, 64), '-');
}

/** Canonical ref of a picked thread: `@thread:<threadId>`, unambiguous across equal titles. */
export function threadRef(threadId: string): string {
  return `@thread:${encodeComposerRefArg(threadId)}`;
}

/** Canonical ref of a file: `@file:<path>`. */
export function fileRef(path: string): string {
  return `@file:${encodeComposerRefArg(path)}`;
}

/** The path a file ref names, in today's form or the older `!file:`; `null` for any other ref. */
export function fileRefPath(ref: string): string | null {
  return /^[@!]file:./.test(ref) ? decodeComposerRefArg(ref.slice('@file:'.length)) : null;
}

const ESCAPED_IN_ARG = new RegExp(`[%\\s#${CJK_SENTENCE_CHARS}]`, 'g');

/**
 * Encodes a scoped ref argument (`@file:<path>`, `@symbol:<path>#<name>`) so the whole value survives
 * `scanComposerTriggers`: whitespace, `%`, `#` and CJK sentence punctuation are percent-escaped, and so is any
 * trailing punctuation the grammar would otherwise strip. Plain paths stay readable (`docs/Release Notes.md` →
 * `docs/Release%20Notes.md`).
 */
export function encodeComposerRefArg(value: string): string {
  // Interior `.`, `,`, `:` … are left alone; only the run at the very end needs escaping.
  const body = trimCharsEnd(value, TRAILING_PUNCT_CHARS);
  const tail = value.slice(body.length);
  const hex = (ch: string): string => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`;
  return body.replace(ESCAPED_IN_ARG, (ch) => encodeURIComponent(ch)) + tail.replace(/./g, hex);
}

/** Inverse of {@link encodeComposerRefArg}; a malformed escape leaves the raw value unchanged. */
export function decodeComposerRefArg(value: string): string {
  if (!value.includes('%')) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** A ref in parts. `arg` is still encoded. */
export interface ComposerRefParts {
  readonly prefix: ComposerTriggerPrefix;
  readonly name: string;
  readonly arg?: string;
}

/** Reads one stored or picked ref, whichever grammar wrote it. */
export function parseComposerRef(ref: string): ComposerRefParts | null {
  const prefix = composerTriggerPrefixOf(ref.charAt(0));
  const body = ref.slice(1);
  if (!prefix || !body || /\s/.test(body)) return null;
  return { prefix, ...splitScope(body) };
}

/**
 * A ref as today's grammar writes it: `!file:a.ts` → `@file:a.ts`, `#thread:t1` → `@thread:t1`, and an agent or
 * execution target `@explore` → `@agent:explore`. A ref that is already current comes back unchanged.
 */
export function canonicalComposerRef(ref: string, kind?: string): string {
  const parts = parseComposerRef(ref);
  if (!parts || parts.prefix === '$' || parts.prefix === '/' || kind === 'snippet') return ref;
  const body = ref.slice(1);
  if (parts.prefix === '@') {
    const bare = (kind === 'agent' || kind === 'harness') && parts.name !== 'agent';
    return bare ? `@agent:${body}` : `@${body}`;
  }
  // `#billing` named a session or project by its slug; `!diff` and `!file:…` already say their kind.
  const scoped = parts.arg !== undefined && AT_KINDS.has(parts.name);
  const named = parts.prefix === '#' && !scoped && kind && AT_KINDS.has(kind);
  return named ? `@${kind}:${body}` : `@${body}`;
}
