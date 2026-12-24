import { describe, expect, test } from 'bun:test';
import { parseProviderKeyFrame } from '../src/ipc/private-key';
import { BrowserAgentService } from '../src/preview/browser-agent-service';
import {
  type CredentialBinding,
  EphemeralCredentialStore,
  MAX_CREDENTIAL_BYTES,
} from '../src/preview/credential-fill';
import { TabCanaryRegistry } from '../src/preview/trace-redaction';
import { caller, FakeElement, FakeTab, openTab, refFor, SECRET } from './helpers/fake-browser-tab';

const bytes = (text: string) => new TextEncoder().encode(text);
const binding: CredentialBinding = {
  sessionId: 's',
  tabId: 'preview-1',
  frameId: 'main',
  backendNodeId: 1,
  expectedOrigin: 'https://a.example',
};

describe('EphemeralCredentialStore', () => {
  test('a handle works once, only for its exact binding, and is burned by a mismatch', () => {
    const store = new EphemeralCredentialStore();
    const ref = store.open(binding);
    expect(store.stage(ref, bytes('one'))).toBe(true);
    expect(store.stage(ref, bytes('two'))).toBe(false);
    expect(new TextDecoder().decode(store.consume(ref, binding))).toBe('one');
    expect(() => store.consume(ref, binding)).toThrow();
    for (const wrong of [
      { sessionId: 'x' },
      { tabId: 'preview-2' },
      { frameId: 'x' },
      { backendNodeId: 2 },
      { expectedOrigin: 'https://b.example' },
    ]) {
      const next = store.open(binding);
      store.stage(next, bytes('one'));
      expect(() => store.consume(next, { ...binding, ...wrong })).toThrow();
      expect(() => store.consume(next, binding)).toThrow();
    }
  });

  test('expires after 60 s and refuses empty, oversized and unknown secrets', () => {
    let now = 0;
    const store = new EphemeralCredentialStore(() => now);
    const ref = store.open(binding);
    store.stage(ref, bytes('one'));
    now = 60_000;
    expect(() => store.consume(ref, binding)).toThrow();
    const next = store.open(binding);
    expect(store.stage(next, new Uint8Array())).toBe(false);
    expect(store.stage(next, new Uint8Array(MAX_CREDENTIAL_BYTES + 1))).toBe(false);
    expect(store.stage('browser:unknown', bytes('one'))).toBe(false);
  });
});

describe('private pipe op 4', () => {
  const frame = (op: number, id: string, key: Uint8Array) => {
    const name = bytes(id);
    const length = [key.length & 0xff, key.length >> 8];
    return Uint8Array.from([2, op, name.length, ...name, ...length, ...key]);
  };
  const ref = `browser:${'a'.repeat(32)}`;

  test('keeps any UTF-8 untrimmed for browser credentials and leaves the key ops strict', () => {
    const parsed = parseProviderKeyFrame(frame(4, ref, bytes(` ${SECRET} `)));
    expect(parsed?.op).toBe('stage-browser-credential');
    expect(new TextDecoder().decode(parsed?.key as Uint8Array)).toBe(` ${SECRET} `);
    expect(parseProviderKeyFrame(frame(4, ref, Uint8Array.of(0xff)))).toBeNull();
    expect(parseProviderKeyFrame(frame(4, 'openrouter', bytes('x')))).toBeNull();
    expect(parseProviderKeyFrame(frame(1, 'openrouter', bytes('a b')))).toBeNull();
  });
});

describe('credential fill', () => {
  async function setup() {
    const tab = new FakeTab();
    const field = tab.add(1, new FakeElement('INPUT', 'text', 'textbox', 'Token'));
    const service = new BrowserAgentService({ connect: () => tab.host });
    const pushes: { type: string; payload: unknown }[] = [];
    service.subscribePush((msg) => pushes.push(msg));
    openTab(service, 'preview-1');
    service.handleHostTab({ state: 'activated', tabId: 'preview-1' });
    tab.onPrompt = async (ref) => {
      service.credentials.stage(ref, bytes(SECRET));
      return 'staged';
    };
    const snap = () => service.callTool(caller(), 'browser_snapshot', {});
    const targetRef = refFor((await snap()).text, 'Token');
    const fill = () =>
      service.callTool(caller(), 'browser_request_credential_fill', {
        targetRef,
        fieldKind: 'token',
        reason: 'deploy\u202e now',
      });
    return { tab, field, service, pushes, snap, fill };
  }

  test('fills atomically without key events and returns an opaque receipt', async () => {
    const { tab, field, service, pushes, fill } = await setup();
    const reply = await fill();
    expect(JSON.parse(reply.text)).toEqual({
      status: 'filled',
      fieldKind: 'token',
      origin: 'https://app.example',
    });
    expect(field.value).toBe(SECRET);
    expect(field.events).toEqual(['input', 'change']);
    expect(tab.calls.some(({ method }) => method.startsWith('Input.'))).toBe(false);
    expect(tab.prompts[0]).toMatchObject({
      origin: 'https://app.example',
      fieldLabel: 'Token',
      reason: 'deploy now',
    });
    expect(JSON.stringify([pushes, tab.prompts, reply])).not.toContain('p@ss');
    expect(service.controlState().leases[0]?.mode).toBe('agent');
  });

  test('falls back to one insertText when a controlled input rejects the value', async () => {
    const { tab, field, fill } = await setup();
    field.rejectsUnfocusedWrites = true;
    expect((await fill()).ok).toBe(true);
    expect(field.value).toBe(SECRET);
    const input = tab.calls.filter(({ method }) => method.startsWith('Input.'));
    expect(input.map(({ method }) => method)).toEqual(['Input.insertText']);
  });

  test('refuses a hidden, covered, read-only or non-editable target without prompting', async () => {
    const { tab, field, fill } = await setup();
    const cases: [() => void, () => void][] = [
      [() => (field.opacity = '0'), () => (field.opacity = '1')],
      [() => (field.readOnly = true), () => (field.readOnly = false)],
      [
        () => (tab.hit = () => new FakeElement('DIV', '', 'none', 'cover')),
        () => (tab.hit = () => null),
      ],
      [
        () => (field.rect = { left: -500, top: 10, width: 50, height: 20 }),
        () => (field.rect = { left: 10, top: 10, width: 100, height: 30 }),
      ],
    ];
    for (const [hide, restore] of cases) {
      hide();
      expect((await fill()).errorCode).toBe('CREDENTIAL_TARGET_REJECTED');
      restore();
    }
    expect(tab.prompts).toHaveLength(0);
  });

  test('writes nothing when the field or origin changed during the prompt', async () => {
    for (const change of [
      (tab: FakeTab) => tab.nodes.clear(),
      (tab: FakeTab) => (tab.origin = 'https://evil.example'),
      (_tab: FakeTab, field: FakeElement) => (field.opacity = '0'),
    ]) {
      const { tab, field, fill } = await setup();
      const stage = tab.onPrompt;
      tab.onPrompt = async (ref) => {
        change(tab, field);
        return stage(ref);
      };
      expect((await fill()).errorCode).toBe('CREDENTIAL_BINDING_MISMATCH');
      expect(field.value).toBe('');
      expect(field.events).toEqual([]);
    }
  });

  test('cancel writes nothing; a takeover during the write empties the field', async () => {
    const { tab, field, service, pushes, snap, fill } = await setup();
    const stage = tab.onPrompt;
    tab.onPrompt = async () => 'canceled';
    expect((await fill()).errorCode).toBe('CREDENTIAL_CANCELED');
    expect(field.events).toEqual([]);
    const receipt = pushes.findLast(({ type }) => type === 'browser.credential.receipt');
    expect(receipt?.payload).toMatchObject({ status: 'canceled' });

    let release: (value: 'canceled') => void = () => undefined;
    tab.onPrompt = () => new Promise((resolve) => (release = resolve));
    const pending = fill();
    await Bun.sleep(5);
    expect((await snap()).errorCode).toBe('USER_TAKEN_OVER');
    const request = pushes.findLast(({ type }) => type === 'browser.credential.request');
    service.cancelCredentialRequest(
      (request as { payload: { requestId: string } }).payload.requestId,
    );
    expect((await pending).errorCode).toBe('CREDENTIAL_CANCELED');
    release('canceled');

    tab.onPrompt = stage;
    const filling = fill();
    while (field.value !== SECRET) await Bun.sleep(1);
    tab.emit('Usagii.humanInput', { kind: 'key' });
    expect((await filling).errorCode).toBe('USER_TAKEN_OVER');
    expect(field.value).toBe('');
    expect(service.controlState().leases[0]?.mode).toBe('human_takeover');
  });

  test('masks the field and scrubs raw and encoded echoes from everything the agent reads', async () => {
    const { tab, snap, service, fill } = await setup();
    await fill();
    tab.add(2, new FakeElement('A', '', 'link', `hi ${SECRET}`));
    tab.add(3, new FakeElement('A', '', 'link', `?t=${encodeURIComponent(SECRET)}`));
    const { text } = await snap();
    expect(text).toContain('"Token" value=[REDACTED]');
    expect(text.match(/\[REDACTED_CREDENTIAL\]/g)).toHaveLength(2);
    expect(text).not.toContain('p@ss');
    expect(text).not.toContain('p%40ss');

    const shoot = () => service.callTool(caller(), 'browser_screenshot', {});
    expect((await shoot()).errorCode).toBe('SCREENSHOT_BLOCKED');
    tab.nodes.delete(2);
    tab.nodes.delete(3);
    let drawn: string[] = [];
    tab.before = (method) => {
      if (method === 'Page.captureScreenshot') drawn = [...tab.boxes];
    };
    expect((await shoot()).ok).toBe(true);
    expect(drawn).toEqual(['Token:']);
    tab.texts = ['p@ss ', 'wörd/1'];
    expect((await shoot()).errorCode).toBe('SCREENSHOT_BLOCKED');
  });

  test('the canary registry is per tab and clears', () => {
    const registry = new TabCanaryRegistry();
    registry.register('a', 'x y');
    expect(registry.redact('a', 'x y|x%20y|x+y')).toBe(
      Array(3).fill('[REDACTED_CREDENTIAL]').join('|'),
    );
    expect(registry.redact('b', 'x y')).toBe('x y');
    registry.clear('a');
    expect(registry.redact('a', 'x y')).toBe('x y');
  });
});
