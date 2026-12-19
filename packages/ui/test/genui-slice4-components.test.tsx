import './setup-dom';
import { afterEach, describe, expect, mock, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import type { UiCapabilityTier } from '@usagii/shared';
import { flush } from 'solid-js';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import {
  type GenUiBlockPayload,
  registerGenUiInlineBlocks,
  sanitizeMediaSrc,
} from '../src/features/genui';
import { createI18n } from '../src/i18n/catalog';
import type { GenUiBlockState } from '../src/lib/genui-store';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { InlineBlockHost } from '../src/primitives';
import { createInlineBlockRegistry } from '../src/registries/inlineBlockRegistry';

afterEach(cleanup);

function renderBlock(
  macro: GenUiBlockState['elements'][string],
  overrides: Partial<GenUiBlockPayload> & { readonly autoAcceptSubmit?: boolean } = {},
) {
  const i18n = createI18n('en');
  const registry = createInlineBlockRegistry();
  registerGenUiInlineBlocks(registry);
  const { autoAcceptSubmit, onSubmit, ...rest } = overrides;
  const [block, setBlock] = createSignal<GenUiBlockState>({
    blockId: 'blk-s4',
    turnId: '22222222-2222-4222-8222-222222222222',
    threadId: '11111111-1111-4111-8111-111111111111',
    sourceTier: 'frontier-spec' as UiCapabilityTier,
    root: 'main',
    elements: { main: macro },
    state: {},
    isComplete: true,
    status: 'ready',
  });

  const view = render(() => (
    <PrimitiveI18nProvider i18n={i18n}>
      <InlineBlockHost<GenUiBlockPayload>
        id="test-s4"
        kind="genui-block"
        registry={registry}
        payload={{
          block: block(),
          turnActive: true,
          onSubmit: async (val) => {
            await onSubmit?.(val);
            if (autoAcceptSubmit !== false) {
              setBlock((prev) => ({ ...prev, status: 'submitted', submittedValue: val }));
            }
          },
          onLocalPatch: () => undefined,
          ...rest,
        }}
      />
    </PrimitiveI18nProvider>
  ));
  return { ...view, setBlock };
}

describe('Slice 4 GenUI components', () => {
  test('SecretInput invokes native credential entry and submits only its reference', async () => {
    const globals = window as unknown as Record<string, unknown>;
    const previous = globals.__TAURI_INTERNALS__;
    const inputRef = 'genui:0123456789abcdef0123456789abcdef';
    const nativePrompt = mock(async (_command: string) => inputRef);
    globals.__TAURI_INTERNALS__ = { invoke: nativePrompt };
    const submitted: unknown[] = [];
    try {
      const view = renderBlock(
        {
          type: 'SecretInput',
          props: { title: 'Staging Stripe Key', envVar: 'STRIPE_SECRET_KEY' },
        },
        {
          onSubmit: async (value) => {
            submitted.push(value);
          },
        },
      );
      expect(view.container.querySelector('input[type="password"]')).toBeNull();
      fireEvent.click(view.getByRole('button', { name: 'Provide secret' }));
      await waitFor(() => {
        expect(submitted).toEqual([{ inputRef, envVar: 'STRIPE_SECRET_KEY' }]);
        expect(view.container.querySelector('[data-secret-redacted="true"]')).toBeTruthy();
      });
      expect(nativePrompt).toHaveBeenCalledTimes(1);
      expect(nativePrompt.mock.calls[0]?.[0]).toBe('genui_secret_prompt');
      expect(view.container.textContent).not.toContain(inputRef);
    } finally {
      if (previous === undefined) delete globals.__TAURI_INTERNALS__;
      else globals.__TAURI_INTERNALS__ = previous;
    }
  });

  test('SecretInput masked field shows the placeholder and opens the native prompt', async () => {
    const globals = window as unknown as Record<string, unknown>;
    const previous = globals.__TAURI_INTERNALS__;
    const inputRef = 'genui:fedcba9876543210fedcba9876543210';
    const nativePrompt = mock(async (_command: string) => inputRef);
    globals.__TAURI_INTERNALS__ = { invoke: nativePrompt };
    const submitted: unknown[] = [];
    try {
      const view = renderBlock(
        {
          type: 'SecretInput',
          props: {
            title: 'Staging Stripe API Key',
            envVar: 'STRIPE_SECRET_KEY',
            placeholder: 'sk_test_…',
          },
        },
        {
          onSubmit: async (value) => {
            submitted.push(value);
          },
        },
      );
      const field = view.container.querySelector<HTMLButtonElement>('.ura-masked-field-trigger');
      expect(field).toBeTruthy();
      expect(field?.textContent).toContain('sk_test_…');
      expect(view.container.textContent).toContain('redacted immediately after submit');
      expect(view.container.querySelector('input')).toBeNull();
      fireEvent.click(field as HTMLButtonElement);
      await waitFor(() => {
        expect(submitted).toEqual([{ inputRef, envVar: 'STRIPE_SECRET_KEY' }]);
      });
      expect(nativePrompt).toHaveBeenCalledTimes(1);
      expect(view.container.textContent).not.toContain(inputRef);
    } finally {
      if (previous === undefined) delete globals.__TAURI_INTERNALS__;
      else globals.__TAURI_INTERNALS__ = previous;
    }
  });

  test('PagedPrompt steps through multi-page grill session and submits all answers', async () => {
    const submitted: unknown[] = [];
    const view = renderBlock(
      {
        type: 'PagedPrompt',
        props: {
          title: 'Architecture Grill',
          pages: [
            {
              id: 'routing',
              question: 'Pick quote wiring',
              kind: 'choice',
              opts: [
                { id: 'callback', label: 'Host callback' },
                { id: 'context', label: 'Shared context' },
              ],
            },
            {
              id: 'notes',
              question: 'Any hard constraint?',
              kind: 'text',
              placeholder: 'Type constraint...',
            },
          ],
        },
      },
      {
        onSubmit: async (val) => {
          submitted.push(val);
        },
      },
    );

    expect(view.getByText('Question 1 of 2')).toBeTruthy();
    fireEvent.click(view.getByText('Host callback'));
    fireEvent.click(view.getByRole('button', { name: 'Next' }));
    expect(view.getByText('Question 2 of 2')).toBeTruthy();
    const ta = view.getByLabelText('Any hard constraint?') as HTMLTextAreaElement;
    fireEvent.input(ta, { target: { value: 'Zero chart deps' } });
    fireEvent.click(view.getByRole('button', { name: 'Submit all (2/2)' }));

    await waitFor(() => {
      expect(submitted).toEqual([{ answers: { routing: 'callback', notes: 'Zero chart deps' } }]);
    });
    expect(view.getByText('Completed (2/2)')).toBeTruthy();
  });

  test('PagedPrompt stays open and retryable if engine rejects submission', async () => {
    const view = renderBlock(
      {
        type: 'PagedPrompt',
        props: {
          title: 'Single Page',
          pages: [
            {
              id: 'p1',
              question: 'Pick one',
              kind: 'choice',
              opts: [{ id: 'a', label: 'Option A' }],
            },
          ],
        },
      },
      {
        autoAcceptSubmit: false,
        onSubmit: async () => {
          view.setBlock((prev) => ({
            ...prev,
            status: 'rejected',
            rejectionCode: 'invalid_value',
          }));
        },
      },
    );

    fireEvent.click(view.getByText('Option A'));
    fireEvent.click(view.getByRole('button', { name: 'Submit all (1/1)' }));

    await waitFor(() => {
      expect(view.queryByText('Completed (1/1)')).toBeNull();
    });
    expect(view.getByRole('button', { name: 'Submit all (1/1)' })).toBeTruthy();
  });

  test('StatRow, Chart (bar/line/donut/radar), InfoCardGrid, MediaCards, and CodeSnippet render cleanly', async () => {
    const stat = renderBlock({
      type: 'StatRow',
      props: {
        items: [
          { value: '$7.30Mn', label: 'Total spend', delta: '+4.8%', deltaDir: 'up' },
          { value: '121.8%', label: 'ROI' },
        ],
      },
    });
    expect(stat.getByText('$7.30Mn')).toBeTruthy();
    expect(stat.getByText('+4.8%')).toBeTruthy();
    cleanup();

    for (const kind of ['bar', 'line', 'donut', 'radar'] as const) {
      const chart = renderBlock({
        type: 'Chart',
        props: {
          title: `Demo ${kind}`,
          kind,
          labels: ['Jan', 'Feb', 'Mar'],
          series: [{ name: 'Revenue', values: [10, 20, 30], tone: 'accent' }],
        },
      });
      expect(chart.getByRole('img', { name: `Demo ${kind}` })).toBeTruthy();
      cleanup();
    }

    const donut = renderBlock({
      type: 'Chart',
      props: {
        title: 'Revenue by region',
        kind: 'donut',
        labels: ['North America', 'EMEA', 'APAC', 'LATAM'],
        series: [{ name: 'Revenue', values: [7_420_000, 4_860_000, 2_750_000, 1_160_000] }],
        caption: 'Regional revenue breakdown',
        valuePrefix: '$',
        totalLabel: 'Total sales',
        itemsLabel: 'regions',
      },
    });
    expect(donut.getByText('$16.19M')).toBeTruthy();
    expect(donut.getByText('Total sales')).toBeTruthy();
    expect(donut.getByText('$7.42M · 46%')).toBeTruthy();
    expect(donut.getByText('$1.16M · 7%')).toBeTruthy();
    expect(donut.getByText('Regional revenue breakdown')).toBeTruthy();
    expect(donut.getByText('4 regions · 100%')).toBeTruthy();
    cleanup();

    const radar = renderBlock({
      type: 'Chart',
      props: {
        title: 'Embedded cards vs legacy',
        kind: 'radar',
        labels: ['Speed', 'Contrast', 'Density'],
        series: [
          { name: 'Embedded', values: [88, 96, 50], tone: 'accent' },
          { name: 'Legacy', values: [64, 78, 58], tone: 'info' },
        ],
        caption: 'Embedded redesign vs legacy cards',
        max: 100,
        scaleLabel: '0–100 score',
      },
    });
    const speedRow = radar.container.querySelector('.ura-genui-radar-row');
    expect(speedRow?.textContent).toBe('Speed88 vs 64');
    expect(speedRow?.querySelector('.ura-genui-radar-val[data-tone="accent"]')?.textContent).toBe(
      '88',
    );
    expect(radar.getByText('Embedded redesign vs legacy cards')).toBeTruthy();
    expect(radar.getByText('3 axes · 0–100 score')).toBeTruthy();
    // Only the lead series marks its points, and it draws last so it sits on top.
    const polys = radar.container.querySelectorAll('.ura-genui-radar-poly');
    expect(polys[polys.length - 1]?.getAttribute('data-lead')).toBe('true');
    expect(radar.container.querySelectorAll('.ura-genui-radar-dot')).toHaveLength(3);
    // With max 100, a score of 50 sits halfway out along its spoke: 74 * 0.5 = 37.
    const [cx, cy] = [120, 108];
    const density = radar.container.querySelectorAll('.ura-genui-radar-dot')[2];
    const dx = Number(density?.getAttribute('cx')) - cx;
    const dy = Number(density?.getAttribute('cy')) - cy;
    expect(Math.round(Math.hypot(dx, dy))).toBe(37);
    // The radar names its series in the caption and rows, so it shows no header legend.
    expect(radar.container.querySelector('.ura-genui-chart-legend')).toBeNull();
    fireEvent.pointerEnter(speedRow as Element);
    expect(speedRow?.getAttribute('data-active')).toBe('true');
    expect(
      radar.container.querySelector('.ura-genui-radar-axis[data-active="true"]')?.textContent,
    ).toBe('Speed');
    cleanup();

    // Without a caption, the footer names the series so the rows still say whose value is whose.
    const uncaptioned = renderBlock({
      type: 'Chart',
      props: {
        kind: 'radar',
        labels: ['Speed', 'Contrast', 'Density'],
        series: [
          { name: 'Alice', values: [88, 96, 50] },
          { name: 'Bob', values: [64, 78, 58] },
        ],
      },
    });
    expect(uncaptioned.getByText('Alice vs Bob')).toBeTruthy();
    cleanup();

    const grid = renderBlock({
      type: 'InfoCardGrid',
      props: {
        title: 'Release Snapshot',
        chips: ['dev', '0 errors'],
        items: [
          {
            title: 'Primitives',
            metric: '42',
            metricContext: 'zero classList',
            tone: 'info',
            icon: 'grid',
          },
        ],
      },
    });
    expect(grid.getByText('Release Snapshot')).toBeTruthy();
    expect(grid.getByText('42')).toBeTruthy();
    // Chips sit above the section header, not inside its body.
    const chipRow = grid.container.querySelector('.ura-genui-info-chips');
    const section = grid.container.querySelector('.ura-genui-info-chips + *');
    expect(chipRow?.textContent).toContain('0 errors');
    expect(section?.textContent).toContain('Release Snapshot');
    expect(grid.container.querySelector('.ura-genui-info-icon[data-tone="info"] svg')).toBeTruthy();
    cleanup();

    expect(sanitizeMediaSrc('https://evil.example/tracker.png')).toBeNull();
    expect(sanitizeMediaSrc('//evil.example/tracker.png')).toBeNull();
    expect(sanitizeMediaSrc('/\\evil.example/tracker.png')).toBeNull();
    expect(sanitizeMediaSrc('/assets/preview\t1.png')).toBeNull();
    expect(sanitizeMediaSrc('/assets/preview\n1.png')).toBeNull();
    expect(sanitizeMediaSrc('javascript:alert(1)')).toBeNull();
    expect(sanitizeMediaSrc('/assets/preview.png')).toBe('/assets/preview.png');
    expect(sanitizeMediaSrc('asset://localhost/thumb.webp')).toBe('asset://localhost/thumb.webp');

    const media = renderBlock({
      type: 'MediaCards',
      props: {
        title: 'Snapshots',
        layout: 'stack',
        items: [
          { variant: 'split', title: 'Dark Mode', src: '/assets/dark.png', chips: ['Dark'] },
          {
            variant: 'split',
            title: 'Remote Shot',
            src: 'https://evil.example/shot.png',
            badge: '1440 × 900',
          },
          { variant: 'overlay', title: 'Linked', href: 'javascript:alert(1)' },
          { variant: 'overlay', title: 'Docs', href: 'https://example.com/docs' },
        ],
      },
    });
    expect(media.getByText('Dark Mode')).toBeTruthy();
    expect(media.container.querySelector('.ura-media-chip')?.textContent).toBe('Dark');
    // A blocked source shows the placeholder glyph instead of loading the remote image.
    const remote = media.getByText('Remote Shot').closest('article');
    expect(remote?.querySelector('img')).toBeNull();
    expect(remote?.querySelector('.ura-media-placeholder svg')).toBeTruthy();
    expect(remote?.querySelector('.ura-media-badge')?.textContent).toBe('1440 × 900');
    // Only an http(s) link gets the overlay arrow.
    expect(media.getByText('Linked').closest('article')?.querySelector('a')).toBeNull();
    expect(
      media.getByText('Docs').closest('article')?.querySelector('a')?.getAttribute('href'),
    ).toBe('https://example.com/docs');
    cleanup();

    const code = renderBlock({
      type: 'CodeSnippet',
      props: {
        filename: 'EmbeddedSection.tsx',
        language: 'TSX',
        code: 'const a = 1;\nconst b = 2;',
        highlightLines: [2],
      },
    });
    // The path is cut in the middle when it doesn't fit, with a file-type icon in place of the language badge.
    const head = code.container.querySelector('.ura-genui-snippet-head');
    expect(head?.querySelector('[data-middle-truncate="true"]')?.getAttribute('title')).toBe(
      'EmbeddedSection.tsx',
    );
    // The vendored Material icon once the set has loaded, its extension badge until then.
    const icon = head?.querySelector('.ura-file-icon, .ura-file-ext-icon');
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
    if (icon?.classList.contains('ura-file-ext-icon')) expect(icon.textContent).toBe('TX');
    expect(code.queryByText('TSX')).toBeNull();
    expect(code.container.querySelectorAll('[data-highlighted="true"]').length).toBe(1);
    cleanup();

    const midFile = renderBlock({
      type: 'CodeSnippet',
      props: {
        filename: 'EmbeddedSection.tsx',
        language: 'tsx',
        code: "export function A() {\n  return 'a';\n}",
        highlightLines: [13],
        startLine: 12,
      },
    });
    const box = midFile.container.querySelector('.ura-genui-snippet-box');
    expect(box?.getAttribute('data-wrapped')).toBe('true');
    const numbers = Array.from(
      midFile.container.querySelectorAll('.ura-genui-snippet-ln'),
      (el) => el.textContent,
    );
    expect(numbers).toEqual(['12', '13', '14']);
    const marked = midFile.container.querySelector('[data-highlighted="true"]');
    expect(marked?.querySelector('.ura-genui-snippet-ln')?.textContent).toBe('13');
    // Shiki tokenizes in the render worker, so colored tokens arrive asynchronously.
    await waitFor(
      () => {
        flush();
        const toks = Array.from(
          midFile.container.querySelectorAll('.ura-shiki-tok[data-token-color]'),
          (el) => el.textContent,
        );
        expect(toks).toContain('export');
        expect(toks).toContain('a');
      },
      { timeout: 8000 },
    );
    const wrap = midFile.getByRole('button', { name: 'Wrap lines' });
    expect(wrap.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(wrap);
    flush();
    expect(box?.getAttribute('data-wrapped')).toBe('false');
    expect(wrap.getAttribute('aria-pressed')).toBe('false');
  });
});
