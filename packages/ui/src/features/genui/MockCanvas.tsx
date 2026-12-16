/**
 * @primitive MockCanvas
 * @invariants
 * - Enforces the Layer 1 / Layer 3 styling boundary:
 *   - Outer host chrome is the standard GenUI `<EmbeddedSection />` frame (title, `Mock` badge, and
 *     the same quiet ghost **Quote** button as every other GenUI block, binding `editTargetBlockId`),
 *     plus one ghost toggle `<Button />` that flips the preview between Desktop and Mobile.
 *   - Inner preview surface (`.mock-canvas-scope`) is CSS-isolated via `--mock-*` custom
 *     properties sanitized through `sanitizeCssColor`, with zero `--ura-*` chrome inside.
 * - Zero layout chrome (`position: fixed`, custom backdrops, resize handles, or raw literals).
 * - Never submits mock interactions to `interaction-coordinator.ts` or triggers chat turns.
 * @consumers `mock-primitives.tsx`, `openui-library.tsx`, `GenUiBlock.tsx`, `packages/ui/test/`
 */
import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, Show } from 'solid-js';
import { Badge, Button } from '../../components/primitives';
import { DeviceViewport } from '../../primitives/display';
import { Monitor, Smartphone } from '../../primitives/icon';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';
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

  const isMobile = (): boolean => viewport() === 'mobile';

  return (
    <EmbeddedSection
      ariaLabel={`App mock preview: ${resolvedTitle()}`}
      title={resolvedTitle()}
      badge={
        <Badge tone="neutral" size="xs" showIcon={false}>
          Mock
        </Badge>
      }
      actions={
        <Button
          size="xs"
          variant="ghost"
          ariaLabel={isMobile() ? 'Switch to desktop preview' : 'Switch to mobile preview'}
          title={isMobile() ? 'Switch to desktop preview' : 'Switch to mobile preview'}
          onClick={() => setViewport(isMobile() ? 'desktop' : 'mobile')}
        >
          <Show
            when={isMobile()}
            fallback={<Monitor class="w-3 h-3 stroke-icon" aria-hidden="true" />}
          >
            <Smartphone class="w-3 h-3 stroke-icon" aria-hidden="true" />
          </Show>
          <span>{isMobile() ? 'Mobile' : 'Desktop'}</span>
        </Button>
      }
      onQuote={props.onQuote}
    >
      <div class="ura-mock-host-stage" data-mock-canvas="true">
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
    </EmbeddedSection>
  );
}
