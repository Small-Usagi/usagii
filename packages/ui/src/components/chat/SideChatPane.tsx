import type { JSX } from '@solidjs/web';
import {
  type EnvelopePillInput,
  fitEnvelopeToBytes,
  type MessagePartDescriptor,
  type PendingApprovalItem,
  type PermissionLevel,
  parseUserTurnEnvelope,
  serializeUserTurnEnvelope,
  USER_TURN_PROMPT_MAX_BYTES,
} from '@usagii/shared';
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Show,
  untrack,
} from 'solid-js';
import { type ChatSession, type HydratedTurn, withoutSessionContext } from '../../lib/chat-session';
import { type CopyFeedback, createCopyFeedback } from '../../lib/copy-feedback';
import type { FilePickerFn } from '../../lib/file-picker';
import { type GithubMention, openGithubAttach } from '../../lib/github-attach';
import { decodeImageDimensionsFromBase64 } from '../../lib/image-dimensions';
import { imageMediaTypeForPath } from '../../lib/image-media-type';
import { formatAnchoredPassageQuote, type PassageAnchor } from '../../lib/passage-anchor';
import {
  getOrCreateSideModelSelection,
  type SideModelSelection,
  type SideThreadAttachedSession,
  type SideThreadSendSelection,
  type SideThreadStore,
} from '../../lib/side-thread';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { createFileDropTarget } from '../../primitives/controls/file-drop';
import { IconButton } from '../../primitives/controls/IconButton';
import { InlineAlert } from '../../primitives/controls/InlineAlert';
import { SmartScrollArea } from '../../primitives/controls/SmartScrollArea';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  CornerDownLeft,
  FileTypeIcon,
  GitPullRequest,
  Image,
  IssueDot,
  MessageSquare,
  MessageSquareQuote,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from '../../primitives/icon';
import { Button } from '../primitives';
import { spawnToast, usePrimitiveTranslate } from '../primitives/shared';
import type { ComposerModelSource } from './Composer';
import { useChatDetail } from './chat-detail';
import { ComposerAttachMenu } from './composer/ComposerAttachMenu';
import { ComposerContextRing } from './composer/ComposerContextRing';
import { ComposerPopover } from './composer/ComposerPopover';
import { GithubChipMenu } from './composer/GithubChipMenu';
import { HarnessIcon } from './composer/harness-icons';
import { type ComposerTone, IconPillMenu, type IconPillMenuGroup } from './composer/IconPillMenu';
import { SettingsChangeView, settingsChangeTitle } from './SettingsChangeView';
import { SideChatComposer } from './SideChatComposer';
import { SideChatModelCapsule } from './SideChatModelCapsule';
import { ThinkingBlock } from './thinking/ThinkingBlock';
import { MarkdownReplyBody } from './timeline/MarkdownReplyBody';
import { turnModelName } from './timeline/turn-model-name';
import { githubLabels, MessageImage, MessageText } from './timeline/UserPromptBubble';

type SupportedImageMediaType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';

type SideDraftAttachment =
  | {
      readonly kind: 'ref';
      readonly id: string;
      readonly refId: string;
      readonly label: string;
      readonly kindTag: 'file' | 'session';
    }
  | {
      readonly kind: 'github';
      readonly id: string;
      readonly label: string;
      readonly mention: GithubMention;
    }
  | {
      readonly kind: 'image';
      readonly id: string;
      readonly label: string;
      readonly mediaType: SupportedImageMediaType;
      readonly status: 'uploading' | 'ready' | 'failed';
      readonly digest?: string;
      readonly width?: number;
      readonly height?: number;
    };

const PERMISSION_TONES: Readonly<Record<PermissionLevel, ComposerTone>> = {
  full: 'amber',
  ask: 'sky',
  read_only: 'emerald',
};

const SUPPORTED_IMAGE_TYPES: readonly SupportedImageMediaType[] = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
];
const MAX_LOCAL_IMAGE_BYTES = 16 * 1024 * 1024;
const CONTEXT_RING_CIRCUMFERENCE = 50.27;
const DEFAULT_CONTEXT_LIMIT = 200_000;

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

export interface SideChatPaneProps {
  readonly store: SideThreadStore;
  /** Optional passage from Main pinned on top of the chat (reactive); the first send carries it. */
  readonly anchor?: PassageAnchor | null;
  /** Optional explicit header title; defaults to the localized "Side chat". */
  readonly heading?: string;
  /** Fallback send-side fields when no `session` is provided (e.g. isolated unit tests). */
  readonly selection?: () => SideThreadSendSelection;
  /** Optional explicit sandboxed model/permission selection; defaults to a per-store sandboxed selection. */
  readonly modelSelection?: SideModelSelection;
  /** Read-only catalog source (harnesses, picker preferences, favorites, other threads) for composer controls. */
  readonly session?: ChatSession;
  /** Optional workspace session for active git branch / PR attachment and context view. */
  readonly workspaceSession?: WorkspaceSession;
  /** Optional native file picker (falls back to hidden `<input type="file">`). */
  readonly pickFile?: FilePickerFn;
  /** Provider-registry hooks for the model capsule (same source as the main composer). */
  readonly models?: ComposerModelSource;
  /** Promote the side conversation into a turn on the main session. */
  readonly onPromote?: () => void;
  /** Clear chat: start over in place on a fresh thread (also drops the quote). */
  readonly onClear?: () => void;
  /** Remove quote: unpin the passage and keep the thread. Shown on the quote card when given. */
  readonly onRemoveQuote?: () => void;
}

/**
 * @primitive SideChatPane
 * @invariants
 * - Domain view mounted strictly inside `shellRightPaneRegistry` (`'side-chat'`, `chat` non-main fallback);
 *   owns zero pane shell, tab strip, or resize chrome — `<RightSplitHost />` + `<PaneTabBar />` provide those.
 * - One Side chat: the same "Side chat" title, icon, placeholder, note and full composer whether or not
 *   a passage is quoted. A passage from Main is an optional collapsible card pinned on top with a Remove
 *   quote action (`data-sidechat-quote="true"` on the section while one is pinned); only the first send
 *   carries it.
 * - Header actions are `<IconButton />`s: Promote to session (`onPromote`) and Clear chat (`onClear`,
 *   reset in place, drops the quote; falls back to `store.reset()`).
 * - Main-chat `<ThinkingBlock />` + `<MarkdownReplyBody />` + footer per turn, and one `<SideChatComposer />`
 *   carrying `<ComposerAttachMenu />`, sandboxed permission selector (`<IconPillMenu />`), interactive
 *   `<ComposerContextRing />` context popover, and sandboxed `<SideChatModelCapsule />` per store.
 * - Composes strictly from primitives (`<SmartScrollArea />`, `<IconButton />`, `<Button />`, `<InlineAlert />`,
 *   `<MarkdownReplyBody />`, `<ThinkingBlock />`, `<SideChatComposer />`, `<SideChatModelCapsule />`,
 *   `<ComposerAttachMenu />`, `<IconPillMenu />`, `<ComposerContextRing />`, `<ComposerPopover />`,
 *   and `<Icon />`).
 * @consumers `AppShell.tsx` (`shellRightPaneRegistry` `'side-chat'`, `chat` non-main fallback), component kit
 *   (`dev/kit/docs/sideChat.tsx`)
 */
export function SideChatPane(props: SideChatPaneProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [draft, setDraft] = createSignal('');
  const [attachments, setAttachments] = createSignal<readonly SideDraftAttachment[]>([]);
  const [quoteCollapsed, setQuoteCollapsed] = createSignal(false);
  const [contextOpen, setContextOpen] = createSignal(false);
  const contextPopoverId = createUniqueId();
  const copy = createCopyFeedback();
  let fileInputRef: HTMLInputElement | undefined;
  let contextTriggerRef: HTMLButtonElement | undefined;
  let attachmentSeq = 0;
  let conversationGen = 0;

  // Each SideThreadStore gets its own sandboxed model/effort/permission selection seeded once from Main.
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
        permission: session.permission() ?? 'ask',
      })),
    );
  });

  const effectiveSelection = (
    parts?: readonly MessagePartDescriptor[],
    attachedSessions?: readonly SideThreadAttachedSession[],
  ): SideThreadSendSelection | undefined => {
    const local = sandboxedModel();
    if (local) {
      return local.toSendSelection({
        presetId: props.session?.preset(),
        parts,
        attachedSessions,
      });
    }
    const base = props.selection?.();
    const hasParts = Boolean(parts && parts.length > 0);
    const hasSessions = Boolean(attachedSessions && attachedSessions.length > 0);
    if (!hasParts && !hasSessions) return base;
    return {
      ...base,
      ...(hasParts ? { parts } : {}),
      ...(hasSessions ? { attachedSessions } : {}),
    };
  };

  const turns = () => props.store.turns();
  const hasOpenTurn = () => turns().some((turn) => turn.status === 'open');
  const quotePrefix = createMemo(() => {
    const anchor = props.anchor;
    return anchor ? formatAnchoredPassageQuote(anchor) : '';
  });
  const firstTurnId = () => turns()[0]?.turnId;
  const displayPrompt = (turn: HydratedTurn): string => {
    const prefix = quotePrefix();
    const { prompt } = parseUserTurnEnvelope(turn.prompt);
    if (prefix && turn.turnId === firstTurnId() && prompt.startsWith(prefix)) {
      return withoutSessionContext(prompt.slice(prefix.length));
    }
    return withoutSessionContext(prompt);
  };
  const harnessName = (id: string | null): string | undefined => {
    if (!id || !props.session) return undefined;
    return props.session.harnesses().find((harness) => harness.harnessId === id)?.displayName;
  };

  const threadTitle = createMemo(() => props.heading ?? t('chat.sideChat.title'));
  // Open a thread on first mount (and again after an in-place Clear), unless auto-open was
  // suspended by an intentional discard/promote close while the pane is still retained.
  createEffect(
    () => ({
      threadId: props.store.threadId(),
      suspended: props.store.autoOpenSuspended?.() ?? false,
      title: threadTitle(),
    }),
    ({ threadId, suspended, title }) => {
      if (threadId !== null || suspended) return;
      queueMicrotask(() => {
        if (props.store.threadId() === null && !(props.store.autoOpenSuspended?.() ?? false)) {
          void props.store.open(title);
        }
      });
    },
  );

  // A new or reset thread invalidates stale in-flight restores. Removing or changing the optional
  // quote does not: the conversation is the same, so a failed send still gets its draft back.
  createEffect(
    () => props.store.threadId(),
    () => {
      conversationGen += 1;
    },
  );
  createEffect(
    () => props.anchor,
    () => {
      setQuoteCollapsed(false);
    },
  );

  const nextAttachmentId = (): string => {
    attachmentSeq += 1;
    return `side-att-${attachmentSeq}`;
  };

  const removeAttachment = (id: string): void => {
    setAttachments((prev) => prev.filter((item) => item.id !== id));
  };

  const addRefAttachment = (refId: string, label: string, kindTag: 'file' | 'session'): void => {
    setAttachments((prev) => {
      if (prev.some((item) => item.kind === 'ref' && item.refId === refId)) return prev;
      return [...prev, { kind: 'ref', id: nextAttachmentId(), refId, label, kindTag }];
    });
  };

  const attachGithub = (mentions: readonly GithubMention[]): void => {
    setAttachments((prev) => [
      ...prev,
      ...mentions
        .filter(
          (mention) =>
            !prev.some((item) => item.kind === 'github' && item.mention.ref === mention.ref),
        )
        .map((mention) => ({
          kind: 'github' as const,
          id: nextAttachmentId(),
          label: mention.label,
          mention,
        })),
    ]);
  };
  /** The pull request or issue chip whose choices are open. */
  const [githubChip, setGithubChip] = createSignal<{ id: string; anchor: HTMLElement } | null>(
    null,
  );
  const githubChipItem = () => {
    const item = attachments().find((att) => att.id === githubChip()?.id);
    return item?.kind === 'github' ? item : null;
  };

  const attachImageBase64 = (
    mediaType: SupportedImageMediaType,
    contentBase64: string,
    label: string,
  ): void => {
    const id = nextAttachmentId();
    const dims = decodeImageDimensionsFromBase64(mediaType, contentBase64);
    if (!dims) {
      setAttachments((prev) => [
        ...prev,
        { kind: 'image', id, label, mediaType, status: 'failed' },
      ]);
      return;
    }
    setAttachments((prev) => [
      ...prev,
      { kind: 'image', id, label, mediaType, status: 'uploading' },
    ]);
    void props.store
      .uploadImage({ mediaType, contentBase64, width: dims.width, height: dims.height })
      .then((uploaded) => {
        setAttachments((prev) =>
          prev.map((item) => {
            if (item.id !== id || item.kind !== 'image') return item;
            if (!uploaded) return { ...item, status: 'failed' };
            return {
              ...item,
              status: 'ready',
              digest: uploaded.digest,
              width: uploaded.width,
              height: uploaded.height,
            };
          }),
        );
      });
  };

  const attachLocalFile = (file: globalThis.File): void => {
    const isImage = SUPPORTED_IMAGE_TYPES.includes(file.type as SupportedImageMediaType);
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
        attachImageBase64(file.type as SupportedImageMediaType, contentBase64, file.name);
      });
      reader.readAsDataURL(file);
      return;
    }
    addRefAttachment(`file:${file.name}`, file.name, 'file');
  };

  const attachPath = async (pickedPath: string): Promise<void> => {
    const label = pickedPath.split(/[\\/]/).pop() || pickedPath;
    const mediaType = imageMediaTypeForPath(pickedPath);
    if (mediaType && props.pickFile?.readBytes) {
      try {
        const bytes = await props.pickFile.readBytes(pickedPath);
        if (bytes.byteLength > MAX_LOCAL_IMAGE_BYTES) {
          spawnToast('error', t('chat.composer.partFailed', { code: 'too_large' }));
          return;
        }
        attachImageBase64(mediaType, bytesToBase64(bytes), label);
        return;
      } catch {
        // Fall through to attaching as a file reference if image bytes cannot be read.
      }
    }
    addRefAttachment(`file:${pickedPath}`, label, 'file');
  };

  const handleAttachFileClick = async (): Promise<void> => {
    if (props.pickFile) {
      const pickedPath = await props.pickFile(t('sideChat.attach'), '*', { extensions: [] });
      if (pickedPath) await attachPath(pickedPath);
      return;
    }
    fileInputRef?.click();
  };

  let paneEl: HTMLElement | undefined;
  const draggingFiles = createFileDropTarget({
    source: () => props.pickFile?.fileDrags,
    zone: () => paneEl,
    onDrop: (paths) => {
      void (async () => {
        for (const path of paths) await attachPath(path);
      })();
    },
  });

  const handlePaste = (event: ClipboardEvent): void => {
    const items = event.clipboardData?.items;
    if (!items) return;
    let handledImage = false;
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item?.kind !== 'file') continue;
      const file = item.getAsFile();
      if (!file) continue;
      if (SUPPORTED_IMAGE_TYPES.includes(file.type as SupportedImageMediaType)) {
        attachLocalFile(file);
        handledImage = true;
      }
    }
    if (handledImage) event.preventDefault();
  };

  const hasPendingImages = (): boolean =>
    attachments().some((item) => item.kind === 'image' && item.status !== 'ready');

  const canSend = (): boolean =>
    props.store.threadId() !== null &&
    !hasPendingImages() &&
    (draft().trim().length > 0 || attachments().length > 0);

  const handleSend = (): void => {
    if (!canSend()) return;
    const sendGen = conversationGen;
    const rawDraft = draft();
    const currentAttachments = attachments();
    const text = rawDraft.trim();
    const prefix = turns().length === 0 ? quotePrefix() : '';

    const parts: MessagePartDescriptor[] = [];
    const inlineTags: string[] = [];
    const pills: EnvelopePillInput[] = [];
    const attachedSessions: SideThreadAttachedSession[] = [];

    if (prefix || text) {
      const fullText = prefix ? `${prefix}${text}` : text;
      parts.push({ kind: 'text', text: fullText });
    }

    for (const att of currentAttachments) {
      if (att.kind === 'image' && att.status === 'ready' && att.digest && att.width && att.height) {
        parts.push({
          kind: 'image',
          digest: att.digest,
          mediaType: att.mediaType,
          width: att.width,
          height: att.height,
          label: att.label,
        });
      } else if (att.kind === 'ref') {
        if (att.kindTag === 'session') {
          const sessionThreadId = att.refId.startsWith('session:')
            ? att.refId.slice('session:'.length)
            : att.refId;
          if (sessionThreadId) {
            attachedSessions.push({
              threadId: sessionThreadId,
              refId: att.refId,
              label: att.label,
            });
          }
        }
        const tag = `[${att.kindTag} ${att.refId}: ${att.label}]`;
        parts.push({ kind: 'text', text: tag });
        inlineTags.push(tag);
      } else if (att.kind === 'github') {
        const { prefix: trigger, mentionKind, ref, label, tokenCount, content } = att.mention;
        pills.push({ prefix: trigger, kind: mentionKind, ref, label, tokenCount, content });
        parts.push({ kind: 'text', text: ref });
        inlineTags.push(ref);
      }
    }

    const basePrompt = prefix ? `${prefix}${text}` : text;
    const promptWithTags =
      inlineTags.length > 0
        ? [basePrompt, inlineTags.join(' ')].filter((s) => s.length > 0).join('\n')
        : basePrompt;

    setDraft('');
    setAttachments([]);
    const wireParts = currentAttachments.length > 0 ? parts : undefined;
    void props.store
      .send(
        pills.length === 0
          ? promptWithTags
          : serializeUserTurnEnvelope({
              prompt: promptWithTags,
              pills: fitEnvelopeToBytes(promptWithTags, pills, USER_TURN_PROMPT_MAX_BYTES),
            }),
        effectiveSelection(wireParts, attachedSessions),
      )
      .then((ok) => {
        if (!ok && conversationGen === sendGen) {
          setDraft((current) => (current.length === 0 ? rawDraft : current));
          setAttachments((current) => (current.length === 0 ? currentAttachments : current));
        }
      });
  };

  const handleClear = (): void => {
    conversationGen += 1;
    setDraft('');
    setAttachments([]);
    setContextOpen(false);
    if (props.onClear) {
      props.onClear();
      return;
    }
    props.store.reset();
  };

  const hasGitRepo = (): boolean =>
    Boolean(props.workspaceSession?.activeWorktreePath() || props.workspaceSession?.gitStatus());
  const activeRepoBranch = (): string => props.workspaceSession?.gitStatus()?.branch ?? 'HEAD';
  const otherSessions = () => {
    const session = props.session;
    if (!session) return [];
    const currentId = props.store.threadId();
    return session.threads().filter((item) => item.threadId !== currentId);
  };

  const selectedHarnessReadOnlyUnsupported = (): boolean => {
    const local = sandboxedModel();
    const session = props.session;
    if (!local || !session || local.route() !== 'acp') return false;
    const harness = session.harnesses().find((h) => h.harnessId === local.harnessId());
    return harness?.enforceableReadOnly === false;
  };

  const permissionMenu: IconPillMenuGroup<PermissionLevel> = {
    get sectionLabel() {
      return t('chat.composer.permission.label');
    },
    get value() {
      return sandboxedModel()?.permission() ?? props.selection?.()?.permission ?? 'ask';
    },
    get options() {
      return [
        {
          value: 'full',
          label: t('chat.composer.permission.full'),
          description: t('chat.composer.permission.fullDescription'),
          tone: 'amber',
        },
        {
          value: 'ask',
          label: t('chat.composer.permission.ask'),
          description: t('chat.composer.permission.askDescription'),
          tone: 'sky',
        },
        {
          value: 'read_only',
          label: t('chat.composer.permission.readOnly'),
          description: t('chat.composer.permission.readOnlyDescription'),
          tone: 'emerald',
          ...(selectedHarnessReadOnlyUnsupported()
            ? { disabledReason: t('chat.composer.permission.readOnlyUnsupported') }
            : {}),
        },
      ] as const;
    },
    onChange: (value) => {
      sandboxedModel()?.setPermission(value);
    },
  };

  const contextStats = createMemo(() => {
    let chars = quotePrefix().length + draft().length;
    const liveText = props.store.streamingText();
    const liveThought = props.store.streamingReasoning();
    for (const turn of turns()) {
      const assistant =
        turn.status === 'open' ? (liveText[turn.turnId] ?? turn.assistantText) : turn.assistantText;
      const thought =
        turn.status === 'open' ? (liveThought[turn.turnId] ?? turn.thoughtText) : turn.thoughtText;
      chars += turn.prompt.length + assistant.length + thought.length;
    }
    const attachmentTokens = attachments().reduce(
      (sum, item) =>
        sum +
        (item.kind === 'image'
          ? 1600
          : item.kind === 'github'
            ? (item.mention.tokenCount ?? 0)
            : 1200),
      0,
    );
    const usedTokens = Math.max(1200, Math.round(chars / 4) + attachmentTokens);
    const pct = Math.min(100, Math.max(1, Math.round((usedTokens / DEFAULT_CONTEXT_LIMIT) * 100)));
    const dashOffset = CONTEXT_RING_CIRCUMFERENCE * (1 - pct / 100);
    return { usedTokens, pct, dashOffset };
  });

  const contextLabel = (): string =>
    t('chat.composer.contextLabel', {
      used: formatCompactTokens(contextStats().usedTokens),
      limit: formatCompactTokens(DEFAULT_CONTEXT_LIMIT),
      pct: contextStats().pct,
    });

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
      case 'plan_disabled':
        return t('chat.error.planDisabled');
      case 'prompt_blocked':
        return t('chat.error.promptBlocked');
      case 'thread_busy':
        return t('chat.error.threadBusy');
      case 'prompt_too_long':
        return t('chat.error.tooLong');
      case 'send_stopped':
        return t('chat.error.sendStopped');
      default:
        return t('chat.error.generic', { code });
    }
  };

  const placeholder = (): string => t('sideChat.quotePlaceholder');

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

  const hasClearableContent = (): boolean =>
    turns().length > 0 ||
    draft().trim().length > 0 ||
    attachments().length > 0 ||
    Boolean(props.anchor);

  return (
    <section
      ref={(el) => (paneEl = el)}
      class="ura-sidechat"
      data-sidechat-quote={props.anchor ? 'true' : undefined}
      aria-label={t('chat.sideChat.title')}
    >
      <header class="ura-sidechat-header">
        <span class="ura-sidechat-head-group">
          <MessageSquare
            class="ura-sidechat-head-icon size-4 shrink-0 text-[var(--ura-fg-muted)]"
            aria-hidden="true"
          />
          <span class="ura-sidechat-title">{threadTitle()}</span>
        </span>
        <span class="ura-sidechat-header-actions">
          <Show when={props.onPromote}>
            <IconButton
              size="sm"
              disabled={turns().length === 0}
              ariaLabel={t('chat.sideChat.promote')}
              onClick={() => props.onPromote?.()}
              icon={<CornerDownLeft class="size-4 shrink-0" aria-hidden="true" />}
            />
          </Show>
          <IconButton
            size="sm"
            disabled={!hasClearableContent()}
            ariaLabel={t('sideChat.clear')}
            onClick={handleClear}
            icon={<Trash2 class="size-4 shrink-0" aria-hidden="true" />}
          />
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
          <Show when={props.anchor}>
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
                  <span class="inline-flex items-center">
                    <IconButton
                      size="xs"
                      ariaLabel={quoteToggleLabel()}
                      onClick={() => setQuoteCollapsed((prev) => !prev)}
                      icon={
                        <Show
                          when={quoteCollapsed()}
                          fallback={<ChevronDown class="size-3.5 shrink-0" aria-hidden="true" />}
                        >
                          <ChevronRight class="size-3.5 shrink-0" aria-hidden="true" />
                        </Show>
                      }
                    />
                    <Show when={props.onRemoveQuote}>
                      <IconButton
                        size="xs"
                        ariaLabel={t('sideChat.removeQuote')}
                        onClick={() => props.onRemoveQuote?.()}
                        icon={<X class="size-3.5 shrink-0" aria-hidden="true" />}
                      />
                    </Show>
                  </span>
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
                    modelName={(sent) =>
                      turnModelName(
                        props.session?.harnesses() ?? [],
                        sent,
                        t('chat.composer.model.default'),
                      )
                    }
                    readImage={props.session?.readImage}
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

      {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: Solid 2.0 uses lowercase tabindex={-1} */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        class="sr-only"
        tabindex={-1}
        aria-hidden="true"
        onChange={(event) => {
          const files = event.currentTarget.files;
          if (!files) return;
          for (let i = 0; i < files.length; i += 1) {
            const file = files.item(i);
            if (file) attachLocalFile(file);
          }
          event.currentTarget.value = '';
        }}
      />

      <SideChatComposer
        value={draft()}
        placeholder={placeholder()}
        label={placeholder()}
        canSend={canSend()}
        busy={hasOpenTurn()}
        onInput={setDraft}
        onPaste={handlePaste}
        onSubmit={handleSend}
        onStop={() => {
          void props.store.stop();
        }}
        note={t('sideChat.quoteNote')}
        dropLabel={draggingFiles() ? t('chat.composer.dropFiles') : undefined}
        attachments={
          attachments().length > 0 ? (
            <For keyed={false} each={attachments()}>
              {(item) => {
                const status = () => {
                  const att = item();
                  return att.kind === 'image' ? att.status : undefined;
                };
                const icon = (): JSX.Element => {
                  const att = item();
                  if (att.kind === 'image') {
                    return <Image class="size-3 shrink-0" aria-hidden="true" />;
                  }
                  if (att.kind === 'github') {
                    return att.mention.mentionKind === 'pr' ? (
                      <GitPullRequest class="size-3 shrink-0" aria-hidden="true" />
                    ) : (
                      <IssueDot class="size-3 shrink-0" aria-hidden="true" />
                    );
                  }
                  if (att.kindTag === 'session') {
                    return <MessageSquare class="size-3 shrink-0" aria-hidden="true" />;
                  }
                  return <FileTypeIcon path={att.label} class="size-3 shrink-0" />;
                };
                return (
                  <span class="ura-sidechat-chip-item" data-status={status()}>
                    {icon()}
                    <Show
                      when={item().kind === 'github'}
                      fallback={<span class="ura-sidechat-chip-label">{item().label}</span>}
                    >
                      <button
                        type="button"
                        class="ura-sidechat-chip-label ura-gh-chip-open"
                        aria-haspopup="menu"
                        aria-label={t('github.chip.edit', { label: item().label })}
                        onClick={(event) =>
                          setGithubChip({ id: item().id, anchor: event.currentTarget })
                        }
                      >
                        {item().label}
                      </button>
                    </Show>
                    <button
                      type="button"
                      class="ura-sidechat-chip-remove"
                      aria-label={t('sideChat.removeAttachment', { label: item().label })}
                      onClick={() => removeAttachment(item().id)}
                    >
                      <X class="size-3" aria-hidden="true" />
                    </button>
                  </span>
                );
              }}
            </For>
          ) : undefined
        }
        leadingTools={
          <>
            <ComposerAttachMenu
              otherSessions={otherSessions()}
              hasGitRepo={hasGitRepo()}
              activeRepoBranch={activeRepoBranch()}
              onAttachFileClick={handleAttachFileClick}
              onAttachSession={(item) => {
                addRefAttachment(`session:${item.threadId}`, item.title, 'session');
              }}
              onAttachGithub={(first) => {
                const threadId = props.store.threadId();
                // The window gives the focus back to where it was, and typing goes on in the message.
                paneEl?.querySelector<HTMLElement>('textarea')?.focus();
                openGithubAttach({
                  first,
                  onAttach: attachGithub,
                  ...(threadId ? { chat: { threadId } } : {}),
                });
              }}
            />
            <Show when={githubChip()} keyed>
              {(open) => (
                <Show when={githubChipItem()}>
                  {(item) => (
                    <GithubChipMenu
                      mention={item().mention}
                      anchor={open.anchor}
                      onClose={() => setGithubChip(null)}
                      onChange={(read, include) =>
                        setAttachments((prev) =>
                          prev.map((att) =>
                            att.id === open.id && att.kind === 'github' && att.mention.github
                              ? {
                                  ...att,
                                  mention: {
                                    ...att.mention,
                                    content: read.content,
                                    tokenCount: read.tokens,
                                    secretWarnings: read.masked,
                                    github: { ...att.mention.github, include },
                                  },
                                }
                              : att,
                          ),
                        )
                      }
                    />
                  )}
                </Show>
              )}
            </Show>
            <Show when={sandboxedModel()}>
              <IconPillMenu<PermissionLevel>
                {...permissionMenu}
                icon={<ShieldCheck aria-hidden="true" />}
                iconTone={(value) => PERMISSION_TONES[value]}
                tintedTrigger
                label={permissionMenu.sectionLabel}
                placement="up"
                align="start"
              />
            </Show>
            <div class="ura-cmp-anchor">
              <button
                ref={contextTriggerRef}
                type="button"
                class="ura-sidechat-ctx-trigger"
                aria-label={t('sideChat.contextView')}
                title={contextLabel()}
                aria-haspopup="dialog"
                aria-expanded={contextOpen() ? 'true' : 'false'}
                aria-controls={contextOpen() ? contextPopoverId : undefined}
                onClick={() => setContextOpen((prev) => !prev)}
              >
                <ComposerContextRing
                  label={contextLabel()}
                  circumference={CONTEXT_RING_CIRCUMFERENCE}
                  dashOffset={contextStats().dashOffset}
                />
              </button>
              <ComposerPopover
                id={contextPopoverId}
                role="dialog"
                label={t('sideChat.contextView')}
                class="ura-cmp-menu ura-sidechat-ctx-popover"
                open={contextOpen()}
                onClose={() => setContextOpen(false)}
                align="start"
                anchor={() => contextTriggerRef}
              >
                <div class="ura-cmp-section">{t('sideChat.contextView')}</div>
                <div class="ura-sidechat-ctx-meter">
                  <div class="ura-sidechat-ctx-meter-row">
                    <span>{contextLabel()}</span>
                    <span class="ura-sidechat-ctx-mono">{contextStats().pct}%</span>
                  </div>
                  <div class="ura-sidechat-ctx-track">
                    <div
                      class="ura-sidechat-ctx-fill"
                      style={{ width: `${contextStats().pct}%` }}
                    />
                  </div>
                </div>
                <div class="ura-cmp-section">{t('sideChat.contextSources')}</div>
                <div class="ura-sidechat-ctx-list">
                  <Show when={props.anchor}>
                    <div class="ura-sidechat-ctx-row">
                      <span>{t('sideChat.quotedFromMain')}</span>
                      <span class="ura-sidechat-ctx-mono">{t('sideChat.fromMain')}</span>
                    </div>
                  </Show>
                  <Show when={hasGitRepo()}>
                    <div class="ura-sidechat-ctx-row">
                      <span>{t('sideChat.contextWorkspace')}</span>
                      <span class="ura-sidechat-ctx-mono">{activeRepoBranch()}</span>
                    </div>
                  </Show>
                  <div class="ura-sidechat-ctx-row">
                    <span>{t('sideChat.contextTurns', { count: turns().length })}</span>
                    <span class="ura-sidechat-ctx-mono">
                      {formatCompactTokens(contextStats().usedTokens)}
                    </span>
                  </div>
                  <For keyed={false} each={attachments()}>
                    {(item) => (
                      <div class="ura-sidechat-ctx-row">
                        <span class="ura-sidechat-ctx-row-label">{item().label}</span>
                        <button
                          type="button"
                          class="ura-sidechat-chip-remove"
                          aria-label={t('sideChat.removeAttachment', { label: item().label })}
                          onClick={() => removeAttachment(item().id)}
                        >
                          <X class="size-3" aria-hidden="true" />
                        </button>
                      </div>
                    )}
                  </For>
                </div>
              </ComposerPopover>
            </div>
          </>
        }
        capsule={
          <Show when={sandboxedModel()}>
            {(local) => (
              <Show when={props.session}>
                {(session) => (
                  <SideChatModelCapsule
                    session={session()}
                    selection={local()}
                    models={props.models}
                  />
                )}
              </Show>
            )}
          </Show>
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
  readonly modelName: (turn: HydratedTurn) => string;
  readonly readImage?: ChatSession['readImage'];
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
      case 'stopped':
        return t('chat.timeline.status.stopped');
      case 'failed':
        return t('chat.timeline.status.failed');
      default:
        return '';
    }
  };

  const chatDetail = useChatDetail();
  const copyKey = (): string => `reply:${props.turn.turnId}`;

  return (
    <article class="ura-sidechat-turn">
      <div class="ura-chat-user">
        <div class="ura-chat-user-bubble">
          <For each={props.turn.parts.filter((part) => part.kind === 'image')}>
            {(part) => (
              <MessageImage
                digest={part.digest}
                label={part.label ?? 'image'}
                read={props.readImage}
              />
            )}
          </For>
          <MessageText text={props.prompt} github={githubLabels(props.turn.prompt)} />
        </div>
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
              <Show when={chatDetail().showReplyModel}>
                <span class="ura-chat-meta-field ura-chat-model">
                  {props.modelName(props.turn)}
                </span>
              </Show>
              <span class="ura-chat-meta-line">
                <Show when={chatDetail().showReplyModel && props.harnessName(props.turn.harnessId)}>
                  {(name) => (
                    <span class="ura-chat-harness">
                      <HarnessIcon id={props.turn.harnessId ?? ''} />
                      {name()}
                    </span>
                  )}
                </Show>
                <Show when={statusLabel().length > 0}>
                  <span class="ura-chat-status" data-status={status()}>
                    <span class="ura-chat-meta-field">{statusLabel()}</span>
                  </span>
                </Show>
              </span>
            </span>
          </div>
          <div class="ura-chat-footer-controls">
            <div class="ura-chat-rail">
              <Show when={chatDetail().showReplyTime && startedTime()}>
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
          <span class="ura-sa-sc-approval-title">
            {props.approval.change
              ? settingsChangeTitle(t, props.approval.change)
              : props.approval.title}
          </span>
          <Show when={!props.approval.change && props.approval.toolKey}>
            <span class="ura-sa-sc-approval-key font-code">{props.approval.toolKey}</span>
          </Show>
        </div>
      </div>
      <Show when={props.approval.change}>
        {(change) => <SettingsChangeView change={change()} />}
      </Show>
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
