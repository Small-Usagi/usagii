import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, flush, Show } from 'solid-js';
import type { ControlPillPort, ControlPillState } from '../lib/control-pill';
import { createFormatForDisplay, type Hotkey, splitKeys } from '../primitives/hotkeys';
import { usePrimitiveTranslate } from '../primitives/shared';
import { ComputerControlPill } from '../primitives/webview-surface/ComputerControlPill';

/**
 * The whole page of the small window over other apps while an agent controls the computer. It says how big it is after
 * every change: the window has exactly that size, so it never takes a click meant for the app below.
 */
export function ControlPillWindow(props: { readonly port: ControlPillPort }): JSX.Element {
  const t = usePrimitiveTranslate();
  const format = createFormatForDisplay();
  const [state, setState] = createSignal<ControlPillState | null>(null);
  let row: HTMLDivElement | undefined;

  const measure = (port: ControlPillPort): void => {
    const shown = state();
    if (!shown || !row) return;
    const { width, height } = row.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    port.drawn({
      drawing: shown.drawing,
      width: Math.ceil(width * ratio),
      height: Math.ceil(height * ratio),
      scale: Math.round(ratio * 100),
    });
  };

  createEffect(
    () => props.port,
    (port) => {
      let active = true;
      const report = (): void => {
        if (active) measure(port);
      };
      void port
        .watch((next) => {
          if (!active) return;
          setState(next);
          flush();
          measure(port);
        })
        .catch((error) => console.warn('the control pill hears nothing', error));
      // The font came later, or the window moved to a screen with another scale.
      void document.fonts?.ready.then(report);
      window.addEventListener('resize', report);
      return () => {
        active = false;
        window.removeEventListener('resize', report);
      };
    },
  );

  return (
    <div ref={row} class="w-max">
      <Show when={state()}>
        {(shown) => (
          <ComputerControlPill
            paused={shown().paused}
            labels={{
              group: t('computer.title'),
              status: t(shown().paused ? 'computer.pill.paused' : 'computer.pill.controlling', {
                app: shown().app,
              }),
              goOn: t('computer.pill.goOn'),
              stop: t('computer.stop.keys.label'),
            }}
            keys={shown().keys ? splitKeys(format(shown().keys as Hotkey)) : []}
            onGoOn={() => props.port.goOn(shown().lease)}
            onStop={() => props.port.stop()}
          />
        )}
      </Show>
    </div>
  );
}
