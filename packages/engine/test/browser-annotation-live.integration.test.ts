import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserAnnotationAttachment, Message } from '@usagii/shared';
import { BrowserAgentService, type BrowserHostSession } from '../src/preview/browser-agent-service';
import { annotationRequest } from './helpers/annotation-fixtures';
import { caller } from './helpers/fake-browser-tab';

/** The overlay, its isolation and the capture against a real Chromium page. */
const BROWSER = [
  process.env.USAGII_TEST_BROWSER,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].find((path) => path && existsSync(path));

const PAGE = `<!doctype html><title>t</title><style>
body{margin:0;font:16px sans-serif;height:3000px}
button,h1,section,iframe{position:absolute;margin:0}
</style>
<h1 id="title" style="left:20px;top:20px">Simple pricing</h1>
<section aria-label="Plans" style="left:20px;top:80px;width:400px;height:200px">
<button class="buy css-1x2y3z" data-testid="buy" style="left:20px;top:20px;width:120px;height:40px"><svg width="16" height="16"><path d="M0 0h16v16H0z"/></svg> Buy</button>
<button class="flex px-4 other" style="left:200px;top:20px;width:120px;height:40px">Other</button>
</section>
<div id="shadow" style="position:absolute;left:460px;top:80px"></div>
<iframe id="frame" srcdoc="<style>body{margin:0}</style><button id='inner' style='width:100px;height:40px'>Inner</button>" style="left:460px;top:160px;width:160px;height:80px;border:0"></iframe>
<input id="secret" value="hunter2-typed" style="position:absolute;left:20px;top:320px;width:200px;height:30px">
<dialog id="dlg"><button id="ok">OK</button></dialog>
<script nonce="n">
window.clicks=0;window.keys='';
const deep=document.createElement('button');deep.id='deep';deep.textContent='Deep';
document.querySelector('#shadow').attachShadow({mode:'open'}).append(deep);
document.addEventListener('click',()=>clicks++,true);
document.addEventListener('keydown',e=>{keys+=e.key;e.preventDefault()},true);
addEventListener('keydown',e=>{keys+=e.key});
</script>`;

interface Cdp {
  call<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>): Promise<T>;
  onEvent(handler: (event: { method: string; params: Record<string, unknown> }) => void): void;
  close(): void;
}

async function connect(url: string): Promise<Cdp> {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let id = 0;
  const waiting = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  const handlers = new Set<(event: { method: string; params: Record<string, unknown> }) => void>();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(String(data));
    if (message.id === undefined) for (const handler of [...handlers]) handler(message);
    else if (message.error)
      waiting.get(message.id)?.reject(new Error(`cdp: ${message.error.message}`));
    else waiting.get(message.id)?.resolve(message.result);
  };
  return {
    call: <T>(method: string, params = {}) =>
      new Promise<T>((resolve, reject) => {
        id += 1;
        waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
        socket.send(JSON.stringify({ id, method, params }));
      }),
    onEvent: (handler) => void handlers.add(handler),
    close: () => socket.close(),
  };
}

describe.skipIf(!BROWSER)('browser annotations on a live page', () => {
  const profile = mkdtempSync(join(tmpdir(), 'usagii-annotate-'));
  let browser: Bun.Subprocess<'ignore', 'ignore', 'pipe'>;
  let server: Bun.Server<undefined>;
  let cdp: Cdp;
  let service: BrowserAgentService;
  let created: BrowserAnnotationAttachment[];
  let states: Extract<Message, { type: 'browser.annotation.state' }>['payload'][];
  let images: { width: number; height: number; contentBase64: string }[];
  let detached: number;
  const TAB = 'preview-1';

  const evaluate = async <T>(expression: string): Promise<T> =>
    (
      await cdp.call<{ result: { value: T } }>('Runtime.evaluate', {
        expression,
        returnByValue: true,
      })
    ).result.value;
  const mouse = (type: string, x: number, y: number, extra = {}) =>
    cdp.call('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      button: type === 'mouseWheel' ? 'none' : 'left',
      buttons: type === 'mousePressed' ? 1 : 0,
      clickCount: 1,
      ...extra,
    });
  const hover = (x: number, y: number) => mouse('mouseMoved', x, y, { button: 'none' });
  const click = async (x: number, y: number) => {
    await hover(x, y);
    await mouse('mousePressed', x, y);
    await mouse('mouseReleased', x, y);
  };
  const drag = async (from: readonly [number, number], to: readonly [number, number]) => {
    await hover(...from);
    await mouse('mousePressed', ...from);
    for (let i = 1; i <= 6; i += 1) {
      await mouse(
        'mouseMoved',
        from[0] + ((to[0] - from[0]) * i) / 6,
        from[1] + ((to[1] - from[1]) * i) / 6,
        { button: 'left', buttons: 1 },
      );
    }
    await mouse('mouseReleased', ...to);
  };
  const key = async (name: string, code: number, text?: string) => {
    const base = { key: name, code: name, windowsVirtualKeyCode: code };
    await cdp.call('Input.dispatchKeyEvent', {
      type: text ? 'keyDown' : 'rawKeyDown',
      ...base,
      ...(text ? { text } : {}),
    });
    await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  };
  const type = (text: string) => cdp.call('Input.insertText', { text });
  const until = async (check: () => boolean | Promise<boolean>, what: string) => {
    for (let i = 0; i < 100; i += 1) {
      if (await check()) return;
      await Bun.sleep(50);
    }
    throw new Error(`timed out waiting for ${what}`);
  };
  /** Commits with Enter and returns what arrived. */
  const commit = async (comment: string) => {
    const before = created.length;
    await until(() => service.annotations.isEditing(TAB), 'the comment bar');
    if (comment) await type(comment);
    await key('Enter', 13, '\r');
    await until(() => created.length > before, 'the annotation');
    return created.at(-1) as BrowserAnnotationAttachment;
  };
  const go = async (path = '/') => {
    const loaded = new Promise<void>((resolve) => {
      cdp.onEvent(({ method }) => {
        if (method === 'Page.loadEventFired') resolve();
      });
    });
    await cdp.call('Page.navigate', { url: `http://127.0.0.1:${server.port}${path}` });
    await loaded;
  };

  beforeAll(async () => {
    server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: () =>
        new Response(PAGE, {
          headers: {
            'content-type': 'text/html',
            // No inline style element, no eval, no foreign script.
            'content-security-policy':
              "default-src 'none'; script-src 'nonce-n'; style-src-attr 'unsafe-inline'; style-src-elem 'unsafe-inline'; require-trusted-types-for 'script'; frame-src 'self'",
          },
        }),
    });
    browser = Bun.spawn(
      [
        BROWSER as string,
        '--headless=new',
        '--remote-debugging-port=0',
        `--user-data-dir=${profile}`,
        '--no-first-run',
        '--window-size=800,600',
        'about:blank',
      ],
      { stdin: 'ignore', stdout: 'ignore', stderr: 'pipe' },
    );
    let log = '';
    let port: string | undefined;
    for await (const chunk of browser.stderr) {
      log += new TextDecoder().decode(chunk);
      port = /ws:\/\/127\.0\.0\.1:(\d+)\//.exec(log)?.[1];
      if (port) break;
    }
    const list = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as {
      type: string;
      webSocketDebuggerUrl: string;
    }[];
    cdp = await connect(list.find((t) => t.type === 'page')?.webSocketDebuggerUrl as string);
    await cdp.call('Emulation.setDeviceMetricsOverride', {
      width: 800,
      height: 600,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.call('Page.enable');
  }, 30_000);

  afterAll(async () => {
    await service?.dispose();
    cdp?.close();
    browser?.kill();
    await browser?.exited;
    void server?.stop(true);
    await Bun.sleep(300);
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      // Chromium may still hold a file; the temp folder is cleaned by the system.
    }
  });

  beforeEach(async () => {
    await service?.dispose();
    created = [];
    states = [];
    images = [];
    detached = 0;
    service = new BrowserAgentService({
      storeImage: (image) => {
        images.push(image);
        return { digest: 'a'.repeat(64) };
      },
      connect: () => {
        let open = true;
        return {
          attach: async () => ({}),
          detach: async () => {
            detached += 1;
          },
          close: async () => {
            open = false;
          },
          onClose: () => () => undefined,
          onEvent: (handler: Parameters<Cdp['onEvent']>[0]) => {
            cdp.onEvent((event) => {
              if (open) handler(event);
            });
            return () => undefined;
          },
          setControl: async () => undefined,
          callCdp: cdp.call,
        } as unknown as BrowserHostSession;
      },
    });
    service.subscribePush((message) => {
      if (message.type === 'browser.annotation.created') created.push(message.payload.annotation);
      if (message.type === 'browser.annotation.state') states.push(message.payload);
    });
    await go();
    service.handleHostTab({
      state: 'opened',
      tabId: TAB,
      openedUrl: `http://127.0.0.1:${server.port}/`,
      pipeName: `pipe-${TAB}`,
      attachNonce: 'nonce-12345678',
    });
    service.handleHostTab({ state: 'activated', tabId: TAB });
  });

  test('picks an element, keeps the page out of it, and turns itself off', async () => {
    expect(await service.setAnnotation(TAB, annotationRequest())).toEqual({
      tabId: TAB,
      mode: 'element',
      pinned: false,
    });
    expect(await evaluate('typeof __usagiiAnnotate')).toBe('undefined');
    await click(60, 120);
    const note = await commit('Fix padding');
    expect(note).toMatchObject({
      mode: 'element',
      comment: 'Fix padding',
      viewport: { width: 800, height: 600, dpr: 1 },
      region: { x: 40, y: 100, width: 120, height: 40 },
      screenshot: { width: 800, height: 600, mediaType: 'image/png' },
    });
    expect(note.targets).toHaveLength(1);
    expect(note.targets[0]).toMatchObject({ selector: '[data-testid="buy"]' });
    expect(images).toHaveLength(1);
    // The page saw neither the click nor a single key.
    expect(await evaluate('[clicks,keys]')).toEqual([0, '']);
    await until(() => detached === 1, 'the connection to close');
    expect(states.at(-1)).toEqual({ tabId: TAB, mode: 'off', pinned: false, reason: 'committed' });
    expect(await evaluate('document.querySelectorAll("[popover]").length')).toBe(0);
    // And the page works again.
    await click(60, 120);
    expect(await evaluate('clicks')).toBe(1);
  }, 20_000);

  test('the comment bar wears the app theme and scrolls only when its text is long', async () => {
    await service.setAnnotation(TAB, annotationRequest());
    await click(60, 120);
    await until(() => service.annotations.isEditing(TAB), 'the comment bar');
    const look = async () => {
      type Node = { nodeName: string; backendNodeId: number } & Record<
        'children' | 'shadowRoots',
        Node[] | undefined
      >;
      const { root } = await cdp.call<{ root: Node }>('DOM.getDocument', {
        depth: -1,
        pierce: true,
      });
      const all = (node: Node): Node[] => [
        node,
        ...[...(node.shadowRoots ?? []), ...(node.children ?? [])].flatMap(all),
      ];
      const field = all(root).find((node) => node.nodeName === 'TEXTAREA');
      const { object } = await cdp.call<{ object: { objectId: string } }>('DOM.resolveNode', {
        backendNodeId: field?.backendNodeId,
      });
      const { result } = await cdp.call<{ result: { value: Record<string, string> } }>(
        'Runtime.callFunctionOn',
        {
          objectId: object.objectId,
          returnByValue: true,
          functionDeclaration:
            'function(){const {fontFamily,fontSize,color,overflowY,height}=getComputedStyle(this);return {fontFamily,fontSize,color,overflowY,height}}',
        },
      );
      return result.value;
    };
    expect(await look()).toEqual({
      fontFamily: 'Inter, system-ui, sans-serif',
      fontSize: '13px',
      color: 'rgb(24, 22, 20)',
      overflowY: 'hidden',
      height: '28px',
    });
    await type('Fix padding');
    expect(await look()).toMatchObject({ overflowY: 'hidden', height: '28px' });
    await type(' and so on'.repeat(60));
    expect(await look()).toMatchObject({ overflowY: 'auto', height: '84px' });
  }, 20_000);

  test('burns the highlight in and leaves palette and comment bar out', async () => {
    await service.setAnnotation(TAB, annotationRequest('area', true));
    await drag([30, 90], [430, 270]);
    const note = await commit('');
    expect(note.region).toEqual({ x: 30, y: 90, width: 400, height: 180 });
    expect(note.targets.map((t) => t.selector)).toEqual([
      expect.stringContaining('buy'),
      expect.stringContaining('button.other'),
    ]);
    const png = images[0]?.contentBase64;
    const pixel = async (x: number, y: number) => {
      return decodePixel(png ?? '', x, y);
    };
    // Accent border, a tint inside, plain white where the palette was.
    expect(await pixel(200, 90)).toEqual([229, 163, 26]);
    expect((await pixel(300, 250))[2]).toBeLessThan(240);
    expect(await pixel(700, 26)).toEqual([255, 255, 255]);
    expect(service.annotations.isArmed(TAB)).toBe(true);
  }, 20_000);

  test('draws several strokes, undoes one, and finds what lies under the ink', async () => {
    await service.setAnnotation(TAB, annotationRequest('draw', true));
    await drag([50, 110], [150, 130]);
    await drag([600, 400], [700, 500]);
    await until(() => service.annotations.isEditing(TAB), 'the comment bar');
    await key('Tab', 9);
    await key('Enter', 13, '\r');
    const note = await commit('this one');
    expect(note.region.width).toBeLessThan(130);
    expect(note.targets[0]?.selector).toBe('[data-testid="buy"]');
  }, 20_000);

  test('reaches open shadow roots and same-origin frames', async () => {
    await service.setAnnotation(TAB, annotationRequest('element', true));
    await click(480, 90);
    expect((await commit('a')).targets[0]?.selector).toBe('#shadow >>> #deep');
    await click(480, 170);
    const inner = await commit('b');
    expect(inner.targets[0]?.selector).toBe('#frame >>> #inner');
    expect(inner.region).toMatchObject({ x: 460, y: 160 });
  }, 20_000);

  test('works over an open modal dialog and never reads typed text', async () => {
    await service.setAnnotation(TAB, annotationRequest('element', true));
    await click(60, 330);
    const field = await commit('');
    expect(JSON.stringify(field)).not.toContain('hunter2');
    await evaluate("document.querySelector('#dlg').showModal()");
    await Bun.sleep(600);
    const [x, y] = await evaluate<[number, number]>(
      "(()=>{const r=document.querySelector('#ok').getBoundingClientRect();return [r.x+5,r.y+5]})()",
    );
    await click(x, y);
    expect((await commit('dialog')).targets[0]?.selector).toBe('#ok');
  }, 20_000);

  test('the page scrolls under an armed tool and the mark follows', async () => {
    await service.setAnnotation(TAB, annotationRequest('element', true));
    await click(60, 120);
    await until(() => service.annotations.isEditing(TAB), 'the comment bar');
    await mouse('mouseWheel', 700, 400, { deltaX: 0, deltaY: 50 });
    await until(async () => (await evaluate<number>('scrollY')) === 50, 'the scroll');
    const note = await commit('moved');
    expect(note.region).toMatchObject({ x: 40, y: 50 });
  }, 20_000);

  test('the palette moves, stays inside the page, and switches tools', async () => {
    await service.setAnnotation(TAB, annotationRequest('element', true));
    // Default place: top right, clear of the page's scrollbar. Grip first, then the three tools.
    const room = await evaluate<number>('document.documentElement.clientWidth');
    expect(room).toBeLessThan(800);
    const [left, top] = [room - 8, 8 + 18];
    const width = await paletteWidth();
    const grip: [number, number] = [left - width + 15, top];
    await drag(grip, [-200, 5000]);
    // Clamped to the bottom left; the area tool is the third button from there.
    await click(8 + 4 + 22 + 2 + 28 + 2 + 14, 600 - 8 - 18);
    await until(() => states.at(-1)?.mode === 'area', 'the area tool');
    await drag([30, 90], [430, 270]);
    expect((await commit('x')).mode).toBe('area');
    expect(await evaluate('clicks')).toBe(0);
  }, 20_000);

  test('an agent waits while a note is being written, and ends an idle tool', async () => {
    await service.setAnnotation(TAB, annotationRequest('element', true));
    await click(60, 120);
    await until(() => service.annotations.isEditing(TAB), 'the comment bar');
    const busy = await service.callTool(caller(), 'browser_snapshot', {});
    expect(busy).toMatchObject({ ok: false, errorCode: 'TAB_BUSY' });
    await key('Escape', 27);
    await until(() => !service.annotations.isEditing(TAB), 'the bar to close');
    expect((await service.callTool(caller(), 'browser_snapshot', {})).ok).toBe(true);
    expect(states.at(-1)).toMatchObject({ mode: 'off', reason: 'agent_in_control' });
    expect(await service.setAnnotation(TAB, annotationRequest())).toMatchObject({
      mode: 'off',
      reason: 'agent_in_control',
    });
    service.handleControlAction(TAB, 'take_over');
    expect(await service.setAnnotation(TAB, annotationRequest())).toMatchObject({
      mode: 'element',
    });
    await key('Escape', 27);
    await until(() => !service.annotations.isArmed(TAB), 'the tool to turn off');
    // The agent has used this tab, so its connection stays.
    expect(detached).toBe(0);
  }, 20_000);

  test('a reload drops an unpinned tool and re-arms a pinned one', async () => {
    await service.setAnnotation(TAB, annotationRequest());
    await go('/next');
    await until(() => states.at(-1)?.reason === 'navigated', 'the navigation');
    await service.setAnnotation(TAB, annotationRequest('element', true));
    await click(60, 120);
    await until(() => service.annotations.isEditing(TAB), 'the comment bar');
    await go('/again');
    expect(service.annotations.isEditing(TAB)).toBe(false);
    await Bun.sleep(300);
    await click(60, 120);
    expect((await commit('after')).url).toEndWith('/again');
  }, 20_000);

  test('survives a page that throws its whole markup away', async () => {
    await service.setAnnotation(TAB, annotationRequest('element', true));
    await evaluate(
      "document.documentElement.replaceChildren(document.createElement('body'));const b=document.createElement('button');b.id='fresh';b.textContent='Fresh';b.style.cssText='position:absolute;left:20px;top:20px;width:90px;height:40px';document.body.append(b)",
    );
    await Bun.sleep(600);
    await click(40, 40);
    expect((await commit('')).targets[0]?.selector).toBe('#fresh');
  }, 20_000);

  const paletteWidth = async (): Promise<number> => {
    // Grip 22, three tools and a pin of 28, a 7 px separator, five 2 px gaps, padding and border.
    return 22 + 4 * 28 + 7 + 5 * 2 + 8;
  };

  async function decodePixel(base64: string, x: number, y: number): Promise<number[]> {
    const { result: globalObj } = await cdp.call<{ result: { objectId: string } }>(
      'Runtime.evaluate',
      { expression: 'globalThis' },
    );
    try {
      const { result } = await cdp.call<{ result: { value: number[] } }>('Runtime.callFunctionOn', {
        objectId: globalObj.objectId,
        returnByValue: true,
        awaitPromise: true,
        arguments: [{ value: base64 }, { value: x }, { value: y }],
        functionDeclaration:
          "async function(base64,x,y){const b=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));const i=await createImageBitmap(new Blob([b],{type:'image/png'}));const c=new OffscreenCanvas(i.width,i.height).getContext('2d');c.drawImage(i,0,0);return [...c.getImageData(x,y,1,1).data].slice(0,3)}",
      });
      return result.value;
    } finally {
      await cdp.call('Runtime.releaseObject', { objectId: globalObj.objectId }).catch(() => {});
    }
  }
});
