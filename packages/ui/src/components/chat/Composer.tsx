import type { JSX } from '@solidjs/web';
import {
  BUILTIN_AGENTS,
  type ChatPermission,
  type ClipboardErrorCandidate,
  chatPermission,
  composerMentionKindSchema,
  type ModelRouteRecord,
  type PlanAccess,
  type ProviderRecord,
  type SendQueueMode,
} from '@usagii/shared';
import { createEffect, createMemo, createSignal, Show } from 'solid-js';
import {
  ClipboardErrorChip,
  clipboardErrorMention,
} from '../../features/composer/ClipboardErrorChip';
import {
  applyArgumentDefaults,
  ComposerArgumentsBar,
  initialArgumentValues,
  missingArgumentNames,
} from '../../features/composer/ComposerArgumentsBar';
import {
  ComposerTriggerPopover,
  TRIGGER_MENU_ID,
  triggerOptionId,
} from '../../features/composer/ComposerTriggerPopover';
import {
  QueuedFollowUpStrip,
  type QueuedFollowUpStripProps,
} from '../../features/composer/QueuedFollowUpStrip';
import { slashArgumentHint } from '../../features/composer/slash-arg-hint';
import {
  applyScopeCandidate,
  createComposerTriggerController,
  expandSnippetAt,
  nextTabStop,
} from '../../features/composer/trigger-controller';
import {
  formatQuotedReferencesForPrompt,
  type GenUiQuotedReference,
  GenUiReferenceChips,
} from '../../features/genui';
import type { ChatSession } from '../../lib/chat-session';
import type { ClipboardErrorWatcher } from '../../lib/clipboard-error-watcher';
import type { ContextSession } from '../../lib/context-session';
import type { FilePickerFn } from '../../lib/file-picker';
import { type GithubMention, openGithubAttach } from '../../lib/github-attach';
import { imageMediaTypeForPath } from '../../lib/image-media-type';
import { isIMECompositionEvent } from '../../lib/ime';
import {
  type CatalogModel,
  catalogWithHarnessDefault,
  type HarnessTab,
  harnessTabs,
  missingKey,
  visibleHarnessTabs,
} from '../../lib/model-catalog';
import {
  attachForgeRef,
  canSendDraft,
  createOrderedDraft,
  type DraftPosition,
  draftAnnotations,
  draftHasWords,
  draftMentions,
  hasPendingOrFailedImages,
  insertMentionAt,
  insertTextAt,
  midStreamDraftIdentity,
  type OrderedDraftState,
  redo,
  replaceDraftText,
  setAnnotationComment,
  setMentionResolution,
  setTextPart,
  toPlainPrompt,
  undo,
  unwrapMentionPart,
} from '../../lib/ordered-draft';
import { isModKey } from '../../lib/platform';
import { syncFlush, withoutSyncFlush } from '../../lib/sync-signal';
import { usagiiSlashGroup } from '../../lib/usagii-commands';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { InlineAlert } from '../../primitives/controls';
import { Button } from '../../primitives/controls/Button';
import { createFileDropTarget, FileDropHint } from '../../primitives/controls/file-drop';
import { createHotkey } from '../../primitives/hotkeys';
import { Ellipsis } from '../../primitives/icon';
import { ShimmerText } from '../../primitives/motion';
import { spawnToast, usePrimitiveTranslate } from '../../primitives/shared';
import { appHotkeys } from '../../registries/appHotkeys';
import {
  type MentionCandidate,
  type MentionProviderRegistry,
  mentionProviderRegistry,
} from '../../registries/mentionRegistry';
import {
  type SlashCommandRegistration,
  type SlashCommandRegistry,
  slashCommandRegistry,
} from '../../registries/slashCommandRegistry';
import { AnnotationChipPopover } from './composer/AnnotationChipPopover';
import { AGENT_TONES } from './composer/agent-tones';
import { ComposerAttachMenu } from './composer/ComposerAttachMenu';
import { ComposerContextRing } from './composer/ComposerContextRing';
import { ComposerInlineEditor } from './composer/ComposerInlineEditor';
import { ComposerPlanDock, type ComposerPlanDockProps } from './composer/ComposerPlanDock';
import { ComposerSendButton } from './composer/ComposerSendButton';
import { GithubChipMenu } from './composer/GithubChipMenu';
import type { IconPillMenuGroup } from './composer/IconPillMenu';
import {
  effortIdAt,
  effortIndexOf,
  HarnessIcon,
  IconPillMenu,
  MicButton,
  ModelEffortCapsule,
  nextEffortLevel,
  type PickerHarness,
  useDictation,
  withEfforts,
} from './composer/index';
import { CHIP_ATTR } from './composer/inline-editor-dom';
import { MentionChipPopover } from './composer/MentionChipPopover';
import { permissionIcon, permissionOptions } from './composer/permission-options';
import { SLASH_MENU_ID, SlashCommandMenu, slashOptionId } from './composer/SlashCommandMenu';

/** Provider-registry hooks for the model picker (owned by the shell). */
export interface ComposerModelSource {
  readonly registry?: () => readonly ModelRouteRecord[];
  readonly providers?: () => readonly ProviderRecord[];
  readonly planAccess?: () => readonly PlanAccess[];
  readonly toggleRegistryFavorite?: (routeId: string) => void;
  readonly onAddProvider?: () => void;
  readonly onOpenProviders?: () => void;
  readonly onOpenHarnesses?: () => void;
}

export interface ComposerProps {
  readonly session: ChatSession;
  readonly models?: ComposerModelSource;
  readonly contextSession?: ContextSession;
  readonly workspaceSession?: WorkspaceSession;
  readonly pickFile?: FilePickerFn;
  readonly activeTurnSendMode?: SendQueueMode;
  readonly onSendMidStream?: (
    mode: SendQueueMode,
    prompt: string,
    draft?: OrderedDraftState,
  ) => Promise<boolean | undefined> | boolean | undefined;
  readonly onRewindTurn?: (turnId: string) => Promise<void> | void;
  /** Turns with captured pre-edit files (from `checkpoint.list`); unset = unknown, allow any. */
  readonly checkpointTurnIds?: ReadonlySet<string>;
  /** `/` command registry (default: the shared `slashCommandRegistry` singleton). */
  readonly slashCommands?: SlashCommandRegistry;
  /** Quoted GenUI block references, shown as inline chips at the top of the draft. */
  readonly quotedReferences?: readonly GenUiQuotedReference[];
  readonly onRemoveQuotedReference?: (id: string) => void;
  /** Called with the exact reference IDs serialized into a send once that send is accepted. */
  readonly onConsumeQuotedReferences?: (ids: readonly string[]) => void;
  /** Rendered right under the composer shell, in the same column (the new-session draft target row). */
  readonly belowShell?: JSX.Element;
  /**
   * The plan docked on top of the composer. Unset, the composer shows the latest turn's plan while the turn
   * runs or any step is left; pass it to drive the dock yourself (approval, decline, adjust).
   */
  readonly plan?: ComposerPlanDockProps;
  /** Queued follow-ups, shown as an inset list at the top of the composer box, above where you type. */
  readonly queuedFollowUps?: QueuedFollowUpStripProps;
  /** `@` `$` `#` `!` trigger providers (default: the shared `mentionProviderRegistry`). */
  readonly mentionProviders?: MentionProviderRegistry;
  /** Error found on the clipboard when the window regained focus, offered as a chip. */
  readonly clipboardError?: ClipboardErrorWatcher;
}

/** Picker row for "let the harness use its own default"; sent as no modelId. */
const HARNESS_DEFAULT_MODEL = '__harness-default__';

/** Ctrl+T belongs to the browser while focus is inside the preview pane (spec Q4). */
function focusInBrowserPane(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-split-tab="preview"]') !== null;
}

const CONTEXT_RING_CIRCUMFERENCE = 50.27;
const DEFAULT_CONTEXT_LIMIT = 200_000;
/** Largest local image the composer uploads (the engine's `blob.put` cap, 16 MiB). */
const MAX_LOCAL_IMAGE_BYTES = 16 * 1024 * 1024;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary);
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1000) {
    return `${Math.round(tokens / 1000)}k`;
  }
  return String(tokens);
}

function formatReplayTokens(tokens: number): string {
  if (tokens >= 1000) {
    return `${(tokens / 1000).toFixed(1)}k`;
  }
  return String(tokens);
}

export function Composer(props: ComposerProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [localPos, setLocalPos] = createSignal<DraftPosition | undefined>(undefined);
  // The caret lives on the session when it can, so the sessions pane attaches there too.
  const activePos = (): DraftPosition | undefined =>
    props.session.draftCaret ? props.session.draftCaret() : localPos();
  const setActivePos = (pos: DraftPosition | undefined): void => {
    if (props.session.setDraftCaret) props.session.setDraftCaret(pos);
    else setLocalPos(pos);
  };
  const [ctrlHeld, setCtrlHeld] = createSignal(false);
  // While a turn runs: Enter queues (after the active turn), Ctrl+Enter steers (next tool boundary).
  const defaultMidStreamMode = (): SendQueueMode => props.activeTurnSendMode ?? 'queue';
  const alternateMidStreamMode = (): SendQueueMode =>
    defaultMidStreamMode() === 'steer' ? 'queue' : 'steer';
  const effectiveMidStreamMode = (): SendQueueMode =>
    ctrlHeld() ? alternateMidStreamMode() : defaultMidStreamMode();

  const draft = () => props.session.currentDraft();
  /** The draft's text when it is text alone (the `/` menu only opens for a bare `/token`). */
  const singleTextPart = () => {
    const parts = draft().parts;
    return parts.length === 1 && parts[0]?.kind === 'text' ? parts[0] : null;
  };
  const activeOpenTurn = () =>
    props.session.activeThread()?.turns.find((turn) => turn.status === 'open') ?? null;

  const providers = () => props.models?.providers?.() ?? [];
  const currentMissingKey = () =>
    missingKey({
      route: props.session.route(),
      providerId: props.session.providerId(),
      providers: providers(),
    });
  const availableHarnesses = () =>
    props.session.harnesses().filter((h) => tabById(h.harnessId)?.available);
  const selectedAvailableHarness = () =>
    availableHarnesses().find(
      (h) =>
        h.harnessId === props.session.selectedHarnessId() &&
        (!h.endpointOnly ||
          currentCatalog().some(
            (row) =>
              row.providerId === props.session.providerId() &&
              row.modelId === props.session.modelId(),
          )),
    ) ?? null;
  // The engine always lists every harness it knows, so an empty list only means it hasn't answered yet.
  const noHarnessEnabled = () =>
    props.session.harnesses().length > 0 && availableHarnesses().length === 0;
  const isAcpUnavailable = () =>
    props.session.route() === 'acp' && selectedAvailableHarness() === null;
  const canSendCurrent = () => canSendDraft(draft()) && !isAcpUnavailable();

  createEffect(
    () => {
      const ctx = props.contextSession;
      if (!ctx) return null;
      const thread = props.session.activeThread();
      if (!thread || thread.turns.length === 0) return { ctx, request: null };
      const lastTurn = thread.turns.at(-1);
      const handoff = lastTurn?.handoffs.at(-1);
      const currentRoute = handoff?.targetRoute ?? lastTurn?.route;
      const currentHarnessId = handoff ? handoff.targetHarnessId : lastTurn?.harnessId;
      const targetRoute = props.session.route();
      const targetHarnessId = targetRoute === 'acp' ? props.session.selectedHarnessId() : null;
      if (
        !currentRoute ||
        (currentRoute === targetRoute &&
          (targetRoute !== 'acp' || currentHarnessId === targetHarnessId))
      ) {
        return { ctx, request: null };
      }
      const modelId = props.session.modelId();
      const providerId = props.session.providerId();
      const replayMode = props.session.switchReplayOverride();
      return {
        ctx,
        request: {
          threadId: thread.threadId,
          targetRoute,
          targetHarnessId: targetHarnessId ?? null,
          ...(modelId ? { targetModelId: modelId ?? undefined } : {}),
          ...(providerId ? { targetProviderId: providerId ?? undefined } : {}),
          ...(replayMode ? { replayMode: replayMode ?? undefined } : {}),
        },
      };
    },
    (preflight) => {
      if (!preflight) return;
      if (!preflight.request) {
        preflight.ctx.clearPreflight();
        return;
      }
      void preflight.ctx.computePreflight(preflight.request);
    },
  );

  // ---- Model picker / effort (spec R4, R5) ----
  const [pickerOpen, setPickerOpen] = createSignal(false);
  const [effortOpen, setEffortOpen] = createSignal(false);

  const currentTabId = (): string =>
    props.session.route() === 'acp'
      ? (props.session.selectedHarnessId() ?? '')
      : props.session.route();
  const [browsedTabId, setPickerTabId] = createSignal(currentTabId());
  const catalogFor = (tab: HarnessTab | undefined): CatalogModel[] =>
    tab
      ? catalogWithHarnessDefault({
          tab,
          harnesses: props.session.harnesses(),
          models: props.models?.registry?.() ?? [],
          providers: providers(),
          planAccess: props.models?.planAccess?.() ?? [],
          defaultModelId: HARNESS_DEFAULT_MODEL,
          defaultLabel: t('chat.composer.model.default'),
          isLocalFavorite: (id, target) => props.session.isLocalFavorite(id, target),
        })
      : [];
  const tabs = createMemo<readonly HarnessTab[]>(() => {
    const harnesses = props.session.harnesses();
    return harnessTabs(harnesses).map((tab) =>
      harnesses.some((h) => h.harnessId === tab.harnessId && h.endpointOnly)
        ? { ...tab, available: catalogFor(tab).length > 0 }
        : tab,
    );
  });
  const visibleTabs = createMemo(() =>
    visibleHarnessTabs(tabs(), props.session.harnessPicker(), currentTabId()),
  );
  const pickerTabId = () =>
    visibleTabs().some((tab) => tab.id === browsedTabId()) ? browsedTabId() : currentTabId();
  const tabById = (id: string) => tabs().find((tab) => tab.id === id);
  const currentCatalog = createMemo(() => catalogFor(tabById(currentTabId())));
  const currentModelId = (): string | undefined =>
    props.session.modelId() ??
    currentCatalog().find((model) => model.default)?.modelId ??
    currentCatalog()[0]?.modelId;
  const currentModel = () =>
    currentCatalog().find(
      (model) =>
        model.modelId === currentModelId() &&
        (model.providerId ?? null) === props.session.providerId(),
    );
  const effortDisabled = () => currentModel()?.reasoningEffort === 'unsupported';
  const draftPlainText = (): string =>
    draft()
      .parts.map((p) => (p.kind === 'text' ? p.text : ''))
      .join('')
      .trim();
  /** {@link draftPlainText} with a leading full-width IME `／` (U+FF0F) read as `/`. */
  const commandText = (): string => draftPlainText().replace(/^／/, '/');
  const isRewindCommand = (): boolean => commandText() === '/rewind';
  /**
   * The draft the composer shows: its thread's, or a new session's. Two new-session drafts have no
   * thread id, so anything that belongs to one draft (the arguments bar, a pending snippet) is
   * keyed by this instead.
   */
  const composerDraftKey = (): string =>
    props.session.currentDraftKey?.() ??
    props.session.activeThreadId() ??
    `blank:${props.session.newSessionProjectId?.() ?? ''}`;

  // ---- `/` command menu (registry-driven; `/rewind` is the built-in entry) ----
  const slashRegistry = (): SlashCommandRegistry => props.slashCommands ?? slashCommandRegistry;
  createEffect(
    () => (props.onRewindTurn ? slashRegistry() : null),
    (registry) => {
      if (!registry) return;
      return registry.register({
        id: 'rewind',
        command: 'rewind',
        group: usagiiSlashGroup(t),
        glyph: '↺',
        description: () => t('slash.rewind.description'),
        run: () => runRewindCommand(),
      });
    },
  );
  /** Raw text of a single-text draft (the menu only opens for a bare `/token`). */
  const rawDraftText = (): string => singleTextPart()?.text ?? '';
  const slashMatches = createMemo(() => slashRegistry().match(rawDraftText()) ?? []);
  const [slashIndex, setSlashIndex] = createSignal(0);
  /** Text the menu was dismissed for (Escape); it reopens once the text changes. */
  const [slashDismissedFor, setSlashDismissedFor] = createSignal<string | null>(null);
  const slashMenuOpen = (): boolean =>
    slashMatches().length > 0 && slashDismissedFor() !== rawDraftText();
  createEffect(slashMatches, () => {
    // Typing re-ranks the list: start from the top again.
    setSlashIndex(0);
  });
  let composerShell: HTMLDivElement | undefined;

  // ---- 5-trigger grammar: `@` `$` `#` `!` popovers (the `/` menu above owns `/`) ----
  const mentionRegistry = (): MentionProviderRegistry =>
    props.mentionProviders ?? mentionProviderRegistry;
  /** The text segment the caret is in, with a clamped caret offset. */
  const activeSegment = () => {
    const parts = draft().parts;
    const index = activePos()?.partIndex ?? 0;
    const part = parts[index];
    if (!part || part.kind !== 'text') return null;
    const offset = activePos()?.offset ?? part.text.length;
    return { part, index, caret: Math.max(0, Math.min(offset, part.text.length)) };
  };
  const triggers = createComposerTriggerController({
    registry: mentionRegistry,
    text: () => activeSegment()?.part.text ?? '',
    caret: () => activeSegment()?.caret ?? 0,
    // Draft text before the caret's segment: an opening fence there still makes the trigger code.
    precedingText: () => {
      const seg = activeSegment();
      if (!seg) return '';
      return draft()
        .parts.slice(0, seg.index)
        .map((p) => (p.kind === 'text' ? p.text : p.kind === 'mention' ? p.ref : ' '))
        .join('');
    },
    excludePrefixes: ['/'],
  });
  /** Puts the caret into a text segment once the DOM has caught up with the draft. */
  const focusSegment = (partId: string, offset: number, end = offset): void => {
    requestAnimationFrame(() => {
      const el = composerShell?.querySelector<HTMLTextAreaElement>(
        `[data-draft-text-part="${CSS.escape(partId)}"]`,
      );
      if (!el) return;
      el.focus();
      el.setSelectionRange(offset, end);
    });
  };
  /** Resolves a pill through its provider (token badge, masked-secret warning, content). */
  const resolveMention = (partId: string, ref: string): void => {
    const threadId = props.session.activeThreadId();
    void mentionRegistry()
      .resolve(ref)
      .then((resolved) => {
        if (!resolved) return;
        const apply = (prev: OrderedDraftState): OrderedDraftState =>
          setMentionResolution(prev, partId, {
            tokenCount: resolved.tokenCount,
            secretWarnings: resolved.secretWarnings ?? 0,
            ...(resolved.content !== undefined ? { content: resolved.content } : {}),
            ...(resolved.preview ? { preview: resolved.preview } : {}),
          });
        if (props.session.updateDraftForThread) props.session.updateDraftForThread(threadId, apply);
        else props.session.updateCurrentDraft(apply);
      })
      .catch(() => undefined);
  };
  /** Inserts a pill for `candidate` over `[start, end)` of segment `index` (or at the caret). */
  const insertMentionPill = (
    candidate: MentionCandidate,
    range: { readonly partIndex: number; readonly start: number; readonly end: number },
  ): void => {
    const kind = composerMentionKindSchema.safeParse(candidate.kind);
    if (!kind.success) return;
    const before = draft();
    const next = insertMentionAt(before, range, {
      prefix: candidate.prefix,
      mentionKind: kind.data,
      ref: candidate.ref,
      label: candidate.label,
      ...(candidate.estimatedTokens ? { tokenCount: candidate.estimatedTokens } : {}),
    });
    props.session.updateCurrentDraft(() => next);
    const pillIndex = next.parts.findIndex(
      (p) => p.kind === 'mention' && !before.parts.some((b) => b.id === p.id),
    );
    const pillId = next.parts[pillIndex]?.id;
    if (!pillId) return;
    const after = next.parts[pillIndex + 1];
    if (after?.kind === 'text') {
      setActivePos({ partIndex: pillIndex + 1, offset: 1 });
      focusSegment(after.id, 1);
    }
    resolveMention(pillId, candidate.ref);
  };
  /** Turns the offered clipboard error into a pill at the caret (else at the end of the draft). */
  const attachClipboardError = (candidate: ClipboardErrorCandidate): void => {
    const seg = activeSegment();
    const before = draft();
    const at = seg
      ? { partIndex: seg.index, start: seg.caret, end: seg.caret }
      : { partIndex: before.parts.length, start: 0, end: 0 };
    const next = insertMentionAt(before, at, clipboardErrorMention(candidate));
    props.session.updateCurrentDraft(() => next);
    props.clipboardError?.markAttached();
    const pillIndex = next.parts.findIndex(
      (p) => p.kind === 'mention' && !before.parts.some((b) => b.id === p.id),
    );
    const after = next.parts[pillIndex + 1];
    if (after?.kind === 'text') {
      setActivePos({ partIndex: pillIndex + 1, offset: 1 });
      focusSegment(after.id, 1);
    }
  };
  const focusMessageBox = (): void =>
    composerShell?.querySelector<HTMLElement>('[contenteditable="true"], textarea')?.focus();
  /** Puts pull requests and issues into the draft as chips, one after another from the caret on. */
  const attachGithub = (mentions: readonly GithubMention[]): void => {
    const seg = activeSegment();
    let next = draft();
    let at = seg
      ? { partIndex: seg.index, start: seg.caret, end: seg.caret }
      : { partIndex: next.parts.length, start: 0, end: 0 };
    for (const mention of mentions) {
      const before = next;
      if (before.parts.some((p) => p.kind === 'mention' && p.ref === mention.ref)) continue;
      next = insertMentionAt(before, at, mention);
      const pillIndex = next.parts.findIndex(
        (p) => p.kind === 'mention' && !before.parts.some((b) => b.id === p.id),
      );
      at = { partIndex: pillIndex + 1, start: 1, end: 1 };
    }
    if (next !== draft()) props.session.updateCurrentDraft(() => next);
  };
  /** The mention chip whose preview, or choices for a pull request or issue, are open. */
  const [openMention, setOpenMention] = createSignal<{
    partId: string;
    anchor: HTMLElement;
  } | null>(null);
  const openMentionPart = () => {
    const open = openMention();
    const part = open && draft().parts.find((p) => p.id === open.partId);
    return part?.kind === 'mention' ? part : undefined;
  };
  const githubChipPart = () => {
    const part = openMentionPart();
    return part?.github ? part : undefined;
  };
  /** Applies a popover pick: scope rows drill in, snippets expand inline, the rest become pills. */
  const pickTrigger = (candidate: MentionCandidate): void => {
    const seg = activeSegment();
    const trigger = triggers.active();
    if (!seg || !trigger || candidate.disabled || triggers.stale()) return;
    if (candidate.scope) {
      const next = applyScopeCandidate(seg.part.text, trigger, seg.caret, candidate);
      props.session.updateCurrentDraft((prev) => setTextPart(prev, seg.part.id, next.text));
      setActivePos({ partIndex: seg.index, offset: next.caret });
      focusSegment(seg.part.id, next.caret);
      return;
    }
    if (candidate.kind === 'snippet') {
      // Owner + revision captured now: the expansion applies only if the same draft still holds
      // exactly the text the trigger range was measured against (edits made meanwhile survive).
      const ownerKey = composerDraftKey();
      const textAtPick = seg.part.text;
      void mentionRegistry()
        .resolve(candidate.ref)
        .then((resolved) => {
          if (!resolved?.content) return;
          if (composerDraftKey() !== ownerKey) return;
          const current = draft().parts.find((p) => p.id === seg.part.id);
          if (current?.kind !== 'text' || current.text !== textAtPick) return;
          const next = expandSnippetAt(textAtPick, trigger, seg.caret, resolved.content);
          props.session.updateCurrentDraft((prev) => setTextPart(prev, seg.part.id, next.text));
          setActivePos({ partIndex: seg.index, offset: next.selection[0] });
          focusSegment(seg.part.id, next.selection[0], next.selection[1]);
        })
        .catch(() => undefined);
      return;
    }
    insertMentionPill(candidate, { partIndex: seg.index, start: trigger.start, end: seg.caret });
  };
  const unwrapMention = (partId: string): void => {
    let caret: DraftPosition | null = null;
    props.session.updateCurrentDraft((prev) => {
      const result = unwrapMentionPart(prev, partId);
      caret = result.caret;
      return result.state;
    });
    const pos = caret as DraftPosition | null;
    if (!pos) return;
    setActivePos(pos);
    const part = draft().parts[pos.partIndex];
    if (part?.kind === 'text') focusSegment(part.id, pos.offset ?? 0);
  };

  // ---- Inline `$ARGUMENTS` parameter bar (commands that declare `argumentsSchema`) ----
  const [argsCommand, setArgsCommand] = createSignal<SlashCommandRegistration | null>(null);
  const [argValues, setArgValues] = createSignal<Record<string, string>>({});
  /** What opening the bar replaced, so Cancel can put it back. */
  let argsOpened: {
    readonly key: string;
    readonly parts: OrderedDraftState['parts'];
    readonly priorText: string;
    readonly token: string;
  } | null = null;
  const draftTextOf = (state: OrderedDraftState): string =>
    state.parts.map((p) => (p.kind === 'text' ? p.text : '')).join('');
  const openArgumentsBar = (entry: SlashCommandRegistration, positional = ''): void => {
    const specs = entry.argumentsSchema ?? [];
    const values = initialArgumentValues(specs);
    positional
      .split(/\s+/)
      .filter(Boolean)
      .forEach((value, i) => {
        const spec = specs[i];
        if (spec) values[spec.name] = value;
      });
    setArgValues(values);
    setArgsCommand(entry);
    // Attachments already in the draft stay; only the text becomes the command token.
    const token = `/${entry.command} `;
    const priorText = draftTextOf(draft());
    props.session.updateCurrentDraft((prev) => replaceDraftText(prev, token));
    argsOpened = { key: composerDraftKey(), parts: draft().parts, priorText, token };
  };
  const closeArgumentsBar = (): void => {
    argsOpened = null;
    setArgsCommand(null);
    setArgValues({});
  };
  /**
   * Cancel puts back the text the command token replaced, so the cancelled command is not left
   * ready to run on the next Send. Text typed since, and attachments, are kept.
   */
  const cancelArgumentsBar = (): void => {
    const opened = argsOpened;
    closeArgumentsBar();
    if (!opened || opened.key !== composerDraftKey()) return;
    const now = draft();
    if (now.parts === opened.parts) {
      props.session.updateCurrentDraft((prev) => undo(prev));
    } else if (draftTextOf(now) === opened.token) {
      props.session.updateCurrentDraft((prev) => replaceDraftText(prev, opened.priorText));
    }
  };
  // The bar and its command belong to the draft that opened them (a thread or a blank draft).
  let lastArgsDraftKey: string | undefined;
  createEffect(
    () => composerDraftKey(),
    (key) => {
      if (lastArgsDraftKey !== undefined && lastArgsDraftKey !== key) {
        closeArgumentsBar();
      }
      lastArgsDraftKey = key;
    },
  );
  const submitArgumentsBar = (): void => {
    const entry = argsCommand();
    if (!entry) return;
    const specs = entry.argumentsSchema ?? [];
    const values = applyArgumentDefaults(specs, argValues());
    if (missingArgumentNames(specs, values).length > 0) return;
    const args = specs
      .map((spec) => values[spec.name]?.trim() ?? '')
      .filter(Boolean)
      .join(' ');
    const result = entry.run?.({ args, text: `/${entry.command} ${args}`.trim(), values });
    closeArgumentsBar();
    if (result !== false) clearCommandText();
  };

  const clearDraftText = (): void => {
    props.session.updateCurrentDraft(() => createOrderedDraft(''));
  };
  /** Clears a run command's text; attachments stay (a command never sends them as a prompt). */
  const clearCommandText = (): void => {
    if (!draft().parts.some((part) => part.kind !== 'text')) {
      clearDraftText();
      return;
    }
    props.session.updateCurrentDraft((prev) => {
      const kept = prev.parts.filter((p) => p.kind !== 'text');
      return kept.length === 0
        ? createOrderedDraft('')
        : { ...prev, parts: kept, undoStack: [...prev.undoStack, prev.parts], redoStack: [] };
    });
  };
  /** Completes the draft to `/<command> ` (keeps the caret ready for arguments). */
  const completeSlashCommand = (index: number): void => {
    const match = slashMatches()[index];
    if (!match || match.entry.disabled) return;
    props.session.updateCurrentDraft(() => createOrderedDraft(`/${match.entry.command} `));
  };
  /**
   * Runs the registered command the whole draft invokes (other than `/rewind`, which keeps its
   * own guarded path). Returns true when handled; the draft is then cleared.
   */
  const runRegisteredCommand = (): boolean => {
    // An open `$ARGUMENTS` bar owns Send / Queue / Steer / Enter: run it with the values typed
    // there instead of re-parsing the draft text (which would reopen the bar and drop them).
    if (argsCommand()) {
      submitArgumentsBar();
      return true;
    }
    const text = commandText();
    const resolved = slashRegistry().resolve(text);
    if (!resolved || resolved.entry.id === 'rewind' || !resolved.entry.run) return false;
    const specs = resolved.entry.argumentsSchema ?? [];
    if (specs.length > 0) {
      const values = initialArgumentValues(specs);
      resolved.args
        .split(/\s+/)
        .filter(Boolean)
        .forEach((value, i) => {
          const spec = specs[i];
          if (spec) values[spec.name] = value;
        });
      if (missingArgumentNames(specs, values).length > 0) {
        // Declared variables still empty: open the inline `$ARGUMENTS` bar instead of running.
        openArgumentsBar(resolved.entry, resolved.args);
        return true;
      }
      const result = resolved.entry.run({
        args: resolved.args,
        text,
        values: applyArgumentDefaults(specs, values),
      });
      if (result === false) return false;
      clearCommandText();
      return true;
    }
    const result = resolved.entry.run({ args: resolved.args, text });
    if (result === false) return false;
    // A command never goes out as a prompt, even with attachments; those stay in the draft.
    clearCommandText();
    return true;
  };
  /** Picks a menu row: commands that take arguments complete; the rest run at once. */
  const pickSlashCommand = (index: number): void => {
    const match = slashMatches()[index];
    if (!match || match.entry.disabled) return;
    if (match.entry.argumentsSchema?.length) {
      openArgumentsBar(match.entry);
      return;
    }
    if (match.entry.acceptsArgs) {
      completeSlashCommand(index);
      return;
    }
    if (match.entry.id === 'rewind') {
      runRewindCommand();
      return;
    }
    const result = match.entry.run?.({ args: '', text: `/${match.entry.command}` });
    if (result !== false) clearDraftText();
  };
  /** Menu keyboard handling; returns true when the key was consumed. */
  const handleSlashMenuKey = (event: KeyboardEvent): boolean => {
    if (!slashMenuOpen()) return false;
    const count = slashMatches().length;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setSlashIndex((i) => (i + step + count) % count);
      return true;
    }
    if (event.key === 'Tab' && !event.shiftKey) {
      event.preventDefault();
      completeSlashCommand(slashIndex());
      return true;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      setSlashDismissedFor(rawDraftText());
      return true;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
      const match = slashMatches()[slashIndex()];
      // Exact, runnable, argument-free command typed out: let the normal Enter path run it.
      if (!match || (!match.entry.acceptsArgs && slashRegistry().resolve(draftPlainText()))) {
        return false;
      }
      event.preventDefault();
      pickSlashCommand(slashIndex());
      return true;
    }
    return false;
  };
  const [openAnnotation, setOpenAnnotationId] = createSignal<string>();
  /** The chip the popover belongs to while it animates out. */
  let lastAnnotation = '';
  const setOpenAnnotation = (id: string | undefined): void => {
    if (id) lastAnnotation = id;
    setOpenAnnotationId((open) => (open === id ? undefined : id));
  };
  // Removing the chip, sending or switching drafts closes its preview.
  const shownAnnotation = createMemo(
    () => draftAnnotations(draft()).find((part) => part.id === openAnnotation())?.annotation,
  );
  // In-flight guard: Enter key-repeat or a double click must not enqueue the same text twice.
  const [midStreamSending, setMidStreamSending] = createSignal(false);
  const sendMidStreamDraft = async (mode: SendQueueMode): Promise<void> => {
    // The send button and Enter share this path, so `/rewind` is caught here too.
    if (isRewindCommand() && props.onRewindTurn) {
      runRewindCommand();
      return;
    }
    // Registered `/` commands (e.g. `/spawn:<role>`) never go out as steer/queue prompts.
    if (runRegisteredCommand()) return;
    if (midStreamSending()) return;
    const sent = draft();
    const text = toPlainPrompt(sent);
    if (!text) return;
    const sentIdentity = midStreamDraftIdentity(sent);
    const sentIds = new Set(sent.parts.map((part) => part.id));
    // Resolve the thread before awaiting: a switch mid-flight must not edit another thread's draft.
    const threadId = props.session.activeThreadId();
    setMidStreamSending(true);
    try {
      const ok = await props.onSendMidStream?.(mode, text, sent);
      if (ok !== false) {
        // Cleared only if the words are still exactly what was sent (edits made meanwhile
        // survive); an attachment added while the send was in flight stays too.
        const clearSent = (prev: OrderedDraftState): OrderedDraftState => {
          // Compared without resolution metadata: a pill resolving while the send was in flight
          // must not keep the sent text in the draft (a resend would duplicate it).
          if (midStreamDraftIdentity(prev) !== sentIdentity) return prev;
          const kept = prev.parts.filter(
            (p) => p.kind !== 'text' && p.kind !== 'mention' && !sentIds.has(p.id),
          );
          if (kept.length === 0) return createOrderedDraft('');
          return {
            ...prev,
            parts: kept,
            undoStack: [...prev.undoStack, prev.parts],
            redoStack: [],
          };
        };
        if (props.session.updateDraftForThread) {
          props.session.updateDraftForThread(threadId, clearSent);
        } else {
          props.session.updateCurrentDraft(clearSent);
        }
      }
    } finally {
      setMidStreamSending(false);
    }
  };
  /**
   * `/rewind` targets the latest settled (completed or stopped) turn, never an open one. It clears
   * its command text (attachments stay).
   */
  const runRewindCommand = (): boolean => {
    if (!props.onRewindTurn) return false;
    if (activeOpenTurn()) {
      // The engine refuses rewind while a turn runs; say so instead of opening a doomed confirm.
      spawnToast('info', t('chat.error.threadBusy'));
      return true;
    }
    const turns = props.session.activeThread()?.turns ?? [];
    // With the engine's checkpoint list, target the latest settled turn that has captured edits
    // (others would rewind nothing); without it, the latest settled turn.
    const captured = props.checkpointTurnIds;
    const target = [...turns]
      .reverse()
      .find((turn) => turn.status !== 'open' && (!captured || captured.has(turn.turnId)));
    if (!target) {
      // Handled either way: `/rewind` must never fall through and reach the agent as a prompt
      // (the Enter path never sent it; the Send button used to).
      spawnToast('info', t('chat.rewind.nothingCaptured'));
      clearCommandText();
      return true;
    }
    void props.onRewindTurn(target.turnId);
    clearCommandText();
    return true;
  };
  const sendDraft = async () => {
    if (isRewindCommand() && runRewindCommand()) return;
    if (runRegisteredCommand()) return;
    const activeThreadId = props.session.activeThreadId();
    const refs = (props.quotedReferences ?? []).filter(
      (ref) => ref.threadId === undefined || ref.threadId === activeThreadId,
    );
    if (refs.length === 0) {
      return props.session.sendCurrentDraft(effortDisabled() ? 'default' : undefined);
    }
    const sentIds = refs.map((ref) => ref.id);
    const previousDraft = props.session.currentDraft();
    const preamble = formatQuotedReferencesForPrompt(refs);
    let preparedDraft: OrderedDraftState | undefined;
    props.session.updateCurrentDraft((prev) => {
      const firstTextIdx = prev.parts.findIndex((p) => p.kind === 'text');
      const next: OrderedDraftState =
        firstTextIdx >= 0
          ? {
              ...prev,
              parts: prev.parts.map((part, idx) =>
                idx === firstTextIdx && part.kind === 'text'
                  ? { ...part, text: `${preamble}${part.text}` }
                  : part,
              ),
            }
          : {
              ...prev,
              parts: [
                { kind: 'text', id: `quote-preamble-${Date.now()}`, text: preamble },
                ...prev.parts,
              ],
            };
      preparedDraft = next;
      return next;
    });
    const outcome = await props.session.sendCurrentDraft(effortDisabled() ? 'default' : undefined);
    let accepted = outcome === 'accepted';
    const reconcileOriginatingDraft = (current: OrderedDraftState): OrderedDraftState => {
      const isCleared =
        current.parts.length === 0 ||
        current.parts.every((p) => p.kind === 'text' && p.text.trim().length === 0);
      if (outcome === undefined && isCleared) {
        accepted = true;
        return current;
      }
      if (accepted) return current;
      // Restore `previousDraft` only when the send was not accepted AND nothing else
      // (user typing, refresh, or hydration) modified `preparedDraft` in the meantime.
      return current === preparedDraft ? previousDraft : current;
    };
    if (props.session.updateDraftForThread) {
      props.session.updateDraftForThread(activeThreadId, reconcileOriginatingDraft);
    } else if (props.session.activeThreadId() === activeThreadId) {
      props.session.updateCurrentDraft(reconcileOriginatingDraft);
    }
    if (accepted || outcome === 'unknown') {
      props.onConsumeQuotedReferences?.(sentIds);
    }
  };
  const pickerModels = createMemo(() => {
    const tab = tabById(pickerTabId());
    if (!tab?.available) return [];
    // Same tab as the one in use: reuse its catalog instead of building it a second time.
    return tab.id === currentTabId() ? currentCatalog() : catalogFor(tab);
  });
  // Models whose harness or route takes a reasoning level offer every level beside the picker.
  const pickerRows = createMemo(() => pickerModels().map(withEfforts));
  const pickerHarnesses = createMemo<readonly PickerHarness[]>(() =>
    visibleTabs().map((tab) => ({
      id: tab.id,
      name: tab.name,
      icon: <HarnessIcon id={tab.id} />,
      inUse: tab.id === currentTabId(),
      ...(tab.available ? {} : { unavailable: t('chat.composer.harnessUnavailable') }),
    })),
  );
  const selectModel = (tabId: string, modelId: string, providerId?: string): void => {
    const tab = tabById(tabId);
    if (!tab?.available) return;
    // Picking a model on another tab switches the route / harness for the next turn (R4g).
    const normalizedModelId = modelId === HARNESS_DEFAULT_MODEL ? null : modelId;
    // One batch: each session setter flushes on its own, which would let the provider-follow effect
    // below observe the new harness with the old provider and rebind mid-selection.
    withoutSyncFlush(() => {
      if (tab.route !== props.session.route()) props.session.setRoute(tab.route);
      if (tab.route === 'acp' && tab.harnessId) props.session.setSelectedHarnessId(tab.harnessId);
      props.session.setModelSelection(
        { modelId: normalizedModelId, providerId },
        {
          route: tab.route,
          harnessId: tab.harnessId ?? null,
        },
      );
      props.session.setDefaultNewSession?.({
        route: tab.route,
        harnessId: tab.route === 'acp' ? (tab.harnessId ?? null) : null,
        modelId: normalizedModelId,
        providerId: providerId ?? null,
      });
    });
    syncFlush();

    setPickerOpen(false);
  };
  // Follow the current endpoint if its binding changes in Settings.
  createEffect(
    () => {
      const provider = providers().find((entry) => entry.providerId === props.session.providerId());
      const modelId = props.session.modelId();
      if (
        !provider ||
        (provider.kind !== 'custom' && provider.providerId !== 'openrouter') ||
        modelId === null
      )
        return null;
      const tabId = provider.useWith;
      if (!tabId || tabId === 'direct') return null;
      if (tabId === currentTabId()) return null;
      return { tabId, modelId, providerId: provider.providerId };
    },
    (target) => {
      if (target) selectModel(target.tabId, target.modelId, target.providerId);
    },
  );
  const toggleFavorite = (tabId: string, modelId: string, providerId?: string): void => {
    const tab = tabById(tabId);
    if (!tab) return;
    const catalog = tab.id === pickerTabId() ? pickerModels() : catalogFor(tab);
    const model = catalog.find(
      (entry) => entry.modelId === modelId && entry.providerId === providerId,
    );
    if (!model) return;
    if (model.routeId && props.models?.toggleRegistryFavorite) {
      props.models.toggleRegistryFavorite(model.routeId);
      return;
    }
    props.session.setLocalFavorite(modelId, !model.favorite, {
      route: tab.route,
      harnessId: tab.harnessId ?? null,
    });
  };
  const permissionMenu: IconPillMenuGroup<ChatPermission> = {
    get sectionLabel() {
      return t('chat.composer.permission.label');
    },
    get value() {
      return chatPermission(props.session.permission() ?? 'ask');
    },
    get options() {
      return permissionOptions(t);
    },
    onChange: (value) => props.session.setPermission(value),
  };
  const presetMenu: IconPillMenuGroup<string> = {
    get sectionLabel() {
      return t('chat.composer.presetLabel');
    },
    get value() {
      return props.session.preset();
    },
    get options() {
      return (props.session.agents?.() ?? BUILTIN_AGENTS).map((agent) => ({
        value: agent.id,
        label: agent.name,
        tone: AGENT_TONES[agent.color],
        ...(agent.note ? { hint: agent.note } : {}),
      }));
    },
    onChange: (value) => props.session.setPreset(value),
  };
  const overflowGroups: readonly IconPillMenuGroup<string>[] = [permissionMenu, presetMenu];

  // Mod+T opens the effort popover, and steps to the next level while it is open (spec Q4).
  createHotkey(
    appHotkeys['composer.effort'],
    (event) => {
      if (focusInBrowserPane(event.target)) return;
      if (effortOpen()) {
        props.session.setEffort(nextEffortLevel(props.session.effort(), currentModel()));
      } else {
        setPickerOpen(false);
        setEffortOpen(true);
      }
    },
    () => ({ enabled: !effortDisabled() }),
  );

  // Modifier-hold indicator for steer-vs-queue hint (widget affordance, not a command hotkey).
  createEffect(
    () => undefined,
    () => {
      const onCtrlDown = (event: KeyboardEvent): void => {
        if (event.key === 'Control' || event.key === 'Meta') setCtrlHeld(true);
      };
      const onCtrlUp = (event: KeyboardEvent): void => {
        if (event.key === 'Control' || event.key === 'Meta') setCtrlHeld(false);
      };
      // A keyup that lands after the window lost focus (Alt+Tab) never arrives: reset on blur.
      const resetCtrl = (): void => {
        setCtrlHeld(false);
      };
      const onVisibility = (): void => {
        if (document.visibilityState !== 'visible') setCtrlHeld(false);
      };
      window.addEventListener('keydown', onCtrlDown);
      window.addEventListener('keyup', onCtrlUp);
      window.addEventListener('blur', resetCtrl);
      document.addEventListener('visibilitychange', onVisibility);
      return () => {
        window.removeEventListener('keydown', onCtrlDown);
        window.removeEventListener('keyup', onCtrlUp);
        window.removeEventListener('blur', resetCtrl);
        document.removeEventListener('visibilitychange', onVisibility);
      };
    },
  );

  // ---- Dictation (R8): final transcripts go in at the caret, else at the end of the draft ----
  const dictation = useDictation((transcript) => {
    const text = transcript.trim();
    if (!text) return;
    props.session.updateCurrentDraft((prev) => {
      const pos = activePos();
      if (pos) return insertTextAt(prev, ` ${text}`, pos);
      const lastIndex = prev.parts.length - 1;
      const last = prev.parts[lastIndex];
      return last?.kind === 'text'
        ? insertTextAt(prev, last.text ? ` ${text}` : text, {
            partIndex: lastIndex,
            offset: last.text.length,
          })
        : insertTextAt(prev, text, { partIndex: prev.parts.length, offset: 0 });
    });
  });

  const contextStats = () => {
    const turns = props.session.activeThread()?.turns ?? [];
    let chars = 0;
    for (const turn of turns) {
      chars += turn.prompt.length + turn.assistantText.length + turn.thoughtText.length;
    }
    for (const part of draft().parts) {
      if (part.kind === 'text') {
        chars += part.text.length;
      }
    }
    const usedTokens = Math.max(1200, Math.round(chars / 4));
    const pct = Math.min(100, Math.max(1, Math.round((usedTokens / DEFAULT_CONTEXT_LIMIT) * 100)));
    const dashOffset = CONTEXT_RING_CIRCUMFERENCE * (1 - pct / 100);
    return { usedTokens, pct, dashOffset };
  };
  const contextLabel = () =>
    t('chat.composer.contextLabel', {
      used: formatCompactTokens(contextStats().usedTokens),
      limit: formatCompactTokens(DEFAULT_CONTEXT_LIMIT),
      pct: contextStats().pct,
    });

  const handleGlobalKeyDown = (event: KeyboardEvent): void => {
    if (isIMECompositionEvent(event)) {
      return;
    }
    const triggerKey = triggers.handleKey(event);
    if (triggerKey.type === 'pick') {
      pickTrigger(triggerKey.candidate);
      return;
    }
    if (triggerKey.type === 'handled') return;
    if (handleSlashMenuKey(event)) return;
    // Expanded snippet: Tab jumps to the next `{{variable}}` tab-stop.
    if (event.key === 'Tab' && !event.shiftKey && event.target instanceof HTMLTextAreaElement) {
      const el = event.target;
      if (el.value.includes('{{')) {
        const stop = nextTabStop(el.value, el.selectionEnd ?? 0);
        if (stop) {
          event.preventDefault();
          el.setSelectionRange(stop[0], stop[1]);
          return;
        }
      }
    }
    const mod = isModKey(event);
    if (mod && !event.shiftKey && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      props.session.updateCurrentDraft(undo);
      return;
    }
    if (
      (mod && event.key.toLowerCase() === 'y') ||
      (mod && event.shiftKey && event.key.toLowerCase() === 'z')
    ) {
      event.preventDefault();
      props.session.updateCurrentDraft(redo);
      return;
    }
    // The other OS's modifier (Ctrl on macOS, Meta elsewhere) is not a shortcut, and never sends.
    const strayMod = !mod && (event.ctrlKey || event.metaKey);
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !strayMod) {
      // Slash commands are intercepted before the mid-stream branch so `/rewind` is never sent
      // to the agent as a steer/queue prompt. While a turn runs, the rewind confirm surfaces the
      // engine's `thread_busy` instead of silently queueing the text.
      if (isRewindCommand() && props.onRewindTurn) {
        event.preventDefault();
        runRewindCommand();
        return;
      }
      if (runRegisteredCommand()) {
        event.preventDefault();
        return;
      }
      if (activeOpenTurn() && canSendDraft(draft())) {
        event.preventDefault();
        // Attachments alone don't interrupt a running turn: the button is still Stop then.
        if (!draftHasWords(draft())) return;
        const mode = mod ? alternateMidStreamMode() : defaultMidStreamMode();
        void sendMidStreamDraft(mode);
        return;
      }
      if (!mod && canSendCurrent()) {
        event.preventDefault();
        void sendDraft();
      }
    }
  };

  const handlePaste = (event: ClipboardEvent, pos: DraftPosition): void => {
    const files = event.clipboardData?.files;
    if (!files || files.length === 0) return;
    const supported = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
    let handled = false;
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      if (!file) continue;
      if (!(supported as readonly string[]).includes(file.type)) continue;
      handled = true;
      const mediaType = file.type as (typeof supported)[number];
      void props.session.attachImageAsync({
        mediaType,
        width: 120,
        height: 80,
        label: file.name || 'pasted.png',
        pos,
        readBase64: async () => bytesToBase64(new Uint8Array(await file.arrayBuffer())),
      });
    }
    if (handled) {
      event.preventDefault();
    }
  };

  let fileInputRef: HTMLInputElement | undefined;

  const hasGitRepo = (): boolean =>
    Boolean(props.workspaceSession?.activeWorktreePath() || props.workspaceSession?.gitStatus());
  const activeRepoBranch = (): string => props.workspaceSession?.gitStatus()?.branch ?? 'HEAD';
  const otherSessions = () => {
    const currentId = props.session.activeThreadId();
    return props.session.threads().filter((item) => item.threadId !== currentId);
  };

  const attachLocalFile = (file: globalThis.File): void => {
    const supported = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
    const isImage = supported.includes(file.type as (typeof supported)[number]);
    if (isImage && typeof FileReader !== 'undefined') {
      if (file.size > MAX_LOCAL_IMAGE_BYTES) {
        spawnToast('error', t('chat.composer.partFailed', { code: 'too_large' }));
        return;
      }
      const reader = new FileReader();
      reader.addEventListener('load', () => {
        if (typeof reader.result !== 'string') return;
        const comma = reader.result.indexOf(',');
        const contentBase64 = comma >= 0 ? reader.result.slice(comma + 1) : '';
        if (!contentBase64) return;
        void props.session.attachImageAsync({
          mediaType: file.type as (typeof supported)[number],
          width: 1,
          height: 1,
          contentBase64,
          label: file.name,
          pos: activePos(),
        });
      });
      reader.readAsDataURL(file);
      return;
    }
    props.session.updateCurrentDraft((prev) =>
      attachForgeRef(
        prev,
        { refId: `file:${file.name}`, label: file.name, kindTag: 'file' },
        activePos(),
      ),
    );
  };

  /**
   * Attaches chosen files (picked or dropped) by path.
   * A picked png / jpeg / webp / gif becomes the same image part a paste makes when the picker can
   * read its bytes (`pickFile.readBytes`); every other file, or an image it cannot read, is a
   * `file:<path>` reference.
   *
   * The draft and caret are captured on click, before the picker and the byte read are awaited,
   * and both the image and the reference fallback go into that draft even if the person switched
   * sessions meanwhile. When that draft is gone, or the session cannot address it by key (a
   * test double) and another draft is showing, nothing is attached.
   */
  const attachPathsFrom = async (choose: () => Promise<readonly string[]>): Promise<void> => {
    const pickFile = props.pickFile;
    if (!pickFile) return;
    const session = props.session;
    const targetKey = session.currentDraftKey?.();
    const targetThreadId = session.activeThreadId();
    const targetPos = activePos();
    const targetIsShowing = (): boolean =>
      targetKey !== undefined
        ? session.currentDraftKey?.() === targetKey
        : session.activeThreadId() === targetThreadId;
    // The live caret while the target draft is still showing, else the one captured on click.
    const targetCaret = (): DraftPosition | undefined =>
      targetIsShowing() ? activePos() : targetPos;
    const updateTarget = (updater: (prev: OrderedDraftState) => OrderedDraftState): void => {
      if (targetKey !== undefined && session.updateDraftForKey) {
        session.updateDraftForKey(targetKey, updater);
      } else if (targetIsShowing()) {
        session.updateCurrentDraft(updater);
      }
    };

    const attachPath = async (picked: string): Promise<void> => {
      const base = picked.split(/[\\/]/).pop() || picked;
      const mediaType = imageMediaTypeForPath(picked);
      if (mediaType && pickFile.readBytes) {
        let bytes: Uint8Array | null = null;
        try {
          bytes = await pickFile.readBytes(picked);
        } catch {
          bytes = null;
        }
        if (bytes && bytes.byteLength > MAX_LOCAL_IMAGE_BYTES) {
          spawnToast('error', t('chat.composer.partFailed', { code: 'too_large' }));
          return;
        }
        if (bytes && bytes.byteLength > 0) {
          if (targetKey === undefined && !targetIsShowing()) return;
          void session.attachImageAsync({
            mediaType,
            width: 1,
            height: 1,
            contentBase64: bytesToBase64(bytes),
            label: base,
            pos: targetCaret(),
            ...(targetKey !== undefined ? { draftKey: targetKey } : {}),
          });
          return;
        }
      }
      const pos = targetCaret();
      updateTarget((prev) =>
        attachForgeRef(prev, { refId: `file:${picked}`, label: base, kindTag: 'file' }, pos),
      );
    };
    // One after the other, so they land in the order they were chosen.
    for (const path of await choose()) await attachPath(path);
  };

  const handleAttachFileClick = async (): Promise<void> => {
    const pickFile = props.pickFile;
    if (!pickFile) {
      fileInputRef?.click();
      return;
    }
    await attachPathsFrom(async () => {
      // No extension filter: Attach file takes any file (the picker's default is theme JSON).
      const picked = await pickFile(t('chat.composer.attachFile'), '*', { extensions: [] });
      return picked ? [picked] : [];
    });
  };

  /** Files dropped anywhere on the main chat go into its draft, at the caret. */
  const draggingFiles = createFileDropTarget({
    source: () => props.pickFile?.fileDrags,
    zone: () => composerShell?.closest('[data-chat-main]') ?? composerShell,
    onDrop: (paths) => {
      void attachPathsFrom(async () => paths);
      focusMessageBox();
    },
  });

  /** The dock's input: the caller's, else the latest turn's plan while it runs or has steps left. */
  const planDock = createMemo((): ComposerPlanDockProps | null => {
    if (props.plan) return props.plan.entries.length > 0 ? props.plan : null;
    const turn = props.session.activeThread()?.turns.at(-1);
    const entries = turn?.plan ?? [];
    if (entries.length === 0) return null;
    const live = turn?.status === 'open';
    if (!live && entries.every((entry) => entry.status === 'completed')) return null;
    return { entries, live };
  });

  return (
    <section data-composer="true" class="ura-chat-composer shrink-0">
      <Show
        when={
          props.contextSession?.preflight() &&
          props.contextSession.preflight()?.transitionKind === 'cross_provider' &&
          (props.contextSession.preflight()?.estimatedReplayTokens ?? 0) > 0
            ? props.contextSession.preflight()
            : null
        }
      >
        {(preflight) => {
          const modeLabel = () =>
            preflight().mode === 'lean'
              ? t('chat.composer.switchPill.toggleLean')
              : t('chat.composer.switchPill.toggleFull');
          const nextMode = () => (preflight().mode === 'lean' ? 'full' : 'lean');
          return (
            <div role="status" class="ura-chat-column ura-switch-pill">
              <span class="truncate">
                {t('chat.composer.switchPill.summary', {
                  tokens: formatReplayTokens(preflight().estimatedReplayTokens),
                  mode: modeLabel(),
                })}
              </span>
              <div class="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  class="ura-switch-pill-action"
                  onClick={() => props.session.setSwitchReplayOverride(nextMode())}
                >
                  {nextMode() === 'full'
                    ? t('chat.composer.switchPill.toggleFull')
                    : t('chat.composer.switchPill.toggleLean')}
                </button>
                <Show when={preflight().canCompactNow}>
                  <button
                    type="button"
                    class="ura-switch-pill-action"
                    disabled={props.contextSession?.compacting()}
                    onClick={() => {
                      const tid = props.session.activeThreadId();
                      if (tid) void props.contextSession?.compactThread(tid);
                    }}
                  >
                    <ShimmerText active={Boolean(props.contextSession?.compacting())}>
                      {props.contextSession?.compacting()
                        ? t('chat.composer.switchPill.compacting')
                        : t('chat.composer.switchPill.compact')}
                    </ShimmerText>
                  </button>
                </Show>
              </div>
            </div>
          );
        }}
      </Show>

      {/* No usable harness: a docked notice attached above the composer, never inside the input. */}
      <Show when={noHarnessEnabled()}>
        <div class="ura-chat-column ura-chat-composer-dock">
          <InlineAlert
            tone="warning"
            variant="docked"
            message={t('chat.composer.noHarnesses')}
            action={
              props.models?.onOpenHarnesses ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => props.models?.onOpenHarnesses?.()}
                >
                  {t('providers.binding.openHarnesses')}
                </Button>
              ) : undefined
            }
          />
        </div>
      </Show>

      <Show when={props.clipboardError}>
        {(watcher) => (
          <ClipboardErrorChip
            candidate={watcher().candidate()}
            onAttach={attachClipboardError}
            onDismiss={() => watcher().dismiss()}
          />
        )}
      </Show>

      {/* The plan: a docked tab on the shell's top edge, collapsed to the step in progress. */}
      <Show when={planDock()}>
        {(plan) => (
          <div class="ura-chat-column ura-chat-composer-dock">
            <ComposerPlanDock {...plan()} />
          </div>
        )}
      </Show>

      {/* Floating composer (design guide 4.3): textarea on top, icon-pill toolbar below. */}
      <div class="ura-chat-column ura-chat-composer-shell" ref={(el) => (composerShell = el)}>
        <FileDropHint show={draggingFiles()} label={t('chat.composer.dropFiles')} />
        <ComposerTriggerPopover
          open={triggers.open()}
          prefix={triggers.active()?.prefix ?? null}
          candidates={triggers.candidates()}
          activeIndex={triggers.activeIndex()}
          anchorEl={() => composerShell}
          onHover={triggers.setActiveIndex}
          onPick={pickTrigger}
          onClose={() => triggers.dismiss()}
        />
        {/* Queued follow-ups: an inset list at the top of the box, above where you type. */}
        <Show when={props.queuedFollowUps}>{(queue) => <QueuedFollowUpStrip {...queue()} />}</Show>
        <Show when={argsCommand()}>
          {(entry) => (
            <ComposerArgumentsBar
              command={entry().command}
              specs={entry().argumentsSchema ?? []}
              values={argValues()}
              onChange={(name, value) => setArgValues((prev) => ({ ...prev, [name]: value }))}
              onSubmit={submitArgumentsBar}
              onCancel={cancelArgumentsBar}
            />
          )}
        </Show>
        <SlashCommandMenu
          open={slashMenuOpen()}
          matches={slashMatches()}
          activeIndex={slashIndex()}
          anchorEl={() => composerShell}
          onHover={setSlashIndex}
          onPick={pickSlashCommand}
          onClose={() => setSlashDismissedFor(rawDraftText())}
        />
        {/* Quoted GenUI blocks: inline chips at the start of the draft, hover/focus shows the comment. */}
        <GenUiReferenceChips
          references={props.quotedReferences ?? []}
          onRemove={(id) => props.onRemoveQuotedReference?.(id)}
        />
        {/* One message box: text and attachment chips share one flow, chips at the caret. */}
        <ComposerInlineEditor
          draft={draft()}
          draftKey={composerDraftKey()}
          onUpdateDraft={(updater) => props.session.updateCurrentDraft(updater)}
          onActivePosChange={setActivePos}
          onPaste={handlePaste}
          onKeyDown={handleGlobalKeyDown}
          argHint={slashArgumentHint(slashRegistry(), draft().parts, argsCommand() !== null)}
          onUnwrapMention={unwrapMention}
          onOpenAnnotation={setOpenAnnotation}
          onOpenMention={(partId, anchor) => {
            const opening = openMention()?.partId !== partId;
            setOpenMention(opening ? { partId, anchor } : null);
            // The file may have changed since it was picked. A chip with its own content stays as it is.
            const part = draftMentions(draft()).find((p) => p.id === partId);
            if (opening && part && part.content === undefined) resolveMention(partId, part.ref);
          }}
          commandMenu={
            triggers.open()
              ? {
                  open: true,
                  listboxId: TRIGGER_MENU_ID,
                  activeOptionId: triggerOptionId(triggers.activeIndex()),
                }
              : {
                  open: slashMenuOpen(),
                  listboxId: SLASH_MENU_ID,
                  activeOptionId:
                    slashMatches().length > 0 ? slashOptionId(slashIndex()) : undefined,
                }
          }
        />
        <AnnotationChipPopover
          annotation={shownAnnotation()}
          anchor={() =>
            composerShell?.querySelector<HTMLElement>(
              `[data-ref-kind="browser_annotation"][${CHIP_ATTR}="${openAnnotation() ?? lastAnnotation}"] button`,
            ) ?? composerShell
          }
          readImage={props.session.readImage}
          onSave={(id, comment) =>
            props.session.updateCurrentDraft((prev) => setAnnotationComment(prev, id, comment))
          }
          onClose={() => setOpenAnnotation(undefined)}
        />

        <MentionChipPopover
          part={openMentionPart()?.github ? undefined : openMentionPart()}
          anchor={() => openMention()?.anchor}
          onClose={() => setOpenMention(null)}
        />
        <Show when={openMention()} keyed>
          {(open) => (
            <Show when={githubChipPart()}>
              {(part) => (
                <GithubChipMenu
                  mention={part()}
                  anchor={open.anchor}
                  onClose={() => setOpenMention(null)}
                  onChange={(read, include) => {
                    const github = part().github;
                    if (!github) return;
                    props.session.updateCurrentDraft((prev) =>
                      setMentionResolution(prev, open.partId, {
                        tokenCount: read.tokens,
                        secretWarnings: read.masked,
                        content: read.content,
                        github: { ...github, include },
                      }),
                    );
                  }}
                />
              )}
            </Show>
          )}
        </Show>

        <Show when={hasPendingOrFailedImages(draft())}>
          <p role="alert" class="ura-chat-composer-note text-safety-error-fg">
            {t('chat.composer.pendingImagesBlocked')}
          </p>
        </Show>

        <Show when={currentMissingKey()}>
          {(key) => (
            <div
              role="status"
              class="ura-chat-composer-note flex items-baseline gap-2 text-fg-muted"
            >
              <span class="truncate" title={t('chat.composer.missingKey', { label: key().label })}>
                {t('chat.composer.missingKey', { label: key().label })}
              </span>
              <Show when={props.models?.onAddProvider}>
                <button
                  type="button"
                  class="ura-chat-note-link"
                  onClick={() => props.models?.onAddProvider?.()}
                >
                  {t('chat.composer.openProviders')}
                </button>
              </Show>
            </div>
          )}
        </Show>

        <div class="ura-chat-composer-toolbar">
          {/* Left: pill dock (attach, permissions, colored agent mode). */}
          <div class="ura-chat-composer-actions ura-cmp-dock">
            {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: Solid 2.0 uses lowercase tabindex={-1} */}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              class="sr-only"
              tabindex={-1}
              aria-hidden="true"
              onChange={(ev) => {
                const files = ev.currentTarget.files;
                if (!files) return;
                for (let i = 0; i < files.length; i += 1) {
                  const file = files.item(i);
                  if (file) attachLocalFile(file);
                }
                ev.currentTarget.value = '';
              }}
            />
            <ComposerAttachMenu
              otherSessions={otherSessions()}
              hasGitRepo={hasGitRepo()}
              activeRepoBranch={activeRepoBranch()}
              onAttachFileClick={handleAttachFileClick}
              onAttachSession={(item) => {
                props.session.updateCurrentDraft((prev) =>
                  attachForgeRef(
                    prev,
                    { refId: `session:${item.threadId}`, label: item.title, kindTag: 'session' },
                    activePos(),
                  ),
                );
              }}
              onAttachGithub={(first) => {
                // The window gives the focus back to where it was, and typing goes on in the message.
                focusMessageBox();
                openGithubAttach({ first, onAttach: attachGithub });
              }}
            />

            <div class="ura-chat-composer-settings">
              <IconPillMenu<ChatPermission>
                {...permissionMenu}
                icon={permissionIcon}
                label={permissionMenu.sectionLabel}
                placement="up"
                align="start"
              />
            </div>
            <ComposerContextRing
              label={contextLabel()}
              circumference={CONTEXT_RING_CIRCUMFERENCE}
              dashOffset={contextStats().dashOffset}
            />
            <div class="ura-chat-composer-mode">
              <IconPillMenu<string>
                {...presetMenu}
                icon={<span aria-hidden="true" />}
                triggerMode="text"
                tintedTrigger
                label={presetMenu.sectionLabel}
                sectionLabel={t('chat.composer.mode.label')}
                placement="up"
                align="start"
              />
            </div>
            <div class="ura-chat-composer-overflow">
              <IconPillMenu
                groups={overflowGroups}
                icon={<Ellipsis aria-hidden="true" />}
                label={`${permissionMenu.sectionLabel} · ${presetMenu.sectionLabel}`}
                placement="up"
                align="start"
              />
            </div>
          </div>

          <div class="ura-chat-composer-controls">
            <ModelEffortCapsule
              harnesses={pickerHarnesses()}
              activeHarnessId={pickerTabId()}
              onSelectTab={setPickerTabId}
              models={pickerRows()}
              selectedModelId={pickerTabId() === currentTabId() ? currentModelId() : undefined}
              selectedProviderId={props.session.providerId() ?? undefined}
              onSelectModel={selectModel}
              onToggleFavorite={toggleFavorite}
              onAddProvider={() => {
                setPickerOpen(false);
                props.models?.onAddProvider?.();
              }}
              onOpenProviders={
                props.models?.onOpenProviders
                  ? () => {
                      setPickerOpen(false);
                      props.models?.onOpenProviders?.();
                    }
                  : undefined
              }
              onOpenHarnesses={
                props.models?.onOpenHarnesses
                  ? () => {
                      setPickerOpen(false);
                      props.models?.onOpenHarnesses?.();
                    }
                  : undefined
              }
              modelName={currentModel()?.displayName}
              effortLevels={currentModel()?.reasoningLevels}
              effort={effortIndexOf(props.session.effort())}
              onEffortChange={(index) => props.session.setEffort(effortIdAt(index))}
              effortDisabled={effortDisabled()}
              pickerOpen={pickerOpen()}
              effortOpen={effortOpen()}
              setPickerOpen={(open) => {
                if (open) setPickerTabId(currentTabId());
                setPickerOpen(open);
              }}
              setEffortOpen={setEffortOpen}
            />

            <MicButton dictation={dictation} />

            <ComposerSendButton
              activeOpenTurnId={activeOpenTurn()?.turnId ?? null}
              isAcpUnavailable={isAcpUnavailable()}
              canSendCurrent={canSendCurrent()}
              canSendMidStream={draftHasWords(draft()) && canSendDraft(draft())}
              effectiveMidStreamMode={effectiveMidStreamMode()}
              defaultMidStreamMode={defaultMidStreamMode()}
              midStreamSending={midStreamSending()}
              onSendDraft={() => {
                void sendDraft();
              }}
              onStopActiveTurn={(turnId) => {
                void props.session.stopActiveTurn(turnId);
              }}
              onSendMidStream={(mode) => {
                void sendMidStreamDraft(mode);
              }}
            />
          </div>
        </div>
      </div>
      {/* A row right under the shell, inside the composer's own bottom padding (e.g. the draft target). */}
      <Show when={props.belowShell}>
        <div class="ura-chat-column">{props.belowShell}</div>
      </Show>
    </section>
  );
}
