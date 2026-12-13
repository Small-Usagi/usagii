import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import type { UiCapabilityTier } from '@usagii/shared';
import { createSignal } from 'solid-js';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import {
  formatQuotedReferencesForPrompt,
  type GenUiBlockPayload,
  type GenUiQuotedReference,
  GenUiQuotePopover,
  type GenUiQuoteRequest,
  GenUiReferenceChips,
  registerGenUiInlineBlocks,
} from '../src/features/genui';
import { createI18n } from '../src/i18n/catalog';
import type { GenUiBlockState } from '../src/lib/genui-store';
import { InlineBlockHost } from '../src/primitives';
import { createInlineBlockRegistry } from '../src/registries/inlineBlockRegistry';

afterEach(cleanup);

describe('Slice 5: Quote-to-Composer flow', () => {
  test('clicking Quote opens GlassPopover, commits comment to an inline chip, shows it on hover, and supports remove', () => {
    const i18n = createI18n('en');
    const registry = createInlineBlockRegistry();
    registerGenUiInlineBlocks(registry);

    const block: GenUiBlockState = {
      blockId: 'blk-quote-1',
      turnId: '22222222-2222-4222-8222-222222222222',
      threadId: '11111111-1111-4111-8111-111111111111',
      sourceTier: 'frontier-spec' as UiCapabilityTier,
      root: 'main',
      elements: {
        main: {
          type: 'StatRow',
          props: {
            title: '2025 YTD Summary',
            items: [{ value: '$7.30Mn', label: 'Total spend', delta: '+4.8%', deltaDir: 'up' }],
          },
        },
      },
      state: {},
      isComplete: true,
      status: 'ready',
    };

    const [quoteReq, setQuoteReq] = createSignal<GenUiQuoteRequest | null>(null);
    const [refs, setRefs] = createSignal<readonly GenUiQuotedReference[]>([]);

    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <InlineBlockHost<GenUiBlockPayload>
          id="quote-test"
          kind="genui-block"
          registry={registry}
          payload={{
            block,
            turnActive: true,
            onSubmit: async () => undefined,
            onLocalPatch: () => undefined,
            onQuote: (req) => setQuoteReq(req),
          }}
        />
        <GenUiQuotePopover
          request={quoteReq()}
          onClose={() => setQuoteReq(null)}
          onCommit={(ref) => setRefs((prev) => [...prev, ref])}
        />
        <GenUiReferenceChips
          references={refs()}
          onRemove={(id) => setRefs((prev) => prev.filter((r) => r.id !== id))}
        />
      </PrimitiveI18nProvider>
    ));

    fireEvent.click(view.getByRole('button', { name: 'Quote' }));
    const commentBox = view.getByLabelText('Comment on referenced block') as HTMLTextAreaElement;
    fireEvent.input(commentBox, { target: { value: 'Break this down by region' } });
    fireEvent.click(view.getByRole('button', { name: 'Add to composer' }));

    const chips = view.getByRole('list', { name: 'Referenced blocks (1)' });
    expect(chips.textContent).toContain('2025 YTD Summary');
    expect(view.queryByText('Break this down by region')).toBeNull();

    const label = view.getByRole('button', { name: '2025 YTD Summary' });
    fireEvent.pointerEnter(label);
    const tooltip = view.getByRole('tooltip');
    expect(tooltip.textContent).toContain('Break this down by region');
    expect(label.getAttribute('aria-describedby')).toBe(tooltip.id);
    expect(formatQuotedReferencesForPrompt(refs())).toContain('Break this down by region');

    fireEvent.click(view.getByRole('button', { name: 'Remove reference 2025 YTD Summary' }));
    expect(view.queryByRole('list', { name: 'Referenced blocks (1)' })).toBeNull();
  });
});

test('the quote peek is padded once, snugly, by its own surface', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../src/styles/index.css', import.meta.url), 'utf8');
  expect(css).toMatch(
    /\[data-popover-surface="true"\]\[role="tooltip"\]\.rounded-floating:has\(\s*> \.ura-chat-ref-popover-body\s*\) \{\s*padding: var\(--ura-space-2\) var\(--ura-space-2_5\);/,
  );
  const body = css.slice(css.indexOf('.ura-chat-ref-popover-body {'));
  expect(body.slice(0, body.indexOf('}'))).not.toContain('padding');
});
