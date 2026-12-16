import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { mergeStatements } from '@openuidev/lang-core';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import {
  GenUiBlock,
  type GenUiBlockPayload,
  sanitizeCssColor,
  usagiiOpenUiLibrary,
} from '../src/features/genui';
import { createI18n } from '../src/i18n/catalog';
import type { GenUiBlockState } from '../src/lib/genui-store';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';

afterEach(() => {
  cleanup();
});

function makeOpenUiBlock(
  openuiSource: string,
  extraState?: Record<string, unknown>,
): GenUiBlockState {
  return {
    blockId: 'genui-edit-1',
    turnId: 'turn-1',
    threadId: 'thread-1',
    sourceTier: 'frontier-spec',
    isComplete: true,
    status: 'ready',
    root: null,
    elements: {},
    state: {
      openuiSource,
      ...(extraState ?? {}),
    },
  };
}

describe('Universal editMode patching, timeline styling, and isolated MockCanvas', () => {
  test('patches BarChart -> LineChart and timeline styling via mergeStatements while preserving live openuiVars state', () => {
    const i18n = createI18n('en');
    const initialSource = [
      '$note = "initial"',
      'noteInput = Input("Notes", $note, "Add notes")',
      'chart = BarChart("Quarterly Sales", ["Q1", "Q2"], [{name: "Sales", values: [10, 30]}])',
      'root = Stack([noteInput, chart], "vertical", "md")',
    ].join('\n');

    const [source, setSource] = createSignal(initialSource);
    const localPatches: unknown[] = [];

    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <GenUiBlock
          id="genui-edit-1"
          kind="genui-block"
          payload={
            {
              block: makeOpenUiBlock(source()),
              turnActive: false,
              onSubmit: async () => undefined,
              onLocalPatch: (ops) => {
                localPatches.push(...ops);
              },
            } satisfies GenUiBlockPayload
          }
        />
      </PrimitiveI18nProvider>
    ));

    // Mutate live $note variable via Input before patching.
    const input = view.container.querySelector('input') as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(input.value).toBe('initial');
    fireEvent.input(input, { target: { value: 'edited-by-user' } });
    flush();
    expect(input.value).toBe('edited-by-user');

    // Patch BarChart -> LineChart with scoped Layer 2 timeline styling props (`accent`, `density`).
    const patched = mergeStatements(
      initialSource,
      'chart = LineChart("Quarterly Sales", ["Q1", "Q2"], [{name: "Sales", values: [10, 30]}], null, null, null, "#10b981", "accent", "elevated", "compact", false, true)',
    );
    setSource(patched);
    flush();

    // Live $note value must survive re-parse/patch without replaying initialState.
    const inputAfter = view.container.querySelector('input') as HTMLInputElement;
    expect(inputAfter.value).toBe('edited-by-user');

    // Scoped styling is applied strictly inside `.genui-block-content`.
    const styledScopes = view.container.querySelectorAll('.genui-block-content');
    const customAccentScope = Array.from(styledScopes).find(
      (el) => el.getAttribute('data-genui-custom-accent') === 'true',
    ) as HTMLElement | undefined;
    expect(customAccentScope).toBeTruthy();
    expect(customAccentScope?.style.getPropertyValue('--genui-accent')).toBe('#10b981');
    expect(customAccentScope?.getAttribute('data-genui-density')).toBe('compact');
    expect(customAccentScope?.getAttribute('data-genui-bordered')).toBe('true');
  });

  test('renders non-destructive retryable editError banner while keeping last valid block rendered', () => {
    const i18n = createI18n('en');
    const validSource = 'root = KeyValueCard("Summary", [{k: "Status", v: "Healthy"}])';
    const quoted: unknown[] = [];

    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <GenUiBlock
          id="genui-edit-1"
          kind="genui-block"
          payload={
            {
              block: makeOpenUiBlock(validSource, {
                editError: { message: 'Patch missing root; kept previous block.', retryable: true },
              }),
              turnActive: false,
              onSubmit: async () => undefined,
              onLocalPatch: () => undefined,
              onQuote: (req) => quoted.push(req),
            } satisfies GenUiBlockPayload
          }
        />
      </PrimitiveI18nProvider>
    ));

    expect(view.container.querySelector('[data-openui-edit-error="true"]')).toBeTruthy();
    expect(view.getByText('Patch missing root; kept previous block.')).toBeTruthy();
    // Previous valid block content remains visible and unblanked.
    expect(view.getByText('Healthy')).toBeTruthy();

    fireEvent.click(view.getByRole('button', { name: 'Retry edit' }));
    expect(quoted.length).toBe(1);
  });

  test('sanitizes CSS colors strictly and rejects injection payloads', () => {
    expect(sanitizeCssColor('#2563eb')).toBe('#2563eb');
    expect(sanitizeCssColor('#0f172a80')).toBe('#0f172a80');
    expect(sanitizeCssColor('rgb(16, 185, 129)')).toBe('rgb(16, 185, 129)');
    expect(sanitizeCssColor('hsl(220, 90%, 56%)')).toBe('hsl(220, 90%, 56%)');

    expect(sanitizeCssColor('#fff; background: url(https://evil.test)')).toBeUndefined();
    expect(sanitizeCssColor('expression(alert(1))')).toBeUndefined();
    expect(sanitizeCssColor('url(javascript:alert(1))')).toBeUndefined();
    expect(sanitizeCssColor('red} .app { display: none')).toBeUndefined();
  });

  test('MockCanvas maps sanitized --mock-* vars, isolates interactions locally (zero engine submit), and tolerates null array entries', () => {
    const i18n = createI18n('en');
    const submitted: unknown[] = [];
    const continued: unknown[] = [];
    const quoted: unknown[] = [];

    const mockProgram = [
      'nav = MockNav("Acme", ["Home", null, "Billing"], "Home", "Upgrade")',
      'tabs = MockTabs([{label: "Overview", content: "Overview body"}, null, {label: "Usage", content: "Usage body"}], 0, "pill")',
      'btn = MockButton("Save plan", "primary", "md", "semibold", false)',
      'form = MockForm("Settings", "Apply", [MockInput("Workspace", "acme", "Acme Inc", "text"), MockToggle("Auto-renew", "Monthly", true), btn])',
      'screen = MockScreen("stack", "md", "md", [nav, null, tabs, form])',
      'root = MockCanvas("Acme Billing", "dark", "#10b981", "#0b0f19", "url(https://evil.test)", "lg", "mono", "compact", "desktop", [screen])',
    ].join('\n');

    const [source, setSource] = createSignal(mockProgram);

    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <GenUiBlock
          id="genui-mock-1"
          kind="genui-block"
          payload={
            {
              block: makeOpenUiBlock(source()),
              turnActive: false,
              onSubmit: async (val) => {
                submitted.push(val);
              },
              onLocalPatch: () => undefined,
              onContinueConversation: (msg) => {
                continued.push(msg);
              },
              onQuote: (req) => quoted.push(req),
            } satisfies GenUiBlockPayload
          }
        />
      </PrimitiveI18nProvider>
    ));

    const scope = view.container.querySelector('.mock-canvas-scope') as HTMLElement;
    expect(scope).toBeTruthy();
    expect(scope.getAttribute('data-mock-mode')).toBe('dark');
    expect(scope.getAttribute('data-mock-radius')).toBe('lg');
    expect(scope.getAttribute('data-mock-font')).toBe('mono');
    expect(scope.getAttribute('data-mock-density')).toBe('compact');
    // Valid colors are mapped to --mock-* vars; injection payload for surface is rejected.
    expect(scope.style.getPropertyValue('--mock-accent')).toBe('#10b981');
    expect(scope.style.getPropertyValue('--mock-bg')).toBe('#0b0f19');
    expect(scope.style.getPropertyValue('--mock-surface')).toBe('');

    // Viewport switch toggles Desktop -> Mobile on Layer 1 host frame.
    const viewport = view.container.querySelector('.ura-device-viewport') as HTMLElement;
    expect(viewport.getAttribute('data-viewport')).toBe('desktop');
    fireEvent.click(view.getByRole('button', { name: 'Switch to mobile preview' }));
    flush();
    expect(viewport.getAttribute('data-viewport')).toBe('mobile');

    // Local MockTabs, MockToggle, MockButton, and MockForm interactions stay strictly local.
    fireEvent.click(view.getByRole('tab', { name: 'Usage' }));
    flush();
    expect(view.getByText('Usage body')).toBeTruthy();

    fireEvent.click(view.getByRole('button', { name: /Save plan/i }));
    fireEvent.click(view.getByRole('button', { name: 'Apply' }));
    flush();
    expect(view.getByText(/Preview submitted locally/i)).toBeTruthy();
    expect(submitted).toEqual([]);
    expect(continued).toEqual([]);

    // Patching MockCanvas via mergeStatements preserves active MockTabs selection ("Usage").
    const patchedMock = mergeStatements(
      mockProgram,
      'root = MockCanvas("Acme Billing v2", "light", "#2563eb", null, null, "md", "sans", "comfortable", "desktop", [screen])',
    );
    setSource(patchedMock);
    flush();
    expect(view.getByText('Acme Billing v2')).toBeTruthy();
    expect(scope.getAttribute('data-mock-mode')).toBe('light');
    expect(scope.style.getPropertyValue('--mock-accent')).toBe('#2563eb');
    expect(view.getByText('Usage body')).toBeTruthy();

    // The standard Quote button triggers host quoting with blockId.
    fireEvent.click(view.getByRole('button', { name: 'Quote' }));
    expect(quoted.length).toBe(1);
    expect(usagiiOpenUiLibrary.components.MockCanvas).toBeDefined();
  });

  function renderBlock(source: string, options?: { revisionPending?: boolean }) {
    const continued: string[] = [];
    const submitted: unknown[] = [];
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <GenUiBlock
          id="genui-edit-1"
          kind="genui-block"
          payload={
            {
              block: makeOpenUiBlock(source),
              turnActive: false,
              ...(options?.revisionPending ? { revisionPending: true } : {}),
              onSubmit: async (val) => {
                submitted.push(val);
              },
              onLocalPatch: () => undefined,
              onContinueConversation: (msg) => {
                continued.push(msg);
              },
            } satisfies GenUiBlockPayload
          }
        />
      </PrimitiveI18nProvider>
    ));
    return { view, continued, submitted };
  }

  test('a live ActionButton inside MockCanvas cannot reach the chat; the same button outside can', () => {
    const outside = renderBlock('root = ActionButton("Send outside")');
    fireEvent.click(outside.view.getByRole('button', { name: 'Send outside' }));
    flush();
    expect(outside.continued).toEqual(['Send outside']);
    cleanup();

    const inside = renderBlock(
      [
        'send = ActionButton("Send from preview")',
        'screen = MockScreen("stack", "md", "md", [send])',
        'root = MockCanvas("Preview", "light", null, null, null, "md", "sans", "comfortable", "desktop", [screen])',
      ].join('\n'),
    );
    fireEvent.click(inside.view.getByRole('button', { name: 'Send from preview' }));
    flush();
    expect(inside.continued).toEqual([]);
    expect(inside.submitted).toEqual([]);
  });

  test('a block holding a pending revision from a later turn takes no actions', () => {
    const pending = renderBlock('root = ActionButton("Send")', { revisionPending: true });
    const button = pending.view.getByRole('button', { name: 'Send' });
    fireEvent.click(button);
    flush();
    expect(pending.continued).toEqual([]);
  });

  test('MockTabs with an out-of-range defaultIndex selects, and shows, the first tab', () => {
    const { view } = renderBlock(
      [
        'tabs = MockTabs([{label: "One", content: "Body one"}, {label: "Two", content: "Body two"}], 99)',
        'root = MockCanvas("Tabs", "light", null, null, null, "md", "sans", "comfortable", "desktop", [tabs])',
      ].join('\n'),
    );
    expect(view.getByRole('tab', { name: 'One' }).getAttribute('aria-selected')).toBe('true');
    expect(view.getByRole('tab', { name: 'Two' }).getAttribute('aria-selected')).toBe('false');
    expect(view.getByText('Body one')).toBeTruthy();
  });

  test('a null table cell keeps the following values in their own columns', () => {
    const { view } = renderBlock('root = Table(["Name", "Age", "City"], [["Ada", null, "Perth"]])');
    const cells = Array.from(view.container.querySelectorAll('tbody td')).map((td) =>
      td.textContent?.trim(),
    );
    expect(cells).toEqual(['Ada', '', 'Perth']);
  });
});
