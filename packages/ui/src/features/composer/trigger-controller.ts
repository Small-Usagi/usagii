import {
  type ActiveComposerTrigger,
  findActiveTrigger,
  isInsideCode,
  templateTabStops,
} from '@usagii/shared';
import { type Accessor, createEffect, createMemo, onCleanup } from 'solid-js';
import { createSyncedSignal } from '../../lib/sync-signal';
import type {
  MentionCandidate,
  MentionPrefix,
  MentionProviderRegistry,
} from '../../registries/mentionRegistry';
import {
  type ContextRow,
  type ContextTab,
  contextScope,
  nextContextTab,
  searchContext,
} from './context-tabs';

/** What a key press resolved to; the composer applies picks to its draft. */
export type TriggerKeyResult =
  | { readonly type: 'none' }
  | { readonly type: 'handled' }
  | { readonly type: 'pick'; readonly candidate: MentionCandidate };

export interface ComposerTriggerControllerOptions {
  readonly registry: Accessor<MentionProviderRegistry>;
  /** Text of the segment the caret is in. */
  readonly text: Accessor<string>;
  /** Caret offset inside {@link text}. */
  readonly caret: Accessor<number>;
  /**
   * Draft text before {@link text} (earlier segments, pills as their refs). Only used for code
   * suppression: a fence opened there keeps a trigger in this segment inside code.
   */
  readonly precedingText?: Accessor<string>;
  /** Prefixes handled elsewhere (the `/` command menu owns `/`). */
  readonly excludePrefixes?: readonly MentionPrefix[];
  /** While true nothing opens, because the draft is something else than a message (a `!cmd`). */
  readonly paused?: Accessor<boolean>;
  /** Gives the `@` menu its tabs; `Tab` then switches them, and only Enter picks there. */
  readonly contextTabs?: boolean;
  /** Replaces the typed trigger with this text. With it, another tab drops a typed category, and headings can type theirs. */
  readonly retype?: (text: string) => void;
  readonly limit?: number;
}

export interface ComposerTriggerController {
  /** The trigger being typed at the caret, or `null`. */
  readonly active: Accessor<ActiveComposerTrigger | null>;
  readonly candidates: Accessor<readonly ContextRow[]>;
  readonly activeIndex: Accessor<number>;
  readonly open: Accessor<boolean>;
  /**
   * True while {@link candidates} belong to an earlier query (a newer search is still pending).
   * Stale rows stay visible to avoid flicker but can never be picked.
   */
  readonly stale: Accessor<boolean>;
  /** The tab the `@` menu shows, or `null` for a menu without tabs. */
  readonly tab: Accessor<ContextTab | null>;
  setTab(tab: ContextTab): void;
  /** Types a category (`@folder:`) in front of the words that are there. */
  narrow(word: string): void;
  setActiveIndex(index: number): void;
  /** `Esc`: closes the popover until the text changes, never deleting text. */
  dismiss(): void;
  /** Keyboard handling while open (↑/↓ select, Enter/Tab pick, Esc dismiss; Tab and Shift+Tab switch tabs). */
  handleKey(event: KeyboardEvent): TriggerKeyResult;
}

/**
 * Reactive controller for the `@`, `$` and `#` trigger popovers (and any prefix not
 * excluded). Uses the shared grammar (`findActiveTrigger`) so word-boundary and code-fence
 * suppression match the engine exactly, and queries the `MentionProviderRegistry` with a sequence
 * guard so a slow provider never overwrites newer results. A full-width IME prefix (`＠ex`) reports
 * its ASCII prefix at the same `start`, so a pick replaces the full-width character too. The
 * composer's editor does not sync text during IME composition, so nothing fires mid-composition.
 * With `contextTabs` the `@` menu has tabs (`context-tabs.ts`). Until one is chosen it follows what is typed:
 * `@file` is in Files. A choice holds while more words are typed, and ends with the trigger or a newly typed category.
 */
function keyOf(t: ActiveComposerTrigger): string {
  return `${t.prefix}${t.start}:${t.query}`;
}

/** Same prefix, position and query: a caret report that did not move the trigger. */
function sameTrigger(a: ActiveComposerTrigger | null, b: ActiveComposerTrigger | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.prefix === b.prefix && a.start === b.start && a.query === b.query;
}

export function createComposerTriggerController(
  options: ComposerTriggerControllerOptions,
): ComposerTriggerController {
  const excluded = new Set<MentionPrefix>(options.excludePrefixes ?? []);
  // Compared by value: the composer reports the caret on every keyup, focus and input, and each
  // report re-derives the trigger as a new object. By identity, every report re-ran the search and
  // reset the highlighted row to 0, so ↑/↓ snapped back to the first row on keyup.
  const active = createMemo<ActiveComposerTrigger | null>(
    () => {
      if (options.paused?.()) return null;
      const text = options.text();
      const trigger = findActiveTrigger(text, options.caret());
      if (!trigger || excluded.has(trigger.prefix)) return null;
      const preceding = options.precedingText?.() ?? '';
      // Code context spans the whole draft; the trigger range stays relative to this segment.
      if (preceding && isInsideCode(preceding + text, preceding.length + trigger.start)) {
        return null;
      }
      return trigger;
    },
    { equals: sameTrigger },
  );
  const [candidates, setCandidates] = createSyncedSignal<readonly ContextRow[]>([]);
  /** Key (`prefix start:query`) of the search the current candidates came from. */
  const [resultsFor, setResultsFor] = createSyncedSignal<string | null>(null);
  const [activeIndex, setActiveIndex] = createSyncedSignal(0);
  const [dismissedFor, setDismissedFor] = createSyncedSignal<string | null>(null);
  /** The tab chosen for the open `@` menu; `null` until one is, and again once another scope is typed. */
  const [chosenTab, setChosenTab] = createSyncedSignal<ContextTab | null>(null);
  const tab = (): ContextTab | null => {
    const trigger = active();
    if (!options.contextTabs || trigger?.prefix !== '@') return null;
    return chosenTab() ?? contextScope(trigger.query)?.tab ?? 'all';
  };
  /** Which search the rows belong to: the trigger, and the tab when one was chosen. */
  const searchKey = (): string | null => {
    const trigger = active();
    return trigger && `${keyOf(trigger)}\n${chosenTab() ?? ''}`;
  };
  /** The `@` the choice was made for, and the scope typed there. */
  let tabFor: { readonly start: number; readonly scope: string | null } | null = null;
  const scopeOf = (query: string): string | null => contextScope(query)?.word ?? null;
  let seq = 0;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });

  createEffect(
    () => [active(), options.registry(), chosenTab(), searchKey()] as const,
    ([trigger, registry, chosen, search]) => {
      const mine = ++seq;
      setActiveIndex(0);
      if (!trigger) {
        setCandidates([]);
        setResultsFor(null);
        // Leaving the trigger (deleting it, moving away, sending) re-arms the popover. The
        // dismissal was keyed by `prefix start:query` alone, so a dismissed `@0:` (Esc or an outside
        // click; a window blur no longer dismisses) kept every later `@` typed at the start closed.
        setDismissedFor(null);
        tabFor = null;
        setChosenTab(null);
        return;
      }
      const scope = scopeOf(trigger.query);
      const moved = trigger.prefix !== '@' || tabFor?.start !== trigger.start;
      if (tabFor && (moved || (scope && scope !== tabFor.scope))) {
        // Another `@` or sign, or a scope typed since: the choice was for what stood there before. This runs again.
        tabFor = null;
        setChosenTab(null);
        return;
      }
      if (tabFor && !scope) tabFor = { start: trigger.start, scope: null };
      const key = keyOf(trigger);
      // A dismissal only holds for the trigger it was made on.
      setDismissedFor((prev) => (prev === key ? prev : null));
      const limit = options.limit ?? 50;
      const rows =
        options.contextTabs && trigger.prefix === '@'
          ? searchContext(registry, chosen, trigger.query, limit)
          : registry.search(trigger.prefix, trigger.query, limit);
      void rows
        .then((found) => {
          if (disposed || mine !== seq) return;
          setCandidates(found);
          setResultsFor(search);
        })
        .catch(() => {
          if (disposed || mine !== seq) return;
          setCandidates([]);
          setResultsFor(search);
        });
    },
  );

  const dismissKey = (): string | null => {
    const t = active();
    return t ? keyOf(t) : null;
  };
  const stale = (): boolean => resultsFor() !== searchKey();
  // A chosen tab or a typed category stays open when it has nothing, so that the next one is still a key away.
  const narrowed = (): boolean =>
    chosenTab() !== null || (tab() !== null && scopeOf(active()?.query ?? '') !== null);
  const open = (): boolean =>
    active() !== null && (candidates().length > 0 || narrowed()) && dismissedFor() !== dismissKey();
  const setTab = (next: ContextTab): void => {
    const trigger = active();
    if (!trigger || tab() === null) return;
    const scope = contextScope(trigger.query);
    tabFor = { start: trigger.start, scope: scope?.word ?? null };
    setChosenTab(next);
    // The category was for the tab before. Words that would read as a category themselves stay behind it.
    if (scope && options.retype && !contextScope(scope.words)) options.retype(`@${scope.words}`);
  };
  const narrow = (word: string): void => {
    const trigger = active();
    if (!trigger || tab() === null) return;
    const words = contextScope(trigger.query)?.words ?? trigger.query;
    tabFor = null;
    setChosenTab(null);
    options.retype?.(`@${word}:${words}`);
  };

  return {
    active,
    candidates,
    activeIndex,
    open,
    stale,
    tab,
    setTab,
    narrow,
    setActiveIndex,
    dismiss() {
      setDismissedFor(dismissKey());
    },
    handleKey(event) {
      if (!open()) return { type: 'none' };
      const shown = tab();
      if (shown && event.key === 'Tab' && !(event.altKey || event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        setTab(nextContextTab(shown, event.shiftKey ? -1 : 1));
        return { type: 'handled' };
      }
      const count = candidates().length;
      if (count > 0 && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        setActiveIndex((i) => (i + step + count) % count);
        return { type: 'handled' };
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setDismissedFor(dismissKey());
        return { type: 'handled' };
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !event.altKey) {
        const candidate = candidates()[activeIndex()];
        if (!candidate && !stale()) return { type: 'none' };
        event.preventDefault();
        // Rows from the previous query (`@file:src` while `@diff` is searching) are never picked.
        if (!candidate || candidate.disabled || stale()) return { type: 'handled' };
        return { type: 'pick', candidate };
      }
      return { type: 'none' };
    },
  };
}

/**
 * Applies a scope row (`@file:`) to the segment text: replaces the typed trigger with the scope
 * token so the second picker step opens. Returns the new text and caret.
 */
export function applyScopeCandidate(
  text: string,
  trigger: ActiveComposerTrigger,
  caret: number,
  candidate: Pick<MentionCandidate, 'ref'>,
): { readonly text: string; readonly caret: number } {
  const next = `${text.slice(0, trigger.start)}${candidate.ref}${text.slice(caret)}`;
  return { text: next, caret: trigger.start + candidate.ref.length };
}

/**
 * Inline snippet expansion: replaces the typed `#snippet` trigger with the template body. Returns
 * the new text and the first `{{variable}}` tab-stop to select (or the end of the body).
 */
export function expandSnippetAt(
  text: string,
  trigger: ActiveComposerTrigger,
  caret: number,
  body: string,
): { readonly text: string; readonly selection: readonly [number, number] } {
  const next = `${text.slice(0, trigger.start)}${body}${text.slice(caret)}`;
  const stop = templateTabStops(next).find((s) => s.start >= trigger.start);
  const end = trigger.start + body.length;
  return { text: next, selection: stop ? [stop.start, stop.end] : [end, end] };
}

/** The next `{{variable}}` tab-stop at or after `caret` (wrapping), or `null`. */
export function nextTabStop(text: string, caret: number): readonly [number, number] | null {
  const stops = templateTabStops(text);
  const next = stops.find((s) => s.start >= caret) ?? stops[0];
  return next ? [next.start, next.end] : null;
}

/** `[@diff · 1.2k tok]`-style compact token count. */
export function formatTokenBadge(tokens: number): string {
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(tokens >= 10_000 ? 0 : 1)}k`;
  return String(tokens);
}
