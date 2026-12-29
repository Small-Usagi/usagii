import { Dynamic, type JSX } from '@solidjs/web';
import type { ContextItem } from '@usagii/shared';
import { Show } from 'solid-js';
import { formatXRayTokens } from '../../components/chat/composer/ContextXRay';
import { Badge, Button, IconButton } from '../../primitives';
import {
  Brain,
  EyeOff,
  FileText,
  Image,
  ListCollapse,
  MessageSquare,
  Search,
  Sparkles,
  Terminal,
  X,
} from '../../primitives/icon';
import { usePrimitiveTranslate } from '../../primitives/shared';
import type { PruneOptions } from './context-items-store';

const KIND_ICONS: Record<ContextItem['kind'], (props: { class?: string }) => JSX.Element> = {
  prompt: MessageSquare,
  attachment: FileText,
  reply: Sparkles,
  thinking: Brain,
  tool: Terminal,
  plan: ListCollapse,
};

export interface ContextItemRowProps {
  readonly item: ContextItem;
  /** Pruned along with the message it belongs to, so the message's own Undo brings it back. */
  readonly withMessage: boolean;
  /** Tokens the agent would have had to read again, when known. */
  readonly bust: number | undefined;
  readonly asking: boolean;
  readonly disabled: boolean;
  readonly onAsk: (asking: boolean) => void;
  readonly onPrune: (options?: PruneOptions) => void;
  readonly onRestore: () => void;
}

/**
 * @feature ContextItemRow
 * @invariants One item of the context: what it is, its tokens and `[×]`, or Undo once pruned. A
 * pinned item and the chat's first message ask first, in the row. An item a compaction replaced has
 * no control. The control shows on hover and focus with a mouse, and always on touch. A pruned item
 * says when the agent may not look it up, and lets the user block or allow that.
 * @consumers `ContextInspectorPane`
 */
export function ContextItemRow(props: ContextItemRowProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const icon = () =>
    props.item.partKey.startsWith('image:') ? Image : KIND_ICONS[props.item.kind];
  const label = () => props.item.label || t(`context.inspector.kind.${props.item.kind}`);
  const state = () => props.item.exclusion?.state;
  const prune = (): void => {
    if (props.item.pinned || props.item.rootGoal) props.onAsk(true);
    else props.onPrune();
  };
  const blocked = () => props.item.exclusion?.recallPolicy === 'block_recall';
  const Lookup = (): JSX.Element => (
    <>
      <Show when={blocked()}>
        <Badge tone="neutral" showIcon={false}>
          {t('context.inspector.lookupBlocked')}
        </Badge>
      </Show>
      <Button
        size="xs"
        variant="ghost"
        disabled={props.disabled}
        dataTooltip={t(
          blocked() ? 'context.inspector.allowTooltip' : 'context.inspector.blockTooltip',
        )}
        leadingIcon={
          <Dynamic
            component={blocked() ? Search : EyeOff}
            class="stroke-icon w-4 h-4"
            aria-hidden="true"
          />
        }
        onClick={() => props.onPrune({ recallPolicy: blocked() ? 'allow_recall' : 'block_recall' })}
      >
        {t(blocked() ? 'context.inspector.allowLookup' : 'context.inspector.blockLookup')}
      </Button>
    </>
  );
  return (
    <li
      class="ura-prune-item"
      data-state={props.item.compacted ? 'compacted' : state()}
      data-part={props.item.kind === 'attachment' ? '' : undefined}
    >
      <span class="ura-prune-icon" title={t(`context.inspector.kind.${props.item.kind}`)}>
        <Dynamic component={icon()} class="stroke-icon w-4 h-4" />
      </span>
      <span class="ura-prune-label" title={label()}>
        {label()}
      </span>
      <span class="ura-prune-tokens">{formatXRayTokens(props.item.tokens)}</span>
      <Show when={!props.item.compacted && !props.withMessage}>
        <Show
          when={!state()}
          fallback={
            <Button size="xs" variant="ghost" disabled={props.disabled} onClick={props.onRestore}>
              {t('context.inspector.undo')}
            </Button>
          }
        >
          <span class="ura-prune-control">
            <IconButton
              size="sm"
              variant="ghost"
              ariaLabel={t('context.inspector.prune', { item: label() })}
              dataTooltip={t('context.inspector.pruneTooltip')}
              disabled={props.disabled}
              icon={<X class="stroke-icon w-4 h-4" aria-hidden="true" />}
              onClick={prune}
            />
          </span>
        </Show>
      </Show>
      <Show when={props.item.compacted}>
        <div class="ura-prune-sub">
          <span class="ura-prune-note">{t('context.inspector.compacted')}</span>
          <Show when={!props.withMessage && props.item.exclusion}>
            <Lookup />
          </Show>
        </div>
      </Show>
      <Show when={!props.withMessage && state() === 'active'}>
        <div class="ura-prune-sub">
          <Badge tone="success" showIcon={false}>
            {t('context.inspector.saves', {
              tokens: formatXRayTokens(props.item.exclusion?.tokensSaved ?? 0),
            })}
          </Badge>
          <Lookup />
        </div>
      </Show>
      <Show when={!props.withMessage && state() === 'staged'}>
        <div class="ura-prune-sub">
          <Badge tone="neutral" showIcon={false}>
            {props.bust === undefined
              ? t('context.inspector.stagedOnly')
              : t('context.inspector.staged', { tokens: formatXRayTokens(props.bust) })}
          </Badge>
          <Button
            size="xs"
            variant="ghost"
            disabled={props.disabled}
            onClick={() => props.onPrune({ applyNow: true })}
          >
            {t('context.inspector.pruneNow')}
          </Button>
          <Lookup />
        </div>
      </Show>
      <Show when={props.asking && !state()}>
        <div class="ura-prune-sub">
          <span class="ura-prune-note">
            {t(props.item.rootGoal ? 'context.inspector.goal' : 'context.inspector.pinned')}
          </span>
          <Button
            size="xs"
            variant="secondary"
            disabled={props.disabled}
            onClick={() => {
              props.onAsk(false);
              props.onPrune({
                ...(props.item.pinned ? { forceUnpin: true } : {}),
                ...(props.item.rootGoal ? { confirmRootGoal: true } : {}),
              });
            }}
          >
            {t(props.item.rootGoal ? 'context.inspector.goalPrune' : 'context.inspector.unpin')}
          </Button>
          <Button size="xs" variant="ghost" onClick={() => props.onAsk(false)}>
            {t('context.inspector.keep')}
          </Button>
        </div>
      </Show>
    </li>
  );
}
