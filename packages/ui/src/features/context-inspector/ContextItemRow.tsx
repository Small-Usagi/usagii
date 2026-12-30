import { Dynamic, type JSX } from '@solidjs/web';
import type { ContextItem } from '@usagii/shared';
import { Match, Show, Switch } from 'solid-js';
import { formatXRayTokens } from '../../components/chat/composer/ContextXRay';
import { Button, IconButton } from '../../primitives';
import {
  Brain,
  FileText,
  Image,
  ListCollapse,
  MessageSquare,
  RotateCcw,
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
  /** Removed along with the message it belongs to, so the message's own Undo brings it back. */
  readonly withMessage: boolean;
  /** Tokens of the largest row, which the size bar is measured against. */
  readonly largest: number;
  /** Tokens the agent would have had to read again, when known. */
  readonly bust: number | undefined;
  readonly asking: boolean;
  /** A change to this item is on its way to the engine. */
  readonly working: boolean;
  readonly onAsk: (asking: boolean) => void;
  readonly onPrune: (options?: PruneOptions) => void;
  readonly onRestore: () => void;
}

/**
 * @feature ContextItemRow
 * @invariants One item of the context: what it is, how much of the context it takes and `[×]`, which
 * turns into Undo in the same place, so focus and pointer stay on it. A pinned item and the chat's
 * first message ask first, in the row. An item a compaction replaced has no control. A removed item
 * says whether the agent can still look it up, and lets the user change that.
 * @consumers `ContextItemList`
 */
export function ContextItemRow(props: ContextItemRowProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const icon = () =>
    props.item.partKey.startsWith('image:') ? Image : KIND_ICONS[props.item.kind];
  const label = () => props.item.label || t(`context.inspector.kind.${props.item.kind}`);
  const state = () => props.item.exclusion?.state;
  const blocked = () => props.item.exclusion?.recallPolicy === 'block_recall';
  const press = (): void => {
    if (state()) props.onRestore();
    else if (props.item.pinned || props.item.rootGoal) props.onAsk(true);
    else props.onPrune();
  };
  return (
    <div
      class="ura-prune-item"
      data-state={props.item.compacted ? 'compacted' : state()}
      data-part={props.item.kind === 'attachment' ? 'files' : 'messages'}
      data-working={props.working ? 'true' : undefined}
    >
      <div class="ura-prune-line">
        <Dynamic component={icon()} class="stroke-icon w-4 h-4 ura-prune-icon" aria-hidden="true" />
        <span class="ura-prune-label" title={label()}>
          {label()}
        </span>
        <Show
          when={!props.item.compacted}
          fallback={<span class="ura-prune-in-summary">{t('context.inspector.compacted')}</span>}
        >
          <span
            class="ura-prune-size"
            aria-hidden="true"
            style={{ '--ura-prune-share': props.item.tokens / props.largest }}
          />
          <span class="ura-prune-tokens">{formatXRayTokens(props.item.tokens)}</span>
        </Show>
        <Show when={!props.item.compacted && !props.withMessage}>
          <span class="ura-prune-control" data-shown={state() ? 'true' : undefined}>
            <IconButton
              size="sm"
              variant="ghost"
              ariaLabel={t(state() ? 'context.inspector.undoItem' : 'context.inspector.prune', {
                item: label(),
              })}
              dataTooltip={t(state() ? 'context.inspector.undo' : 'context.inspector.pruneTooltip')}
              icon={
                <Dynamic
                  component={state() ? RotateCcw : X}
                  class="stroke-icon w-4 h-4"
                  aria-hidden="true"
                />
              }
              onClick={press}
            />
          </span>
        </Show>
      </div>
      <Switch>
        <Match when={!props.withMessage && state() === 'active'}>
          <div class="ura-prune-sub">
            <Show when={!props.item.compacted}>
              <span class="ura-prune-saves">
                {t('context.inspector.saves', {
                  tokens: formatXRayTokens(props.item.exclusion?.tokensSaved ?? 0),
                })}
              </span>
            </Show>
            <span>
              {t(blocked() ? 'context.inspector.lookupBlocked' : 'context.inspector.lookupAllowed')}
            </span>
            <Button
              size="xs"
              variant="ghost"
              disabled={props.working}
              onClick={() =>
                props.onPrune({ recallPolicy: blocked() ? 'allow_recall' : 'block_recall' })
              }
            >
              {t(blocked() ? 'context.inspector.allowLookup' : 'context.inspector.blockLookup')}
            </Button>
          </div>
        </Match>
        <Match when={!props.withMessage && state() === 'staged'}>
          <div class="ura-prune-sub">
            <span>
              {props.bust === undefined
                ? t('context.inspector.stagedOnly')
                : t('context.inspector.staged', { tokens: formatXRayTokens(props.bust) })}
            </span>
            <Button
              size="xs"
              variant="secondary"
              disabled={props.working}
              onClick={() => props.onPrune({ applyNow: true })}
            >
              {t('context.inspector.pruneNow')}
            </Button>
          </div>
        </Match>
        <Match when={props.asking && !state()}>
          <div class="ura-prune-sub" data-asks="true">
            <span>
              {t(props.item.rootGoal ? 'context.inspector.goal' : 'context.inspector.pinned')}
            </span>
            <Button
              size="xs"
              variant="secondary"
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
        </Match>
      </Switch>
    </div>
  );
}
