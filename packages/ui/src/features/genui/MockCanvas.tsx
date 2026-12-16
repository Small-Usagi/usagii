/**
 * @primitive MockCanvas
 * @invariants
 * - Enforces the Layer 1 / Layer 3 styling boundary:
 *   - Outer host chrome (`.ura-mock-host`) stays strictly locked to Usagii `--ura-*` tokens and
 *     reuses `<SegmentedControl />` (`Desktop` / `Mobile` viewport preview) + `<PillButton />`
 *     (**Edit / Quote Mock** binding `editTargetBlockId`).
 *   - Inner preview surface (`.mock-canvas-scope`) is CSS-isolated via `--mock-*` custom
 *     properties sanitized through `sanitizeCssColor`, with zero `--ura-*` chrome inside.
 * - Zero layout chrome (`position: fixed`, custom backdrops, resize handles, or raw literals).
 * - Never submits mock interactions to `interaction-coordinator.ts` or triggers chat turns.
 * @consumers `mock-primitives.tsx`, `openui-library.tsx`, `GenUiBlock.tsx`, `packages/ui/test/`
 */
import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, Show } from 'solid-js';
import { Badge } from '../../components/primitives';
import { PillButton } from '../../primitives/controls/PillButton';
import { SegmentedControl } from '../../primitives/controls/SegmentedControl';
import { DeviceViewport } from '../../primitives/display';
import { QuoteChat } from '../../primitives/icon';
import { applyScopedCssVars, sanitizeCssColor } from './css-sanitizer';
import './mock-canvas.css';

export type MockCanvasMode = 'light' | 'dark';
export type MockCanvasRadius = 'none' | 'sm' | 'md' | 'lg' | 'full';
export type MockCanvasFont = 'sans' | 'serif' | 'mono';
export type MockCanvasDensity = 'compact' | 'comfortable' | 'spacious';
export type MockCanvasViewport = 'desktop' | 'mobile';

export interface MockCanvasProps {
  readonly title?: string;
  readonly mode?: MockCanvasMode;
  readonly accent?: string;
  readonly canvas?: string;
  readonly surface?: string;
  readonly radius?: MockCanvasRadius;
  readonly font?: MockCanvasFont;
  readonly density?: MockCanvasDensity;
  readonly viewport?: MockCanvasViewport;
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
  readonly children: JSX.Element;
}

const MANAGED_MOCK_VARS = ['--mock-accent', '--mock-bg', '--mock-surface'] as const;

const VIEWPORT_OPTIONS = [
  { value: 'desktop', label: 'Desktop' },
  { value: 'mobile', label: 'Mobile' },
] as const;

export function MockCanvas(props: MockCanvasProps): JSX.Element {
  const [viewport, setViewport] = createSignal<MockCanvasViewport>('desktop');
  const [scopeEl, setScopeEl] = createSignal<HTMLDivElement | null>(null);

  createEffect(
    () => props.viewport,
    (nextViewport) => {
      if (nextViewport === 'desktop' || nextViewport === 'mobile') {
        setViewport(nextViewport);
      }
    },
  );

  createEffect(
    () => ({
      el: scopeEl(),
      accent: sanitizeCssColor(props.accent),
      canvas: sanitizeCssColor(props.canvas),
      surface: sanitizeCssColor(props.surface),
    }),
    ({ el, accent, canvas, surface }) => {
      if (!el) return;
      applyScopedCssVars(
        el,
        {
          '--mock-accent': accent,
          '--mock-bg': canvas,
          '--mock-surface': surface,
        },
        MANAGED_MOCK_VARS,
      );
    },
  );

  const resolvedTitle = (): string => props.title?.trim() || 'App Preview';

  return (
    <section
      class="ura-mock-host"
      data-mock-canvas="true"
      aria-label={`App mock preview: ${resolvedTitle()}`}
    >
      <header class="ura-mock-host-header">
        <div class="ura-mock-host-title-group">
          <h4 class="ura-mock-host-title">{resolvedTitle()}</h4>
          <Badge tone="neutral" size="xs" showIcon={false}>
            Mock
          </Badge>
        </div>
        <div class="ura-mock-host-controls">
          <SegmentedControl
            ariaLabel="Preview viewport"
            compact
            value={viewport()}
            options={[...VIEWPORT_OPTIONS]}
            onChange={(next) => {
              if (next === 'desktop' || next === 'mobile') {
                setViewport(next);
              }
            }}
          />
          <Show when={props.onQuote}>
            {(onQuote) => (
              <PillButton
                size="xs"
                variant="secondary"
                onClick={(event) => onQuote()(event.currentTarget)}
              >
                <QuoteChat class="w-3 h-3 stroke-icon" aria-hidden="true" />
                <span>Edit / Quote Mock</span>
              </PillButton>
            )}
          </Show>
        </div>
      </header>

      <div class="ura-mock-host-stage">
        <DeviceViewport mode={viewport()}>
          <div
            ref={setScopeEl}
            class="mock-canvas-scope"
            data-mock-mode={props.mode ?? 'light'}
            data-mock-radius={props.radius ?? 'md'}
            data-mock-font={props.font ?? 'sans'}
            data-mock-density={props.density ?? 'comfortable'}
          >
            {props.children}
          </div>
        </DeviceViewport>
      </div>
    </section>
  );
}
