import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, For } from 'solid-js';
import { POPOVER_ITEM_BASE_CLASS, POPOVER_SURFACE_CLASS } from '../../components/primitives/shared';
import { cn } from '../../lib/cn';
import { SegmentedControl } from '../../primitives';

/** The two values of the `corners` option on `GlassPopover`, `GlassMenu` and `Select`. */
export type CornersMode = 'token' | 'concentric';

const CORNER_OPTIONS = [
  { value: 'token', label: 'token' },
  { value: 'concentric', label: 'concentric' },
] as const;

/** The kit's Corners option row: flips a component's `corners` prop between the two modes. */
export function CornersToggle(props: {
  readonly value: CornersMode;
  readonly onChange: (next: CornersMode) => void;
}): JSX.Element {
  return (
    <div class="flex flex-wrap items-center gap-2">
      <span class="text-caption font-label text-fg-secondary">Corners</span>
      <SegmentedControl
        ariaLabel="Corners"
        compact
        value={props.value}
        onChange={props.onChange}
        options={CORNER_OPTIONS}
      />
    </div>
  );
}

/**
 * Live computed radius of the first element matching `probe` inside the readout's box, so the kit
 * shows the pixels a corner really draws (it follows a theme swap after the next resize).
 */
function CornerColumn(props: {
  readonly label: string;
  readonly probe: string;
  readonly children: JSX.Element;
}): JSX.Element {
  const [box, setBox] = createSignal<HTMLDivElement>();
  const [radius, setRadius] = createSignal('');
  createEffect(
    () => [box(), props.probe] as const,
    ([el, probe]) => {
      if (!el) return undefined;
      const measure = (): void => {
        const target = el.querySelector(probe);
        setRadius(target ? getComputedStyle(target).borderTopLeftRadius : '');
      };
      const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(measure) : 0;
      const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
      observer?.observe(el);
      return () => {
        if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
        observer?.disconnect();
      };
    },
  );
  return (
    <div class="flex flex-col gap-2 min-w-0">
      <div class="flex items-center justify-between gap-2 text-caption">
        <span class="font-label text-fg-primary">{props.label}</span>
        <span class="font-code text-fg-muted" data-corner-readout={props.label}>
          {radius() ? `row corner ${radius()}` : ''}
        </span>
      </div>
      <div ref={setBox}>{props.children}</div>
    </div>
  );
}

/** Both corner modes side by side, each with its measured inner radius. */
export function CornersCompare(props: {
  readonly probe: string;
  readonly render: (mode: CornersMode) => JSX.Element;
}): JSX.Element {
  return (
    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
      <For each={CORNER_OPTIONS}>
        {(option) => (
          <CornerColumn label={option.value} probe={props.probe}>
            {props.render(option.value)}
          </CornerColumn>
        )}
      </For>
    </div>
  );
}

/**
 * A resting floating surface drawn with the same classes and role hooks as the open
 * `GlassMenu` / `Select` surface, so both modes can sit side by side without portals.
 * The first row carries the hover fill so its corner is visible against the surface's.
 */
export function StaticFloatingSurface(props: {
  readonly role: 'menu' | 'listbox';
  readonly corners: CornersMode;
  readonly rows: readonly string[];
}): JSX.Element {
  const rowRole = (): 'menuitem' | 'option' => (props.role === 'menu' ? 'menuitem' : 'option');
  return (
    <div
      role={props.role}
      data-corners={props.corners === 'concentric' ? 'concentric' : undefined}
      class={POPOVER_SURFACE_CLASS}
    >
      <For each={props.rows}>
        {(row, index) => (
          <div
            role={rowRole()}
            tabindex={-1}
            class={cn(POPOVER_ITEM_BASE_CLASS, index() === 0 && 'bg-element-fill-hover')}
          >
            {row}
          </div>
        )}
      </For>
    </div>
  );
}

type OuterToken = 'control' | 'floating' | 'panel';
type InsetKey = '0' | '1' | '1.5' | '2' | '3';

/** Literal class names, so Tailwind's scanner generates every combination the playground offers. */
const OUTER_CLASS: Readonly<Record<OuterToken, string>> = {
  control: 'rounded-control concentric-control',
  floating: 'rounded-floating concentric-floating',
  panel: 'rounded-panel concentric-panel',
};
const INSET_CLASS: Readonly<Record<InsetKey, string>> = {
  '0': 'concentric-p-0',
  '1': 'concentric-p-1',
  '1.5': 'concentric-p-1.5',
  '2': 'concentric-p-2',
  '3': 'concentric-p-3',
};

const px = (value: string): number => Number.parseFloat(value) || 0;

/**
 * Foundations playground: pick a parent radius token and inset, and read the corner that
 * `rounded-concentric` draws for the child, next to the formula that produced it.
 */
export function ConcentricPlayground(): JSX.Element {
  const [outer, setOuter] = createSignal<OuterToken>('floating');
  const [inset, setInset] = createSignal<InsetKey>('1.5');
  const [parentEl, setParentEl] = createSignal<HTMLDivElement>();
  const [childEl, setChildEl] = createSignal<HTMLDivElement>();
  const [formula, setFormula] = createSignal('');

  createEffect(
    () => [parentEl(), childEl(), outer(), inset()] as const,
    ([parent, child]) => {
      if (!parent || !child) return undefined;
      const measure = (): void => {
        const p = getComputedStyle(parent);
        const outerPx = px(p.borderTopLeftRadius);
        const padPx = px(p.paddingTop);
        const borderPx = px(p.borderTopWidth);
        const childPx = px(getComputedStyle(child).borderTopLeftRadius);
        setFormula(
          `max(0, ${outerPx} - ${padPx} - ${borderPx}) = ${childPx}px  (outer - inset - border)`,
        );
      };
      const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(measure) : 0;
      return () => {
        if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
      };
    },
  );

  return (
    <div class="flex flex-col gap-4">
      <div class="flex flex-wrap items-center gap-3">
        <SegmentedControl
          ariaLabel="Parent radius"
          compact
          value={outer()}
          onChange={setOuter}
          options={[
            { value: 'control', label: 'control 12' },
            { value: 'floating', label: 'floating 14' },
            { value: 'panel', label: 'panel 16' },
          ]}
        />
        <SegmentedControl
          ariaLabel="Inset"
          compact
          value={inset()}
          onChange={setInset}
          options={[
            { value: '0', label: 'p-0' },
            { value: '1', label: 'p-1' },
            { value: '1.5', label: 'p-1.5' },
            { value: '2', label: 'p-2' },
            { value: '3', label: 'p-3' },
          ]}
        />
      </div>
      <div
        ref={setParentEl}
        class={cn(
          'w-sidebar border border-solid border-border-strong bg-bg-elevated',
          OUTER_CLASS[outer()],
          INSET_CLASS[inset()],
        )}
      >
        <div
          ref={setChildEl}
          class="rounded-concentric bg-element-fill-selected px-3 py-2 text-caption text-fg-primary"
        >
          rounded-concentric
        </div>
      </div>
      <span class="text-caption font-code text-fg-muted" data-concentric-formula="true">
        {formula()}
      </span>
    </div>
  );
}
