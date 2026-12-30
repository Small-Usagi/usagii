import { Dynamic, type JSX } from '@solidjs/web';
import type { ContextItem, ContextItemPreview } from '@usagii/shared';
import { createUniqueId, Match, Show, Switch } from 'solid-js';
import { formatXRayTokens } from '../../components/chat/composer/ContextXRay';
import { Button, IconButton, UnstyledButton } from '../../primitives';
import {
  Brain,
  ChatBot,
  ChatRound,
  ChevronRight,
  FileText,
  Image,
  ListCollapse,
  RotateCcw,
  Wrench,
  X,
} from '../../primitives/icon';
import { Collapse } from '../../primitives/motion';
import { usePrimitiveTranslate } from '../../primitives/shared';
import type { PruneOptions } from './context-items-store';
import { type ListRow, plainLabel } from './context-list';

/** The tool icon is the one of the tool blocks in the chat. */
export const KIND_ICONS: Record<ContextItem['kind'], (props: { class?: string }) => JSX.Element> = {
  prompt: ChatRound,
  attachment: FileText,
  reply: ChatBot,
  thinking: Brain,
  tool: Wrench,
  plan: ListCollapse,
};

export interface ContextItemRowProps {
  readonly item: ContextItem;
  /** Removed along with the message it belongs to, so the message's own Undo brings it back. */
  readonly withMessage: boolean;
  /** The heading above it; the row does not say again what that already says. */
  readonly under: (ListRow & { readonly kind: 'item' })['under'];
  readonly saysSummarized: boolean;
  readonly open: boolean;
  /** The start of its text; `undefined` until read, `null` when that failed. */
  readonly preview: ContextItemPreview | null | undefined;
  readonly onToggle: () => void;
  readonly onGoTo: (() => void) | undefined;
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
 * @invariants One item of the context: how it starts, what it is, how much of the context it takes and `[×]`, which
 * turns into Undo in the same place, so focus and pointer stay on it. A pinned item and the chat's
 * first message ask first, in the row. An item a compaction replaced has no control. A removed item
 * says whether the agent can still look it up, and lets the user change that, also while it waits to leave.
 * The control ignores presses while a change is on its way, but keeps focus.
 * The row is one line that fades out where it is cut. It shows its type unless the heading does, and
 * a prompt under its own words is just called Prompt.
 * The row opens to the start of its text and the way to its message; the whole text is never shown.
 * @consumers `ContextItemList`
 */
export function ContextItemRow(props: ContextItemRowProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const icon = () =>
    props.item.partKey.startsWith('image:') ? Image : KIND_ICONS[props.item.kind];
  const kind = () => t(`context.inspector.kind.${props.item.kind}`);
  const label = () => plainLabel(props.item) || kind();
  const isHeading = () =>
    props.under === 'request' && props.item.kind === 'prompt' && props.item.partKey === '';
  const bodyId = `ura-context-item-${createUniqueId()}`;
  const state = () => props.item.exclusion?.state;
  const blocked = () => props.item.exclusion?.recallPolicy === 'block_recall';
  const press = (): void => {
    if (state()) props.onRestore();
    else if (props.item.pinned || props.item.rootGoal) props.onAsk(true);
    else props.onPrune();
  };
  const Lookup = (): JSX.Element => (
    <>
      <span>
        {t(blocked() ? 'context.inspector.lookupBlocked' : 'context.inspector.lookupAllowed')}
      </span>
      <Button
        size="xs"
        variant="ghost"
        disabled={props.working}
        onClick={() => props.onPrune({ recallPolicy: blocked() ? 'allow_recall' : 'block_recall' })}
      >
        {t(blocked() ? 'context.inspector.allowLookup' : 'context.inspector.blockLookup')}
      </Button>
    </>
  );
  return (
    <div
      class="ura-prune-item"
      data-state={props.item.compacted ? 'compacted' : state()}
      data-open={props.open ? 'true' : 'false'}
      data-working={props.working ? 'true' : undefined}
    >
      <div class="ura-prune-line">
        <UnstyledButton
          variant="context-row"
          aria-expanded={props.open ? 'true' : 'false'}
          aria-controls={bodyId}
          onClick={() => props.onToggle()}
        >
          <ChevronRight class="stroke-icon w-3.5 h-3.5 ura-prune-chevron" aria-hidden="true" />
          <Show when={props.under !== 'kind'}>
            <Dynamic
              component={icon()}
              class="stroke-icon w-4 h-4 ura-prune-icon"
              aria-hidden="true"
            />
            <Show when={!isHeading()}>
              <span class="sr-only">{kind()}</span>
            </Show>
          </Show>
          <span class="ura-prune-label">{isHeading() ? kind() : label()}</span>
        </UnstyledButton>
        <Show
          when={!props.item.compacted}
          fallback={
            <Show when={props.saysSummarized}>
              <span class="ura-prune-in-summary">{t('context.inspector.compacted')}</span>
            </Show>
          }
        >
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
              unavailable={props.working}
              onClick={press}
            />
          </span>
        </Show>
      </div>
      <Collapse id={bodyId} open={props.open && props.preview !== undefined} lazy>
        <div class="ura-prune-body">
          <Show
            when={props.preview?.text}
            fallback={
              <p class="ura-prune-note">
                {t(
                  props.preview === null
                    ? 'context.inspector.noPreview'
                    : 'context.inspector.noText',
                )}
              </p>
            }
          >
            <p
              class="ura-prune-preview"
              data-cut={
                (props.preview?.length ?? 0) > (props.preview?.text.length ?? 0)
                  ? 'true'
                  : undefined
              }
            >
              {props.preview?.text}
            </p>
          </Show>
          <div class="ura-prune-body-foot">
            <span class="ura-prune-note">
              <Show when={props.preview?.length}>
                {(length) => t('context.inspector.length', { count: length().toLocaleString() })}
              </Show>
            </span>
            <Show when={props.onGoTo}>
              <Button size="xs" variant="secondary" onClick={() => props.onGoTo?.()}>
                {t('context.inspector.goTo')}
              </Button>
            </Show>
          </div>
        </div>
      </Collapse>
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
            <Lookup />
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
            <Lookup />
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
