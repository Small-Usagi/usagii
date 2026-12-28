import type { JSX } from '@solidjs/web';
import { createSignal, onSettled, Show } from 'solid-js';
import type { ControlPillPort, ControlPillState } from '../lib/control-pill';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from '../lib/sync-signal';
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
  const [state, setState] = createSignal<ControlPillState | null>(null, EXTERNAL_STORE_SIGNAL);
  let row: HTMLDivElement | undefined;

  const measure = (): void => {
    const shown = state();
    if (!shown || !row) return;
    const { width, height } = row.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    props.port.drawn({
      drawing: shown.drawing,
      width: Math.ceil(width * ratio),
      height: Math.ceil(height * ratio),
      scale: Math.round(ratio * 100),
    });
  };

  onSettled(() => {
    void props.port
      .watch((next) => {
        syncFlush(() => setState(next));
        measure();
      })
      .catch((error) => console.warn('the control pill hears nothing', error));
    // The font came later, or the window moved to a screen with another scale.
    void document.fonts?.ready.then(measure);
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  });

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
