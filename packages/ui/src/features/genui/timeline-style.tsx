/**
 * @primitive GenUiStyleScope
 * @invariants
 * - Layer 2 scoped styling wrapper (`.genui-block-content`) for standard timeline GenUI widgets.
 * - Maps optional per-widget styling props (`accent`, `tone`, `variant`, `density`, `striped`,
 *   `bordered`) to scoped `--genui-*` variables and `data-genui-*` attributes strictly inside
 *   `.genui-block-content`, falling back to `--ura-*` defaults when omitted.
 * - Sanitizes `accent` through `sanitizeCssColor` and applies `--genui-accent` via a Solid 2.0
 *   split `createEffect` (zero inline `style={{}}`, zero leakage onto `<InlineBlockHost />`).
 * @consumers `openui-library.tsx`
 */
import type { JSX } from '@solidjs/web';
import { createEffect, createSignal } from 'solid-js';
import { z } from 'zod';
import { applyScopedCssVars, sanitizeCssColor } from './css-sanitizer';

export const TimelineToneSchema = z.enum([
  'neutral',
  'accent',
  'info',
  'success',
  'warning',
  'error',
]);
export const TimelineVariantSchema = z.enum(['default', 'subtle', 'elevated', 'outline']);
export const TimelineDensitySchema = z.enum(['compact', 'comfortable', 'spacious']);

/** Optional per-widget timeline styling props shared across standard GenUI OpenUI components. */
export const TIMELINE_STYLE_PROPS_SHAPE = {
  accent: z.string().optional(),
  tone: TimelineToneSchema.optional(),
  variant: TimelineVariantSchema.optional(),
  density: TimelineDensitySchema.optional(),
  striped: z.boolean().optional(),
  bordered: z.boolean().optional(),
};

export interface TimelineStyleProps {
  readonly accent?: string;
  readonly tone?: z.infer<typeof TimelineToneSchema>;
  readonly variant?: z.infer<typeof TimelineVariantSchema>;
  readonly density?: z.infer<typeof TimelineDensitySchema>;
  readonly striped?: boolean;
  readonly bordered?: boolean;
}

export interface GenUiStyleScopeProps extends TimelineStyleProps {
  readonly children: JSX.Element;
}

const MANAGED_GENUI_VARS = ['--genui-accent'] as const;

export function GenUiStyleScope(props: GenUiStyleScopeProps): JSX.Element {
  const [containerEl, setContainerEl] = createSignal<HTMLDivElement | null>(null);

  createEffect(
    () => ({
      el: containerEl(),
      accent: sanitizeCssColor(props.accent),
    }),
    ({ el, accent }) => {
      if (!el) return;
      applyScopedCssVars(el, { '--genui-accent': accent }, MANAGED_GENUI_VARS);
    },
  );

  return (
    <div
      ref={setContainerEl}
      class="genui-block-content"
      data-genui-tone={props.tone}
      data-genui-variant={props.variant}
      data-genui-density={props.density}
      data-genui-striped={props.striped ? 'true' : undefined}
      data-genui-bordered={props.bordered ? 'true' : undefined}
      data-genui-custom-accent={sanitizeCssColor(props.accent) ? 'true' : undefined}
    >
      {props.children}
    </div>
  );
}
