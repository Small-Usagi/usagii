import type { JSX } from '@solidjs/web';
import type { DevTarget } from '@usagii/shared';
import { For, Show, useContext } from 'solid-js';
import { IconButton, PillButton, UnstyledButton, usePrimitiveTranslate } from '../../primitives';
import {
  ComputerProgramming,
  Globe,
  MagicWand,
  Play,
  Replay,
  Square,
  Terminal,
} from '../../primitives/icon';
import { Collapse } from '../../primitives/motion';
import { DevServersContext, type DevServersHost, spanText, statusText, useClock } from './host';
import { anchorTurnId, type DevServerRun, isLive } from './runs';
import { previewUrl } from './useDevServerStore';

const ICON = 'stroke-icon w-3.5 h-3.5 shrink-0';

/**
 * @feature DevServerCard
 * @invariants
 * - Stands in the chat where the server was started: what runs, for how long, and what can be done about it. The command
 *   is left to the drawer and the title bar menu.
 * - A crash shows its reason, and Ask agent to fix writes it into the message box without sending.
 * - Once stopped it folds to one line with how long the server ran.
 * @consumers `DevServerCards`
 */
function DevServerCard(props: {
  readonly run: DevServerRun;
  readonly host: DevServersHost;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const ended = (): boolean => props.run.endedAt !== undefined;
  const target = (): DevTarget | undefined =>
    props.host.store.find(props.run.path, props.run.targetId);
  const status = (): DevTarget['status'] => (ended() ? 'idle' : (target()?.status ?? 'idle'));
  const live = (): boolean => !ended() && isLive(target());
  const now = useClock(live);
  const title = (): string => {
    if (!ended()) return t('devserver.card');
    const span = spanText(t, (props.run.endedAt ?? 0) - props.run.startedAt);
    return span ? t('devserver.ranFor', { time: span }) : t('devserver.ranBriefly');
  };
  const again = (): void =>
    props.host.report(props.host.store.restart(props.run.path, props.run.targetId, props.run));

  return (
    <section class="ura-dev-card" data-status={ended() ? 'ended' : status()} aria-label={title()}>
      <div class="ura-dev-card-top">
        <ComputerProgramming class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
        <span class="ura-dev-card-title">{title()}</span>
        <Show
          when={ended()}
          fallback={
            <span class="ura-dev-status" data-status={status()}>
              {statusText(t, target(), now())}
            </span>
          }
        >
          <Show when={!isLive(target())}>
            <UnstyledButton variant="inline-link" onClick={again}>
              {t('devserver.startAgain')}
            </UnstyledButton>
          </Show>
        </Show>
      </div>
      <Collapse open={!ended()}>
        <p class="ura-dev-card-place">
          {t('devserver.in', { name: props.run.label, place: props.host.placeOf(props.run.path) })}
        </p>
        <Show when={status() === 'error' && target()?.errorMessage}>
          {(reason) => <code class="ura-dev-reason">{reason()}</code>}
        </Show>
        <div class="ura-dev-actions">
          <Show when={status() === 'error' && target()}>
            {(broken) => (
              <PillButton
                size="xs"
                variant="secondary"
                leadingIcon={<MagicWand class={ICON} aria-hidden="true" />}
                onClick={() => props.host.askToFix({ path: props.run.path, target: broken() })}
              >
                {t('devserver.fix')}
              </PillButton>
            )}
          </Show>
          <Show when={status() === 'running' && target()}>
            {(running) => (
              <Show when={previewUrl(running())}>
                <PillButton
                  size="xs"
                  variant="secondary"
                  leadingIcon={<Globe class={ICON} aria-hidden="true" />}
                  onClick={() => props.host.store.openPreview(running())}
                >
                  {t('devserver.preview')}
                </PillButton>
              </Show>
            )}
          </Show>
          <Show when={live()}>
            <PillButton
              size="xs"
              variant="secondary"
              leadingIcon={<Square class={ICON} aria-hidden="true" />}
              onClick={() =>
                props.host.report(props.host.store.stop(props.run.targetId, props.run.path))
              }
            >
              {t('devserver.stopShort')}
            </PillButton>
          </Show>
          <Show when={status() === 'error'}>
            <PillButton
              size="xs"
              variant="secondary"
              leadingIcon={<Play class={ICON} aria-hidden="true" />}
              onClick={again}
            >
              {t('devserver.startAgain')}
            </PillButton>
          </Show>
          <span class="ura-dev-actions-end">
            <Show when={status() === 'running'}>
              <IconButton
                size="sm"
                ariaLabel={t('devserver.restart')}
                icon={<Replay class={ICON} aria-hidden="true" />}
                onClick={again}
              />
            </Show>
            <Show when={!ended() && target()?.ptyId}>
              {(ptyId) => (
                <IconButton
                  size="sm"
                  ariaLabel={t('devserver.terminal')}
                  icon={<Terminal class={ICON} aria-hidden="true" />}
                  onClick={() => props.host.store.focusTerminal(ptyId())}
                />
              )}
            </Show>
          </span>
        </div>
      </Collapse>
    </section>
  );
}

/** The dev servers started after one turn and before the next. Draws nothing where the shell offers none. */
export function DevServerCards(props: {
  readonly threadId: string | null;
  readonly turnId: string;
  readonly turns: readonly { readonly turnId: string; readonly startedAt?: number }[];
}): JSX.Element {
  const host = useContext(DevServersContext);
  const here = (): readonly DevServerRun[] =>
    (host?.store.runs() ?? []).filter(
      (run) =>
        run.threadId === props.threadId && anchorTurnId(run.anchorAt, props.turns) === props.turnId,
    );
  return (
    <Show when={host}>
      {(ready) => (
        <For each={here()} keyed={(run) => run.id}>
          {(run) => <DevServerCard run={run()} host={ready()} />}
        </For>
      )}
    </Show>
  );
}
