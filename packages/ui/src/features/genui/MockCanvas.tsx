/**
 * @feature MockCanvas
 * @invariants
 * - Enforces the Layer 1 / Tier 1 sandboxed mocking boundary:
 *   - Outer host chrome is the standard GenUI `<EmbeddedSection />` frame (`--ura-*` tokens,
 *     title, `Mock` `<Badge />`, Desktop/Mobile `<Button />` driving `<DeviceViewport />`, and
 *     the standard Quote action).
 *   - Inner preview renders inside a dual-layer sandboxed `<iframe sandbox="allow-scripts" />`
 *     with NO `allow-same-origin`, `allow-top-navigation`, or `allow-popups`.
 *   - When a loopback base URL is known, the iframe loads `${baseUrl}/__usagii/frame?r=<revision>`
 *     and receives the compiled document via a `usagii:mock-frame-ready` → `usagii:mock-doc`
 *     postMessage handshake (so the packaged app CSP cannot block inline mock scripts). Without a
 *     base URL it falls back to `srcdoc`.
 *   - Every compiled document prepends an immutable `<meta http-equiv="Content-Security-Policy">`
 *     and `<base href="about:blank">` as the very first `<head>` tags, installs the error bridge
 *     before mock HTML/inline scripts run, and loads the loopback offline Tailwind v4 script
 *     (`/__usagii/tw.js`) when available.
 *   - Auto-height (`ResizeObserver`) and runtime errors (`window.onerror` / `unhandledrejection`)
 *     bridge via a per-mount random `nonce` and per-revision id; height is clamped to `120px–720px`
 *     and runtime errors surface a compact error banner with a 1-click **"Fix Error"** `<PillButton />`
 *     when `onFixError` is provided.
 * - Zero layout chrome (`position: fixed`, custom backdrops, resize handles, or raw literals).
 * - Never submits mock interactions to `interaction-coordinator.ts` or triggers chat turns directly.
 * @consumers `openui-library.tsx` (`MockHtmlView`), `GenUiBlock.tsx`, `packages/ui/test/mock-canvas.test.tsx`
 */
import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, Show } from 'solid-js';
import { Button } from '../../primitives/controls/Button';
import { PillButton } from '../../primitives/controls/PillButton';
import { DeviceViewport } from '../../primitives/display';
import { Badge } from '../../primitives/display/Badge';
import { Monitor, ShieldAlert, Smartphone } from '../../primitives/icon';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';

export type MockCanvasViewport = 'desktop' | 'mobile';

export const MOCK_CANVAS_MIN_HEIGHT = 120 as const;
export const MOCK_CANVAS_MAX_HEIGHT = 720 as const;
export const MOCK_CANVAS_DEFAULT_HEIGHT = 260 as const;

/** Id of the wrapper round the mock's HTML; the frame's height is measured from it. */
export const MOCK_ROOT_ID = 'usagii-mock-root';

/** Space between the mock and the stage's rounded, clipped edges. */
export const MOCK_BODY_PADDING_PX = 12;

const LOOPBACK_ORIGIN_RE = /^http:\/\/127\.0\.0\.1:\d{1,5}$/;

export interface MockCanvasProps {
  readonly title?: string;
  readonly html: string;
  readonly css?: string;
  readonly js?: string;
  readonly viewport?: MockCanvasViewport;
  /** Optional loopback base URL (`http://127.0.0.1:<port>`) for offline `/__usagii/tw.js`. */
  readonly tailwindBaseUrl?: string | null;
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
  /** Invoked when the user clicks the 1-click "Fix Error" pill on a runtime iframe error. */
  readonly onFixError?: (errorMessage: string, anchorEl: HTMLButtonElement) => void;
}

/** Validates a loopback origin (`http://127.0.0.1:<port>`) or returns `null`. */
export function normalizeLoopbackBaseUrl(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/\/+$/, '');
  return LOOPBACK_ORIGIN_RE.test(trimmed) ? trimmed : null;
}

/** Builds the strict Tier 1 `<meta http-equiv="Content-Security-Policy">` directive string. */
export function buildMockCanvasCsp(tailwindBaseUrl?: string | null): string {
  const origin = normalizeLoopbackBaseUrl(tailwindBaseUrl);
  const scriptSrc = origin ? `'unsafe-inline' ${origin}` : "'unsafe-inline'";
  return `default-src 'none'; script-src ${scriptSrc}; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none';`;
}

/** Clamps an iframe-reported height into the `[120, 720]` px range. */
export function clampMockCanvasHeight(raw: number): number {
  if (!Number.isFinite(raw)) return MOCK_CANVAS_DEFAULT_HEIGHT;
  return Math.max(MOCK_CANVAS_MIN_HEIGHT, Math.min(MOCK_CANVAS_MAX_HEIGHT, Math.ceil(raw)));
}

function escapeCloseTag(source: string, tagName: 'style' | 'script'): string {
  const re = new RegExp(`</${tagName}`, 'gi');
  return source.replace(re, `<\\/${tagName}`);
}

function createMountNonce(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `mock-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
}

export interface CompileMockSrcdocInput {
  readonly html: string;
  readonly css?: string;
  readonly js?: string;
  readonly nonce: string;
  /** Revision id echoed by the bridge so superseded frames' messages can be ignored. */
  readonly revision?: string;
  readonly tailwindBaseUrl?: string | null;
}

/**
 * Compiles a Tier 1 mock document with immutable CSP + `<base href="about:blank">` as the
 * very first `<head>` tags, error listeners installed before mock HTML/inline scripts, optional
 * loopback `/__usagii/tw.js`, and a nonce + revision verified bridge for `ResizeObserver` height
 * reporting, runtime error capture, and safe link interception.
 */
export function compileMockSrcdoc(input: CompileMockSrcdocInput): string {
  const csp = buildMockCanvasCsp(input.tailwindBaseUrl);
  const origin = normalizeLoopbackBaseUrl(input.tailwindBaseUrl);
  const twTag = origin ? `<script src="${origin}/__usagii/tw.js"></script>` : '';
  const safeCss = input.css ? escapeCloseTag(input.css, 'style') : '';
  const safeJs = input.js ? escapeCloseTag(input.js, 'script') : '';
  const nonceLiteral = JSON.stringify(input.nonce);
  const revisionLiteral = JSON.stringify(input.revision ?? '0');

  // Installed in <head> so errors thrown by mock HTML inline scripts are captured.
  const bridgeScript = [
    '(function(){',
    `var N=${nonceLiteral};`,
    `var REV=${revisionLiteral};`,
    'function post(p){try{window.parent.postMessage(p,"*");}catch(_){}}',
    'window.onerror=function(msg,src,line,col,err){',
    '  var text=(err&&err.message)?String(err.message):String(msg||"Runtime error");',
    '  if(line)text+=" (line "+line+(col?":"+col:"")+")";',
    '  post({type:"usagii:mock-error",nonce:N,rev:REV,message:text});',
    '  return false;',
    '};',
    'window.addEventListener("unhandledrejection",function(ev){',
    '  var r=ev&&ev.reason;',
    '  var text=(r&&r.message)?String(r.message):String(r||"Unhandled promise rejection");',
    '  post({type:"usagii:mock-error",nonce:N,rev:REV,message:text});',
    '});',
    'document.addEventListener("click",function(ev){',
    '  var t=ev.target;var a=t&&t.closest?t.closest("a[href]"):null;',
    '  if(!a)return;',
    '  var href=a.getAttribute("href")||"";',
    '  if(!href||href.charAt(0)==="#"||!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href)){ev.preventDefault();}',
    '},true);',
    '})();',
  ].join('');

  // Runs after the root exists so the initial height measurement can observe it.
  const measureScript = [
    '(function(){',
    `var N=${nonceLiteral};`,
    `var REV=${revisionLiteral};`,
    'function post(p){try{window.parent.postMessage(p,"*");}catch(_){}}',
    // Measure the content wrapper, not the document: the document is always at least as tall as the
    // frame, so measuring it would never let the frame shrink to fit.
    `var R=document.getElementById(${JSON.stringify(MOCK_ROOT_ID)});`,
    'function sendHeight(){',
    '  var b=document.body;if(!R||!b)return;',
    '  var cs=window.getComputedStyle(b);',
    '  var h=Math.ceil(R.getBoundingClientRect().height+(parseFloat(cs.paddingTop)||0)+(parseFloat(cs.paddingBottom)||0));',
    '  if(h>0)post({type:"usagii:mock-resize",nonce:N,rev:REV,height:h});',
    '}',
    'if(typeof ResizeObserver==="function"&&R){',
    '  new ResizeObserver(sendHeight).observe(R);',
    '}',
    'window.addEventListener("load",sendHeight);',
    'document.addEventListener("DOMContentLoaded",sendHeight);',
    'setTimeout(sendHeight,0);',
    '})();',
  ].join('');

  const userScriptBlock = safeJs.trim()
    ? `<script>(function(){try{\n${safeJs}\n}catch(err){var m=(err&&err.message)?String(err.message):String(err);try{window.parent.postMessage({type:"usagii:mock-error",nonce:${nonceLiteral},rev:${revisionLiteral},message:m},"*");}catch(_){}}})();</script>`
    : '';

  return [
    '<!doctype html>',
    '<html>',
    '<head>',
    `<meta http-equiv="Content-Security-Policy" content="${csp}">`,
    '<base href="about:blank">',
    `<script>${bridgeScript}</script>`,
    twTag,
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    // The stage rounds its corners and clips, so the body keeps the mock clear of the edges.
    `<style>html,body{margin:0;padding:0;box-sizing:border-box;}body{padding:${MOCK_BODY_PADDING_PX}px;}#${MOCK_ROOT_ID}{display:flow-root;}*,*::before,*::after{box-sizing:inherit;}</style>`,
    safeCss ? `<style>${safeCss}</style>` : '',
    '</head>',
    '<body>',
    `<div id="${MOCK_ROOT_ID}">`,
    input.html ?? '',
    '</div>',
    `<script>${measureScript}</script>`,
    userScriptBlock,
    '</body>',
    '</html>',
  ]
    .filter(Boolean)
    .join('\n');
}

export function MockCanvas(props: MockCanvasProps): JSX.Element {
  const nonce = createMountNonce();
  const [viewport, setViewport] = createSignal<MockCanvasViewport>('desktop');
  const [frameHeight, setFrameHeight] = createSignal<number>(MOCK_CANVAS_DEFAULT_HEIGHT);
  const [runtimeError, setRuntimeError] = createSignal<string | null>(null);
  const [iframeEl, setIframeEl] = createSignal<HTMLIFrameElement | null>(null);

  // Non-reactive counter: each recompile of the document gets a fresh revision id, which the
  // compiled bridge echoes so messages from superseded frames can be ignored.
  let revisionSeq = 0;
  const compiled = createMemo(() => {
    const revision = String(++revisionSeq);
    return {
      baseUrl: normalizeLoopbackBaseUrl(props.tailwindBaseUrl),
      revision,
      doc: compileMockSrcdoc({
        html: props.html,
        css: props.css,
        js: props.js,
        nonce,
        revision,
        tailwindBaseUrl: props.tailwindBaseUrl,
      }),
    };
  });

  createEffect(
    () => props.viewport,
    (nextViewport) => {
      if (nextViewport === 'desktop' || nextViewport === 'mobile') {
        setViewport(nextViewport);
      }
    },
  );

  // Clear stale runtime errors whenever the compiled document changes (source or Tailwind URL).
  createEffect(
    () => compiled().revision,
    () => {
      setRuntimeError(null);
    },
  );

  // Apply clamped height via a CSS custom property (zero raw px inline styles in JSX).
  createEffect(
    () => ({ el: iframeEl(), height: frameHeight() }),
    ({ el, height }) => {
      if (!el) return;
      el.style.setProperty('--ura-mock-frame-height', `${clampMockCanvasHeight(height)}px`);
    },
  );

  // Frame handshake + nonce/revision-verified postMessage bridge for height & runtime errors.
  createEffect(
    () => iframeEl(),
    (frame) => {
      if (typeof window === 'undefined' || !frame) return;
      const onMessage = (event: MessageEvent): void => {
        const data = event.data as Record<string, unknown> | null | undefined;
        if (!data || typeof data !== 'object') return;
        const current = compiled();
        if (data.type === 'usagii:mock-frame-ready') {
          const target = frame.contentWindow;
          if (!current.baseUrl || !target || event.source !== target) return;
          target.postMessage({ type: 'usagii:mock-doc', html: current.doc }, '*');
          return;
        }
        if (data.nonce !== nonce) return;
        if (typeof data.rev !== 'string' || data.rev !== current.revision) return;
        if (frame.contentWindow && event.source && event.source !== frame.contentWindow) {
          return;
        }
        if (data.type === 'usagii:mock-resize' && typeof data.height === 'number') {
          setFrameHeight(clampMockCanvasHeight(data.height));
        } else if (data.type === 'usagii:mock-error' && typeof data.message === 'string') {
          const msg = data.message.trim();
          if (msg) setRuntimeError(msg);
        }
      };
      window.addEventListener('message', onMessage);
      return () => {
        window.removeEventListener('message', onMessage);
      };
    },
  );

  const resolvedTitle = (): string => props.title?.trim() || 'Component Preview';
  const isMobile = (): boolean => viewport() === 'mobile';

  return (
    <EmbeddedSection
      ariaLabel={`Component mock preview: ${resolvedTitle()}`}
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
          <Show
            when={compiled().baseUrl}
            fallback={
              <iframe
                ref={setIframeEl}
                class="ura-mock-iframe"
                title={resolvedTitle()}
                sandbox="allow-scripts"
                srcdoc={compiled().doc}
              />
            }
          >
            {(baseUrl) => (
              <iframe
                ref={setIframeEl}
                class="ura-mock-iframe"
                title={resolvedTitle()}
                sandbox="allow-scripts"
                src={`${baseUrl()}/__usagii/frame?r=${compiled().revision}`}
              />
            )}
          </Show>
        </DeviceViewport>
      </div>
      <Show when={runtimeError()}>
        {(err) => (
          <div class="ura-mock-error-banner" role="alert" data-mock-error-banner="true">
            <div class="ura-mock-error-copy">
              <ShieldAlert class="w-3.5 h-3.5 shrink-0 stroke-icon" aria-hidden="true" />
              <span class="ura-mock-error-message">{err()}</span>
            </div>
            <Show when={props.onFixError}>
              <PillButton
                size="xs"
                variant="destructive"
                onClick={(event) => {
                  props.onFixError?.(err(), event.currentTarget);
                }}
              >
                Fix Error
              </PillButton>
            </Show>
          </div>
        )}
      </Show>
    </EmbeddedSection>
  );
}
