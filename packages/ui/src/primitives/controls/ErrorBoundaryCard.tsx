import type { JSX } from '@solidjs/web';
import { createSignal, createUniqueId, Errored, Show } from 'solid-js';
import { EmptyState } from '../display/EmptyState';
import { Collapse } from '../motion/Collapse';
import { usePrimitiveTranslate } from '../shared';
import { ErrorIcon } from '../shared-icons';
import { PillButton } from './PillButton';

/** Props for {@link ErrorBoundaryCard}. */
export interface ErrorBoundaryCardProps {
  /** What failed, as the user knows it ("Settings"); becomes the localized title. */
  readonly name?: string;
  readonly title?: string;
  /** `card` (default): a boxed alert between other content. `surface`: centred in the whole pane, drawer or dialog. */
  readonly layout?: 'card' | 'surface';
  readonly retryLabel?: string;
  readonly onReset?: () => void;
  readonly children: JSX.Element;
}

function errorMessage(err: unknown): string | undefined {
  const text = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  return text.trim() || undefined;
}

/**
 * @primitive ErrorBoundaryCard
 * @invariants
 * - Isolates runtime rendering errors in plugins, mods, inline blocks, or pane views using Solid 2.0 `<Errored>`.
 * - `layout="surface"` fills its host and centres the message, with Try again and the technical text behind Show
 *   details, so a crashed pane or dialog never shows a banner stuck to its edge.
 * - Uses locked `--ura-safety-error-*` tokens and pill retry action so failures never crash the workspace shell.
 * @consumers `<PaneContainer />`, `<SecondaryDrawerHost />`, `<ModalHost />` (`surface`), `<InlineBlockHost />` (`card`), plugin/mod mounts
 */
export function ErrorBoundaryCard(props: ErrorBoundaryCardProps): JSX.Element {
  return (
    <Errored
      fallback={(err, reset) => {
        const retry = () => {
          props.onReset?.();
          reset();
        };
        return (
          <Show
            when={props.layout === 'surface'}
            fallback={<CardError {...props} message={errorMessage(err())} onRetry={retry} />}
          >
            <SurfaceError {...props} message={errorMessage(err())} onRetry={retry} />
          </Show>
        );
      }}
    >
      {props.children}
    </Errored>
  );
}

interface ErrorViewProps extends Omit<ErrorBoundaryCardProps, 'children'> {
  readonly message: string | undefined;
  readonly onRetry: () => void;
}

function useTitle(props: ErrorViewProps): () => string {
  const t = usePrimitiveTranslate();
  return () =>
    props.title ??
    (props.name ? t('surface.crash.title', { name: props.name }) : t('surface.crash.untitled'));
}

function SurfaceError(props: ErrorViewProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const title = useTitle(props);
  const detailsId = createUniqueId();
  const [details, setDetails] = createSignal(false);
  return (
    <div role="alert" data-error-boundary-card="true" class="ura-crash-surface">
      <EmptyState
        icon={<ErrorIcon />}
        title={title()}
        description={t('surface.crash.info')}
        action={
          <>
            <PillButton variant="primary" size="sm" onClick={() => props.onRetry()}>
              {props.retryLabel ?? t('surface.crash.retry')}
            </PillButton>
            <Show when={props.message}>
              <PillButton
                variant="secondary"
                size="sm"
                ariaExpanded={details()}
                ariaControls={detailsId}
                onClick={() => setDetails(!details())}
              >
                {t(details() ? 'surface.crash.hide' : 'surface.crash.show')}
              </PillButton>
            </Show>
          </>
        }
      />
      <Show when={props.message}>
        {(message) => (
          <Collapse id={detailsId} open={details()} class="ura-crash-details">
            <code>{message()}</code>
          </Collapse>
        )}
      </Show>
    </div>
  );
}

function CardError(props: ErrorViewProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const title = useTitle(props);
  return (
    <div
      role="alert"
      data-error-boundary-card="true"
      class="flex flex-col gap-3 rounded-control bg-safety-error-bg p-4 text-safety-error-fg font-ui"
    >
      <div class="flex items-start gap-2">
        <ErrorIcon />
        <div class="min-w-0 flex-1 flex flex-col gap-1">
          <span class="text-body font-heading text-safety-error-fg">{title()}</span>
          <span class="text-caption font-code text-fg-secondary break-words">
            {props.message ?? t('surface.crash.info')}
          </span>
        </div>
      </div>
      <Show when={props.retryLabel !== undefined || props.onReset !== undefined}>
        <div class="flex items-center justify-end">
          <PillButton variant="destructive" size="sm" onClick={() => props.onRetry()}>
            {props.retryLabel ?? t('surface.crash.retry')}
          </PillButton>
        </div>
      </Show>
    </div>
  );
}
