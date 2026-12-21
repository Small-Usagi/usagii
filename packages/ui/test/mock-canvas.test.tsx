import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { mergeStatements } from '@openuidev/lang-core';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { For, flush } from 'solid-js';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import {
  buildMockCanvasCsp,
  compileMockSrcdoc,
  GenUiBlock,
  type GenUiBlockPayload,
  MOCK_BODY_PADDING_PX,
  MOCK_ROOT_ID,
  MockCanvas,
  MockPreviewReceiptPill,
  sanitizeCssColor,
  usagiiOpenUiLibrary,
} from '../src/features/genui';
import { createI18n } from '../src/i18n/catalog';
import type { GenUiBlockState } from '../src/lib/genui-store';
import { createMockPreviewController } from '../src/lib/mock-preview-controller';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { type RightPaneColumnState, RightSplitHost } from '../src/primitives/split-pane';
import { createRightPaneRegistry } from '../src/registries/rightPaneRegistry';

afterEach(() => {
  cleanup();
});

function dispatchFrameMessage(data: unknown, source?: unknown): void {
  const event = new window.MessageEvent('message', { data });
  if (source !== undefined) {
    Object.defineProperty(event, 'source', { value: source, configurable: true });
  }
  window.dispatchEvent(event);
}

function extractBridgeIds(doc: string): { nonce: string; rev: string } {
  return {
    nonce: /var N="([^"]+)"/.exec(doc)?.[1] ?? '',
    rev: /var REV="([^"]+)"/.exec(doc)?.[1] ?? '',
  };
}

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

  test('MockCanvas loads the /__usagii/frame shell when a base URL is known, completes the ready→doc handshake, clamps nonce+revision verified resize/error messages, and updates revisions on CSS-only mergeStatements patching', () => {
    const i18n = createI18n('en');
    const submitted: unknown[] = [];
    const quoted: unknown[] = [];
    const fixedErrors: Array<{ blockId: string; errorMessage: string }> = [];

    const mockProgram = [
      'mockHtml = "<div class=\\"card\\"><h2>Pricing Card</h2><button>Upgrade</button></div>"',
      'mockCss = ".card { padding: 16px; border-radius: 12px; }"',
      'mockJs = "console.log(1);"',
      'root = MockHtmlView("Pricing Card", mockHtml, mockCss, mockJs)',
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
              mockPreviewBaseUrl: 'http://127.0.0.1:43210',
              onSubmit: async (val) => {
                submitted.push(val);
              },
              onLocalPatch: () => undefined,
              onQuote: (req) => quoted.push(req),
              onFixMockError: (req) =>
                fixedErrors.push({ blockId: req.blockId, errorMessage: req.errorMessage }),
            } satisfies GenUiBlockPayload
          }
        />
      </PrimitiveI18nProvider>
    ));

    expect(view.getByText('Pricing Card')).toBeTruthy();
    const iframe = view.container.querySelector('iframe.ura-mock-iframe') as HTMLIFrameElement;
    expect(iframe).toBeTruthy();
    // Strict sandbox: allow-scripts ONLY — never allow-same-origin, allow-top-navigation, or allow-popups.
    const sandbox = iframe.getAttribute('sandbox') ?? '';
    expect(sandbox).toBe('allow-scripts');
    expect(sandbox).not.toContain('allow-same-origin');
    expect(sandbox).not.toContain('allow-top-navigation');
    expect(sandbox).not.toContain('allow-popups');

    // With a loopback base URL the iframe loads the HTTP shell (packaged CSP-safe), not srcdoc.
    const firstSrc = iframe.getAttribute('src') ?? '';
    expect(firstSrc).toMatch(/^http:\/\/127\.0\.0\.1:43210\/__usagii\/frame\?r=\d+$/);
    expect(iframe.hasAttribute('srcdoc')).toBe(false);

    // Handshake: ready from another window is ignored; ready from the frame receives the doc.
    const posted: Array<{ data: Record<string, unknown>; targetOrigin: string }> = [];
    const fakeFrameWindow = {
      postMessage: (data: Record<string, unknown>, targetOrigin: string) => {
        posted.push({ data, targetOrigin });
      },
    };
    Object.defineProperty(iframe, 'contentWindow', {
      value: fakeFrameWindow,
      configurable: true,
    });
    dispatchFrameMessage({ type: 'usagii:mock-frame-ready' }, {});
    flush();
    expect(posted).toHaveLength(0);
    dispatchFrameMessage({ type: 'usagii:mock-frame-ready' }, fakeFrameWindow);
    flush();
    expect(posted).toHaveLength(1);
    expect(posted[0]?.targetOrigin).toBe('*');
    expect(posted[0]?.data).toMatchObject({ type: 'usagii:mock-doc' });
    const srcdoc = typeof posted[0]?.data.html === 'string' ? posted[0].data.html : '';
    expect(srcdoc).toContain('Pricing Card');

    // Immutable CSP meta tag and <base href="about:blank"> are the very first tags in <head>,
    // followed by the error bridge and the loopback Tailwind script.
    const headMatch = /<head>\s*([\s\S]*?)<\/head>/i.exec(srcdoc);
    expect(headMatch).toBeTruthy();
    const headBody = headMatch?.[1]?.trim() ?? '';
    expect(
      headBody.startsWith(
        "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline' http://127.0.0.1:43210; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none';\">\n<base href=\"about:blank\">\n<script>",
      ),
    ).toBe(true);
    expect(srcdoc).toContain('<script src="http://127.0.0.1:43210/__usagii/tw.js"></script>');
    expect(srcdoc.indexOf('window.onerror=')).toBeLessThan(
      srcdoc.indexOf('<script src="http://127.0.0.1:43210/__usagii/tw.js"></script>'),
    );

    // Non-loopback URLs are rejected from CSP and script injection.
    expect(buildMockCanvasCsp('https://evil.example')).toBe(
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none';",
    );
    expect(
      compileMockSrcdoc({
        html: '<p>Hi</p>',
        nonce: 'n1',
        tailwindBaseUrl: 'https://evil.example',
      }),
    ).not.toContain('evil.example');

    // Viewport switch toggles Desktop -> Mobile on Layer 1 host frame.
    const viewport = view.container.querySelector('.ura-device-viewport') as HTMLElement;
    expect(viewport.getAttribute('data-viewport')).toBe('desktop');
    fireEvent.click(view.getByRole('button', { name: 'Switch to mobile preview' }));
    flush();
    expect(viewport.getAttribute('data-viewport')).toBe('mobile');

    // Extract mount nonce and revision from the compiled bridge script.
    const { nonce: mountNonce, rev: mountRev } = extractBridgeIds(srcdoc);
    expect(mountNonce.length).toBeGreaterThan(0);
    expect(mountRev.length).toBeGreaterThan(0);

    // Forged nonce is ignored.
    dispatchFrameMessage(
      { type: 'usagii:mock-resize', nonce: 'forged-nonce', rev: mountRev, height: 500 },
      fakeFrameWindow,
    );
    flush();
    expect(iframe.style.getPropertyValue('--ura-mock-frame-height')).toBe('260px');

    // Valid nonce + revision clamps below min (120px) and above max (720px).
    dispatchFrameMessage(
      { type: 'usagii:mock-resize', nonce: mountNonce, rev: mountRev, height: 40 },
      fakeFrameWindow,
    );
    flush();
    expect(iframe.style.getPropertyValue('--ura-mock-frame-height')).toBe('120px');

    dispatchFrameMessage(
      { type: 'usagii:mock-resize', nonce: mountNonce, rev: mountRev, height: 2400 },
      fakeFrameWindow,
    );
    flush();
    expect(iframe.style.getPropertyValue('--ura-mock-frame-height')).toBe('720px');

    // Runtime error message surfaces the error banner and 1-click "Fix Error" PillButton.
    dispatchFrameMessage(
      {
        type: 'usagii:mock-error',
        nonce: mountNonce,
        rev: mountRev,
        message: 'ReferenceError: foo is not defined',
      },
      fakeFrameWindow,
    );
    flush();
    expect(view.getByRole('alert')).toBeTruthy();
    expect(view.getByText('ReferenceError: foo is not defined')).toBeTruthy();

    fireEvent.click(view.getByRole('button', { name: 'Fix Error' }));
    flush();
    expect(fixedErrors).toEqual([
      { blockId: 'genui-edit-1', errorMessage: 'ReferenceError: foo is not defined' },
    ]);

    // CSS-only editMode patching via mergeStatements updates ONLY mockCss and keeps mockHtml intact.
    const patchedMock = mergeStatements(
      mockProgram,
      'mockCss = ".card { padding: 24px; border-radius: 20px; }"',
    );
    setSource(patchedMock);
    flush();
    const iframeAfter = view.container.querySelector('iframe.ura-mock-iframe') as HTMLIFrameElement;
    const nextSrc = iframeAfter.getAttribute('src') ?? '';
    expect(nextSrc).not.toBe(firstSrc);
    expect(nextSrc).toMatch(/^http:\/\/127\.0\.0\.1:43210\/__usagii\/frame\?r=\d+$/);
    // Error banner clears automatically on fresh revision.
    expect(view.queryByRole('alert')).toBeNull();

    // A fresh shell for the new revision receives the patched document.
    posted.length = 0;
    Object.defineProperty(iframeAfter, 'contentWindow', {
      value: fakeFrameWindow,
      configurable: true,
    });
    dispatchFrameMessage({ type: 'usagii:mock-frame-ready' }, fakeFrameWindow);
    flush();
    expect(posted).toHaveLength(1);
    const updatedSrcdoc = typeof posted[0]?.data.html === 'string' ? posted[0].data.html : '';
    expect(updatedSrcdoc).toContain('padding: 24px; border-radius: 20px;');
    expect(updatedSrcdoc).toContain('<h2>Pricing Card</h2>');

    // The standard Quote button triggers host quoting with blockId.
    fireEvent.click(view.getByRole('button', { name: 'Quote' }));
    expect(quoted.length).toBe(1);
    expect(submitted).toEqual([]);
    expect(usagiiOpenUiLibrary.components.MockHtmlView).toBeDefined();
  });

  test('without a loopback base URL MockCanvas falls back to srcdoc and installs the error bridge before mock scripts', () => {
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <MockCanvas
          title="Fallback preview"
          html={'<script>throw new Error("boom")</script><p>Hello</p>'}
          js="console.log('hi');"
          tailwindBaseUrl={null}
        />
      </PrimitiveI18nProvider>
    ));

    const iframe = view.container.querySelector('iframe.ura-mock-iframe') as HTMLIFrameElement;
    expect(iframe).toBeTruthy();
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe.hasAttribute('src')).toBe(false);
    const doc = iframe.getAttribute('srcdoc') ?? '';
    expect(doc).toContain('<p>Hello</p>');
    expect(doc).toContain("console.log('hi');");

    // Error listeners are installed before mock HTML/inline scripts run.
    const errorIndex = doc.indexOf('window.onerror=');
    const rejectionIndex = doc.indexOf('unhandledrejection');
    const htmlScriptIndex = doc.indexOf('throw new Error("boom")');
    const userJsIndex = doc.indexOf("console.log('hi');");
    const rootIndex = doc.indexOf(`<div id="${MOCK_ROOT_ID}">`);
    const measureIndex = doc.indexOf('new ResizeObserver(sendHeight)');
    expect(errorIndex).toBeGreaterThan(-1);
    expect(rejectionIndex).toBeGreaterThan(errorIndex);
    expect(errorIndex).toBeLessThan(htmlScriptIndex);
    expect(rejectionIndex).toBeLessThan(htmlScriptIndex);
    expect(errorIndex).toBeLessThan(userJsIndex);
    // Initial height measurement runs after the root exists.
    expect(rootIndex).toBeGreaterThan(errorIndex);
    expect(measureIndex).toBeGreaterThan(rootIndex);
  });

  test('arriving Tailwind base URL recompiles the document and clears a stale runtime error', () => {
    const [baseUrl, setBaseUrl] = createSignal<string | null>(null);
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <MockCanvas title="Tailwind preview" html="<p>Hi</p>" tailwindBaseUrl={baseUrl()} />
      </PrimitiveI18nProvider>
    ));

    const iframe = view.container.querySelector('iframe.ura-mock-iframe') as HTMLIFrameElement;
    const { nonce, rev } = extractBridgeIds(iframe.getAttribute('srcdoc') ?? '');
    dispatchFrameMessage({
      type: 'usagii:mock-error',
      nonce,
      rev,
      message: 'Something broke',
    });
    flush();
    expect(view.getByRole('alert')).toBeTruthy();
    expect(view.getByText('Something broke')).toBeTruthy();

    setBaseUrl('http://127.0.0.1:43210');
    flush();
    expect(view.queryByRole('alert')).toBeNull();
    const updatedIframe = view.container.querySelector(
      'iframe.ura-mock-iframe',
    ) as HTMLIFrameElement;
    expect(updatedIframe.getAttribute('src')).toBe(
      `http://127.0.0.1:43210/__usagii/frame?r=${Number(rev) + 1}`,
    );
    expect(updatedIframe.hasAttribute('srcdoc')).toBe(false);
  });

  test('rejects runtime-error and size messages from superseded or revisionless frames', () => {
    const [html, setHtml] = createSignal('<p>One</p>');
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <MockCanvas title="Revision preview" html={html()} />
      </PrimitiveI18nProvider>
    ));

    const iframe = view.container.querySelector('iframe.ura-mock-iframe') as HTMLIFrameElement;
    const first = extractBridgeIds(iframe.getAttribute('srcdoc') ?? '');

    // Missing or mismatched revision ids are ignored.
    dispatchFrameMessage({ type: 'usagii:mock-resize', nonce: first.nonce, height: 500 });
    dispatchFrameMessage({
      type: 'usagii:mock-error',
      nonce: first.nonce,
      rev: 'not-the-current-revision',
      message: 'old error',
    });
    dispatchFrameMessage({ type: 'usagii:mock-error', nonce: first.nonce, message: 'no rev' });
    flush();
    expect(iframe.style.getPropertyValue('--ura-mock-frame-height')).toBe('260px');
    expect(view.queryByRole('alert')).toBeNull();

    // The current revision is accepted.
    dispatchFrameMessage({
      type: 'usagii:mock-resize',
      nonce: first.nonce,
      rev: first.rev,
      height: 400,
    });
    flush();
    expect(iframe.style.getPropertyValue('--ura-mock-frame-height')).toBe('400px');

    // A new compiled document advances the revision; late messages from the old one are rejected.
    setHtml('<p>Two</p>');
    flush();
    const second = extractBridgeIds(iframe.getAttribute('srcdoc') ?? '');
    expect(second.rev).not.toBe(first.rev);
    dispatchFrameMessage({
      type: 'usagii:mock-resize',
      nonce: first.nonce,
      rev: first.rev,
      height: 600,
    });
    dispatchFrameMessage({
      type: 'usagii:mock-error',
      nonce: first.nonce,
      rev: first.rev,
      message: 'stale error',
    });
    flush();
    expect(iframe.style.getPropertyValue('--ura-mock-frame-height')).toBe('400px');
    expect(view.queryByRole('alert')).toBeNull();

    dispatchFrameMessage({
      type: 'usagii:mock-error',
      nonce: first.nonce,
      rev: second.rev,
      message: 'current error',
    });
    flush();
    expect(view.getByText('current error')).toBeTruthy();
  });

  test('shows the Fix Error button only when onFixError is provided while keeping the error message visible', () => {
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <MockCanvas title="No fix handler" html="<p>Hi</p>" />
      </PrimitiveI18nProvider>
    ));

    const iframe = view.container.querySelector('iframe.ura-mock-iframe') as HTMLIFrameElement;
    const { nonce, rev } = extractBridgeIds(iframe.getAttribute('srcdoc') ?? '');
    dispatchFrameMessage({
      type: 'usagii:mock-error',
      nonce,
      rev,
      message: 'Something broke',
    });
    flush();
    expect(view.getByText('Something broke')).toBeTruthy();
    expect(view.queryByRole('button', { name: 'Fix Error' })).toBeNull();
  });

  test('the mock sits in a padded, flow-root wrapper and the frame is sized from that wrapper', () => {
    const doc = compileMockSrcdoc({ html: '<h3>Hi</h3>', css: '', nonce: 'n-1' });
    expect(doc).toContain(`body{padding:${MOCK_BODY_PADDING_PX}px;}`);
    expect(doc).toContain(`#${MOCK_ROOT_ID}{display:flow-root;}`);
    expect(doc).toContain(`<div id="${MOCK_ROOT_ID}">\n<h3>Hi</h3>\n</div>`);
    // The document is never shorter than the frame, so measuring it would stop the frame shrinking.
    expect(doc).toContain('new ResizeObserver(sendHeight).observe(R)');
    expect(doc).not.toContain('de.scrollHeight');
  });

  test('open_mock_preview IPC dispatch auto-opens RightSplitHost Browser Preview via RightPaneRegistry and renders clickable receipt pill', () => {
    const i18n = createI18n('en');
    const threadId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const turnId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    let pushMockPreview:
      | ((payload: {
          threadId: string;
          turnId: string;
          url: string;
          title: string;
          filePath: string;
        }) => void)
      | undefined;

    const [panes, setPanes] = createSignal<readonly RightPaneColumnState[]>([]);
    const [navigatedUrl, setNavigatedUrl] = createSignal<string | null>(null);

    const registry = createRightPaneRegistry([
      {
        kind: 'preview',
        label: 'Browser Preview',
        allowMultiple: true,
        component: () => <div data-testid="mock-browser-pane">{navigatedUrl() ?? 'empty'}</div>,
      },
    ]);

    const openInRightSplit = (url: string): void => {
      setNavigatedUrl(url);
      setPanes((prev) => {
        if (prev.some((p) => p.tabs.some((t) => t.kind === 'preview'))) {
          return prev;
        }
        return [
          ...prev,
          {
            id: 'primary',
            activeTabId: 'primary-preview',
            tabs: [{ id: 'primary-preview', kind: 'preview', title: 'Browser Preview' }],
            flexGrow: 1,
          },
        ];
      });
    };

    const controller = createMockPreviewController({
      ipc: {
        subscribeMockPreview: (listener) => {
          pushMockPreview = listener;
          return () => {
            pushMockPreview = undefined;
          };
        },
      },
      getActiveThreadId: () => threadId,
      onOpenInRightSplit: (url) => openInRightSplit(url),
    });

    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <div>
          <RightSplitHost
            panes={panes()}
            registry={registry}
            onSelectTab={() => undefined}
            onCloseTab={() => setPanes([])}
            onSpawnTab={() => undefined}
          />
          <For each={controller.receiptsForTurn(threadId, turnId)} keyed={(r) => r.filePath}>
            {(receipt) => (
              <MockPreviewReceiptPill
                title={receipt().title}
                filePath={receipt().filePath}
                url={receipt().url}
                onOpen={(url) => openInRightSplit(url)}
              />
            )}
          </For>
        </div>
      </PrimitiveI18nProvider>
    ));

    expect(view.queryByTestId('mock-browser-pane')).toBeNull();

    // Dispatch open_mock_preview IPC event for the active thread.
    pushMockPreview?.({
      threadId,
      turnId,
      url: 'http://127.0.0.1:45123/mocks/landing-page.html',
      title: 'Landing Page',
      filePath: '.usagii/mocks/landing-page.html',
    });
    flush();

    expect(view.getByTestId('mock-browser-pane').textContent).toBe(
      'http://127.0.0.1:45123/mocks/landing-page.html',
    );
    expect(controller.baseUrl()).toBe('http://127.0.0.1:45123');
    expect(controller.receiptsForTurn(threadId, turnId)).toHaveLength(1);

    // Closing the right pane and clicking the receipt pill reopens it cleanly.
    setPanes([]);
    flush();
    // The closed pane stays warm (keep-alive) but is parked: aria-hidden, never reachable.
    expect(view.queryByTestId('mock-browser-pane')?.closest('[aria-hidden="true"]')).not.toBeNull();

    fireEvent.click(view.getByRole('button', { name: 'Open mock preview Landing Page' }));
    flush();
    expect(view.getByTestId('mock-browser-pane').textContent).toBe(
      'http://127.0.0.1:45123/mocks/landing-page.html',
    );

    controller.dispose();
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

  test('a block holding a pending revision from a later turn takes no actions', () => {
    const pending = renderBlock('root = ActionButton("Send")', { revisionPending: true });
    const button = pending.view.getByRole('button', { name: 'Send' });
    fireEvent.click(button);
    flush();
    expect(pending.continued).toEqual([]);
  });

  test('a null table cell keeps the following values in their own columns', () => {
    const { view } = renderBlock('root = Table(["Name", "Age", "City"], [["Ada", null, "Perth"]])');
    const cells = Array.from(view.container.querySelectorAll('tbody td')).map((td) =>
      td.textContent?.trim(),
    );
    expect(cells).toEqual(['Ada', '', 'Perth']);
  });
});
