import type { JSX } from '@solidjs/web';
import type { PendingApprovalItem } from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show, untrack } from 'solid-js';
import type { ChatSession, HydratedTurn } from '../../lib/chat-session';
import { type CopyFeedback, createCopyFeedback } from '../../lib/copy-feedback';
import { formatAnchoredPassageQuote, type PassageAnchor } from '../../lib/passage-anchor';
import {
  getOrCreateSideModelSelection,
  type SideModelSelection,
  type SideThreadSendSelection,
  type SideThreadStore,
} from '../../lib/side-thread';
import { InlineAlert } from '../../primitives/controls/InlineAlert';
import { SmartScrollArea } from '../../primitives/controls/SmartScrollArea';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  CornerDownLeft,
  MessageSquare,
  MessageSquareQuote,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from '../../primitives/icon';
import { Button } from '../primitives';
import { usePrimitiveTranslate } from '../primitives/shared';
import type { ComposerModelSource } from './Composer';
import { HarnessIcon } from './composer/harness-icons';
import { SideChatComposer } from './SideChatComposer';
import { SideChatModelCapsule } from './SideChatModelCapsule';
import { ThinkingBlock } from './thinking/ThinkingBlock';
import { MarkdownReplyBody } from './timeline/MarkdownReplyBody';

export interface SideChatPaneProps {
  readonly store: SideThreadStore;
  /** `quote`: anchored to a passage from Main; `parallel`: its own side thread. */
  readonly variant: 'quote' | 'parallel';
  /** Quote mode: the passage pulled out of Main (reactive). */
  readonly anchor?: PassageAnchor | null;
  /** Optional explicit header title; defaults to the variant's localized title (or the thread title). */
  readonly heading?: string;
  /** Fallback send-side fields when no `session` is provided (e.g. isolated unit tests). */
  readonly selection?: () => SideThreadSendSelection;
  /** Optional explicit sandboxed model selection; defaults to a per-store sandboxed selection. */
  readonly modelSelection?: SideModelSelection;
  /** Read-only catalog source (harnesses, picker preferences, favorites) for the model capsule. */
  readonly session?: ChatSession;
  /** Provider-registry hooks for the model capsule (same source as the main composer). */
  readonly models?: ComposerModelSource;
  /** Quote mode: compile the side thread into a turn on the main chat. */
  readonly onPromote?: () => void;
  /** Quote mode: discard the side thread and its quoted passage. */
  readonly onDiscard?: () => void;
  /** Parallel mode: start a fresh side thread. */
  readonly onNewThread?: () => void;
}

/**
 * @primitive SideChatPane
 * @invariants
 * - Domain view mounted strictly inside `shellRightPaneRegistry` (`'side-chat'`, `'parallel-chat'`); owns zero
 *   pane shell, tab strip, or resize chrome — `<RightSplitHost />` + `<PaneTabBar />` provide those.
 * - One clean conversation grammar shared by quote (`'quote'`) and parallel (`'parallel'`) side chats:
 *   icon-led single-row header with icon-only actions (no pill-badge or text-button clutter), collapsible
 *   quoted-passage card in quote mode, main-chat `<ThinkingBlock />` + `<MarkdownReplyBody />` + footer,
 *   and a unified `<SideChatComposer />` carrying a sandboxed `<SideChatModelCapsule />` per store.
 * - Composes strictly from primitives (`<SmartScrollArea />`, `<Button />`, `<InlineAlert />`,
 *   `<MarkdownReplyBody />`, `<ThinkingBlock />`, `<SideChatComposer />`, `<SideChatModelCapsule />`,
 *   and `<Icon />`).
 * @consumers `AppShell.tsx` (`shellRightPaneRegistry` `'side-chat'`, `'parallel-chat'`, `chat` fallback)
 */
export function SideChatPane(props: SideChatPaneProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [draft, setDraft] = createSignal('');
  const [quoteCollapsed, setQuoteCollapsed] = createSignal(false);
  const copy = createCopyFeedback();

  // Each SideThreadStore gets its own sandboxed model/effort selection seeded once from Main.
  const sandboxedModel = createMemo<SideModelSelection | undefined>(() => {
    if (props.modelSelection) return props.modelSelection;
    const session = props.session;
    if (!session) return undefined;
    return getOrCreateSideModelSelection(props.store, () =>
      untrack(() => ({
        route: session.route(),
        harnessId: session.route() === 'acp' ? session.selectedHarnessId() : null,
        modelId: session.modelId(),
        providerId: session.providerId(),
        effort: session.effort(),
      })),
    );
  });

  const effectiveSelection = (): SideThreadSendSelection | undefined => {
    const local = sandboxedModel();
    if (local) {
      return local.toSendSelection({
        presetId: props.session?.preset(),
        permission: props.session?.permission(),
      });
    }
    return props.selection?.();
  };

  const turns = () => props.store.turns();
  const hasOpenTurn = () => turns().some((turn) => turn.status === 'open');
  const quotePrefix = createMemo(() => {
    const anchor = props.anchor;
    return props.variant === 'quote' && anchor ? formatAnchoredPassageQuote(anchor) : '';
  });
  const firstTurnId = () => turns()[0]?.turnId;
  const displayPrompt = (turn: HydratedTurn): string => {
    const prefix = quotePrefix();
    if (prefix && turn.turnId === firstTurnId() && turn.prompt.startsWith(prefix)) {
      return turn.prompt.slice(prefix.length);
    }
    return turn.prompt;
  };
  const harnessName = (id: string | null): string | undefined => {
    if (!id || !props.session) return undefined;
    return props.session.harnesses().find((harness) => harness.harnessId === id)?.displayName;
  };

  const threadTitle = createMemo(() =>
    props.variant === 'parallel' ? t('sideChat.parallelTitle') : t('sideChat.quoteTitle'),
  );
  // Open a thread on first mount (and again after a reset). Opening lands in a microtask because
  // the store writes synced signals, and a flush inside an effect apply is a no-op (Solid dev guard).
  createEffect(
    () => ({ threadId: props.store.threadId(), title: threadTitle() }),
    ({ threadId, title }) => {
      if (threadId !== null) return;
      queueMicrotask(() => {
        if (props.store.threadId() === null) void props.store.open(title);
      });
    },
  );

  // Reset quote collapse when a new passage anchor is attached.
  createEffect(
    () => props.anchor,
    () => {
      setQuoteCollapsed(false);
    },
  );

  const handleSend = (): void => {
    if (props.store.threadId() === null) return;
    const rawDraft = draft();
    const text = rawDraft.trim();
    if (!text) return;
    const prefix = turns().length === 0 ? quotePrefix() : '';
    setDraft('');
    void props.store.send(prefix ? `${prefix}${text}` : text, effectiveSelection()).then((ok) => {
      if (!ok) {
        setDraft((current) => (current.length === 0 ? rawDraft : current));
      }
    });
  };

  const errorText = (): string | null => {
    const code = props.store.errorCode();
    if (code === null) return null;
    switch (code) {
      case 'key_required':
        return t('chat.error.keyRequired');
      case 'not_found':
        return t('chat.error.notFound');
      case 'harness_unavailable':
        return t('chat.error.harnessUnavailable');
      case 'prompt_blocked':
        return t('chat.error.promptBlocked');
      case 'thread_busy':
        return t('chat.error.threadBusy');
      case 'send_stopped':
        return t('chat.error.sendStopped');
      default:
        return t('chat.error.generic', { code });
    }
  };

  const placeholder = (): string =>
    props.variant === 'parallel'
      ? t('sideChat.parallelPlaceholder')
      : t('sideChat.quotePlaceholder');

  const watchKey = (): string => {
    const streaming = props.store.streamingText();
    const reasoning = props.store.streamingReasoning();
    const sizes = Object.values(streaming).reduce((sum, text) => sum + text.length, 0);
    const thoughtSizes = Object.values(reasoning).reduce((sum, text) => sum + text.length, 0);
    return `${turns().length}:${sizes}:${thoughtSizes}:${props.store.pendingApprovals().length}`;
  };

  const quoteToggleLabel = (): string =>
    quoteCollapsed()
      ? t('subagents.inspector.expandCard', { name: t('sideChat.quotedFromMain') })
      : t('subagents.inspector.collapseCard', { name: t('sideChat.quotedFromMain') });

  return (
    <section
      class="ura-sidechat"
      data-sidechat-variant={props.variant}
      aria-label={t('chat.sideChat.title')}
    >
      <header class="ura-sidechat-header">
        <Show
          when={props.variant === 'quote'}
          fallback={
            <span class="ura-sidechat-head-group">
              <MessageSquare
                class="ura-sidechat-head-icon size-4 shrink-0 text-[var(--ura-fg-muted)]"
                aria-hidden="true"
              />
              <span class="ura-sidechat-title">
                {props.heading ?? (props.store.title() || t('sideChat.parallelTitle'))}
              </span>
            </span>
          }
        >
          <span class="ura-sidechat-head-group">
            <MessageSquareQuote
              class="ura-sidechat-head-icon size-4 shrink-0 text-[var(--ura-fg-muted)]"
              aria-hidden="true"
            />
            <span class="ura-sidechat-title">{props.heading ?? t('sideChat.quoteTitle')}</span>
          </span>
        </Show>
        <span class="ura-sidechat-header-actions">
          <Show when={props.variant === 'quote' && props.onPromote}>
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              ariaLabel={t('chat.sideChat.promote')}
              title={t('chat.sideChat.promote')}
              onClick={() => props.onPromote?.()}
            >
              <CornerDownLeft class="size-4 shrink-0" aria-hidden="true" />
            </Button>
          </Show>
          <Show when={props.variant === 'quote' && props.onDiscard}>
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              ariaLabel={t('chat.sideChat.discard')}
              title={t('chat.sideChat.discard')}
              onClick={() => props.onDiscard?.()}
            >
              <Trash2 class="size-4 shrink-0" aria-hidden="true" />
            </Button>
          </Show>
          <Show when={props.variant === 'parallel' && props.onNewThread}>
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              ariaLabel={t('sideChat.newThread')}
              title={t('sideChat.newThread')}
              onClick={() => props.onNewThread?.()}
            >
              <Plus class="size-4 shrink-0" aria-hidden="true" />
            </Button>
          </Show>
        </span>
      </header>

      <Show when={errorText()}>
        {(message) => (
          <div class="ura-sidechat-alert">
            <InlineAlert message={message()} />
          </div>
        )}
      </Show>

      <SmartScrollArea
        class="flex-1 min-h-0"
        viewportClass="h-full overflow-y-auto overflow-x-hidden"
        watch={watchKey}
      >
        <div class="ura-sidechat-feed">
          <Show when={props.variant === 'quote' && props.anchor}>
            {(anchor) => (
              <figure
                class="ura-sidechat-quote border-l-2 border-l-[var(--ura-accent-solid)]"
                data-collapsed={quoteCollapsed() ? 'true' : undefined}
              >
                <figcaption class="ura-sidechat-quote-head justify-between">
                  <span class="inline-flex items-center gap-1.5">
                    <MessageSquareQuote class="size-3 shrink-0" aria-hidden="true" />
                    {t('sideChat.quotedFromMain')}
                  </span>
                  <Button
                    variant="ghost"
                    size="xs"
                    iconOnly
                    ariaLabel={quoteToggleLabel()}
                    title={quoteToggleLabel()}
                    onClick={() => setQuoteCollapsed((prev) => !prev)}
                  >
                    <Show
                      when={quoteCollapsed()}
                      fallback={<ChevronDown class="size-3.5 shrink-0" aria-hidden="true" />}
                    >
                      <ChevronRight class="size-3.5 shrink-0" aria-hidden="true" />
                    </Show>
                  </Button>
                </figcaption>
                <blockquote
                  class={
                    quoteCollapsed()
                      ? 'ura-sidechat-quote-text line-clamp-1'
                      : 'ura-sidechat-quote-text'
                  }
                >
                  {anchor().text}
                </blockquote>
              </figure>
            )}
          </Show>

          <Show
            when={turns().length > 0}
            fallback={<p class="ura-sidechat-empty">{t('sideChat.empty')}</p>}
          >
            <div class="ura-sidechat-log">
              <For keyed={false} each={turns()}>
                {(turn) => (
                  <SideChatTurnView
                    turn={turn()}
                    prompt={displayPrompt(turn())}
                    store={props.store}
                    copy={copy}
                    harnessName={harnessName}
                  />
                )}
              </For>
            </div>
          </Show>

          <Show when={props.store.pendingApprovals().length > 0}>
            <div class="ura-sidechat-approvals">
              <For keyed={false} each={props.store.pendingApprovals()}>
                {(approval) => (
                  <SideChatApprovalCard
                    approval={approval()}
                    onRespond={(requestId, decision) => {
                      void props.store.respondApproval(requestId, decision);
                    }}
                  />
                )}
              </For>
            </div>
          </Show>
        </div>
      </SmartScrollArea>

      <SideChatComposer
        variant={props.variant}
        value={draft()}
        placeholder={placeholder()}
        label={placeholder()}
        canSend={draft().trim().length > 0 && props.store.threadId() !== null}
        busy={hasOpenTurn()}
        onInput={setDraft}
        onSubmit={handleSend}
        onStop={() => {
          void props.store.stop();
        }}
        note={props.variant === 'quote' ? t('sideChat.quoteNote') : undefined}
        capsule={
          props.session && sandboxedModel() ? (
            <SideChatModelCapsule
              session={props.session}
              selection={sandboxedModel()!}
              models={props.models}
            />
          ) : undefined
        }
      />
    </section>
  );
}

type SideChatStatus = 'open' | 'stopped' | 'failed' | 'completed';

function SideChatTurnView(props: {
  readonly turn: HydratedTurn;
  readonly prompt: string;
  readonly store: SideThreadStore;
  readonly copy: CopyFeedback;
  readonly harnessName: (id: string | null) => string | undefined;
}): JSX.Element {
  const t = usePrimitiveTranslate();

  const isOpen = (): boolean => props.turn.status === 'open';
  const assistantText = (): string =>
    isOpen()
      ? (props.store.streamingText()[props.turn.turnId] ?? props.turn.assistantText)
      : props.turn.assistantText;
  const reasoningText = (): string =>
    isOpen()
      ? (props.store.streamingReasoning()[props.turn.turnId] ?? props.turn.thoughtText)
      : props.turn.thoughtText;
  const hasAssistantText = (): boolean => assistantText().trim().length > 0;
  const hasError = (): boolean => Boolean(props.turn.errorMessage || props.turn.errorCode);
  const showProgress = (): boolean =>
    isOpen() ||
    props.turn.activity.length > 0 ||
    props.turn.plan.length > 0 ||
    reasoningText().trim().length > 0 ||
    props.turn.tools.length > 0;

  const startedTime = (): string | undefined => {
    if (props.turn.startedAt === undefined) return undefined;
    return new Date(props.turn.startedAt).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const status = (): SideChatStatus => {
    if (isOpen()) return 'open';
    if (props.turn.status === 'stopped') return 'stopped';
    if (hasError()) return 'failed';
    return 'completed';
  };

  const statusLabel = (): string => {
    switch (status()) {
      case 'open':
        return t('chat.timeline.status.live');
      case 'stopped':
        return t('chat.timeline.status.stopped');
      case 'failed':
        return t('chat.timeline.status.failed');
      default:
        return '';
    }
  };

  const copyKey = (): string => `reply:${props.turn.turnId}`;

  return (
    <article class="ura-sidechat-turn">
      <div class="ura-chat-user">
        <div class="ura-chat-user-bubble">{props.prompt}</div>
        <Show when={startedTime()}>
          {(time) => <span class="ura-chat-user-meta ura-chat-user-time">{time()}</span>}
        </Show>
      </div>

      <div class="ura-chat-assistant">
        <Show when={showProgress()}>
          <ThinkingBlock
            live={isOpen()}
            activity={props.turn.activity}
            plan={props.turn.plan}
            thoughtText={reasoningText()}
            startedAt={props.turn.startedAt}
            duration={props.turn.reasoningDuration}
          />
        </Show>

        <Show when={hasAssistantText()}>
          <MarkdownReplyBody
            turnId={props.turn.turnId}
            text={assistantText()}
            isStreaming={isOpen()}
          />
        </Show>

        <Show when={hasError()}>
          <div class="ura-chat-turn-error" role="alert">
            <p class="ura-chat-turn-error-message">
              {props.turn.errorMessage ?? props.turn.errorCode}
            </p>
          </div>
        </Show>

        <footer class="ura-chat-footer">
          <div class="ura-chat-meta">
            <span class="ura-chat-meta-stack">
              <span class="ura-chat-meta-field ura-chat-model">{props.turn.model}</span>
              <span class="ura-chat-meta-line">
                <Show when={props.harnessName(props.turn.harnessId)}>
                  {(name) => (
                    <span class="ura-chat-harness">
                      <HarnessIcon id={props.turn.harnessId ?? ''} />
                      {name()}
                    </span>
                  )}
                </Show>
                <Show when={statusLabel().length > 0}>
                  <span class="ura-chat-status" data-status={status()}>
                    <Show when={status() === 'open'}>
                      <span aria-hidden="true" class="ura-chat-status-dot" data-status="open" />
                    </Show>
                    <span
                      class="ura-chat-meta-field ura-shimmer-text"
                      data-shimmer={status() === 'open' ? 'true' : undefined}
                    >
                      {statusLabel()}
                    </span>
                  </span>
                </Show>
              </span>
            </span>
          </div>
          <div class="ura-chat-footer-controls">
            <div class="ura-chat-rail">
              <Show when={startedTime()}>
                {(time) => <span class="ura-chat-meta-field ura-chat-time">{time()}</span>}
              </Show>
              <div class="ura-chat-hover-actions">
                <Show when={props.turn.status === 'stopped'}>
                  <Button
                    variant="ghost"
                    size="xs"
                    iconOnly
                    ariaLabel={t('chat.timeline.retry')}
                    title={t('chat.timeline.retry')}
                    onClick={() => {
                      void props.store.retry(props.turn.turnId);
                    }}
                  >
                    <RefreshCw class="ura-chat-action-icon shrink-0" aria-hidden="true" />
                  </Button>
                </Show>
                <Button
                  variant="ghost"
                  size="xs"
                  iconOnly
                  ariaLabel={t('chat.timeline.copy')}
                  title={t('chat.timeline.copy')}
                  disabled={!hasAssistantText()}
                  onClick={() => props.copy.copy(copyKey(), assistantText())}
                >
                  <Show
                    when={props.copy.copiedKey() === copyKey()}
                    fallback={<Copy class="ura-chat-action-icon" aria-hidden="true" />}
                  >
                    <Check class="ura-chat-action-icon" aria-hidden="true" />
                  </Show>
                </Button>
              </div>
            </div>
          </div>
        </footer>
      </div>
    </article>
  );
}

function SideChatApprovalCard(props: {
  readonly approval: PendingApprovalItem;
  readonly onRespond: (requestId: string, decision: 'allow_once' | 'reject_once') => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <div class="ura-sa-sc-approval" data-sidechat-approval={props.approval.requestId}>
      <div class="ura-sa-sc-approval-head">
        <ShieldAlert class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
        <div class="ura-sa-sc-approval-copy">
          <span class="ura-sa-sc-approval-title">{props.approval.title}</span>
          <Show when={props.approval.toolKey}>
            <span class="ura-sa-sc-approval-key font-code">{props.approval.toolKey}</span>
          </Show>
        </div>
      </div>
      <div class="ura-sa-gate-split">
        <Button
          variant="destructive"
          size="sm"
          class="w-full"
          onClick={() => props.onRespond(props.approval.requestId, 'reject_once')}
        >
          {t('subagents.inspector.decline')}
        </Button>
        <Button
          variant="primary"
          size="sm"
          class="w-full"
          onClick={() => props.onRespond(props.approval.requestId, 'allow_once')}
        >
          {t('subagents.inspector.allow')}
        </Button>
      </div>
    </div>
  );
}
