import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render } from '@solidjs/testing-library';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { SegmentedControl } from '../src/components/primitives/SegmentedControl';
import {
  type InlineDiffPayload,
  registerDefaultChatInlineBlocks,
} from '../src/features/chat/ChatInlineBlocks';
import { createI18n } from '../src/i18n/catalog';
import { InlineBlockHost } from '../src/primitives';
import { createInlineBlockRegistry } from '../src/registries/inlineBlockRegistry';

afterEach(() => {
  cleanup();
});

describe('PR 72 review follow-ups', () => {
  test('a segmented control with no matching value keeps one tab stop, unselected', () => {
    const view = render(() => (
      <SegmentedControl
        ariaLabel="Count"
        value="3"
        options={[
          { value: '1', label: 'One' },
          { value: '2', label: 'Two' },
        ]}
        onChange={() => {}}
      />
    ));
    const buttons = view.getAllByRole('button');
    expect(buttons.map((b) => b.getAttribute('tabindex'))).toEqual(['0', '-1']);
    expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'false']);
  });

  test('a bare hunk body keeps a first "--- " deletion and "+++ " addition', () => {
    const registry = createInlineBlockRegistry();
    registerDefaultChatInlineBlocks(registry);
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <InlineBlockHost<InlineDiffPayload>
          id="diff-bare"
          kind="inline-diff"
          registry={registry}
          payload={{
            toolCallId: 'tc-bare',
            title: 'query.sql',
            summary: '',
            filePath: 'query.sql',
            hunks: [
              {
                hunkId: 'h-1',
                header: '',
                startLine: 1,
                endLine: 2,
                patch: '--- old comment\n+++ new comment\n kept\n',
              },
            ],
          }}
        />
      </PrimitiveI18nProvider>
    ));
    const kinds = [...view.container.querySelectorAll('.ura-inline-diff-line')].map((el) =>
      el.getAttribute('data-kind'),
    );
    expect(kinds).toEqual(['del', 'add', 'ctx']);
  });
});
