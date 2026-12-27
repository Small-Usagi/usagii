import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor, within } from '@solidjs/testing-library';
import {
  type AhpEnvelope,
  BUILTIN_HARNESS_MANIFESTS,
  BUILTIN_PROVIDERS,
  encodeMessage,
  PROTOCOL_VERSION,
  type ProjectRecord,
  type ProviderRecord,
} from '@usagii/shared';
import {
  AppShell,
  createNoopChatIpc,
  createNoopProviderIpc,
  createNoopWorkspaceIpc,
} from '../src/AppShell';
import { Composer } from '../src/components/chat/Composer';
import type {
  AhpActionInput,
  AhpClient,
  AhpClientListener,
  AhpDispatchResult,
} from '../src/lib/ahp-client';
import type { AppRpc } from '../src/lib/app-rpc';
import { createChatSession } from '../src/lib/chat-session';
import { createLocalStorageComposerPort } from '../src/lib/composer-preferences';
import {
  type ChatSessionIpc,
  createEngineIpc,
  type PayloadOf,
  type ProviderSessionIpc,
} from '../src/lib/engine-ipc';
import { toPlainPrompt } from '../src/lib/ordered-draft';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { usageMeterRegistry } from '../src/registries';
import type { MediaQueryListLike, MediaQueryPort } from '../src/theme/media-queries';
import {
  composerText,
  createFakeAppearanceIpc,
  createStatefulChatIpc,
  createStaticMediaPort,
  flush,
  resetChatWorkspaceStorage,
  selectPassage,
  typeComposer,
} from './helpers/chat-workspace-harness';

const roots: HTMLElement[] = [];

beforeEach(resetChatWorkspaceStorage);

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  cleanup();
  for (const r of roots.splice(0)) {
    r.remove();
  }
});

// Settings pages load on demand; loaded up front, they draw in the same step as in a warmed-up app.
beforeAll(async () => {
  const pages = await import('../src/pages/settings/lazy-pages');
  await Promise.all(
    Object.values(pages).map((page) => ('preload' in page ? page.preload() : undefined)),
  );
});

describe('Step 5 ChatWorkspace & AppShell M2 Phase 4 UI', () => {
  test('createEngineIpc round-trips chat, blob, grant, checklist and native key commands', async () => {
    const uuid1 = '11111111-1111-4111-8111-111111111111';
    const uuid2 = '22222222-2222-4222-8222-222222222222';
    const ipc = createEngineIpc(async (_cmd, args) => {
      const frame = JSON.parse(String(args?.rawJson));
      const reply = (type: string, payload: unknown) =>
        encodeMessage({ v: PROTOCOL_VERSION, id: frame.id, type, payload } as never);
      switch (frame.type) {
        case 'thread.create':
          return reply('thread.accepted', {
            threadId: uuid1,
            turnId: null,
            firstSeq: '1',
            lastSeq: '1',
          });
        case 'thread.list':
          return reply('thread.list.result', { items: [], nextCursor: null });
        case 'thread.open':
          return reply('thread.snapshot', {
            threadId: uuid1,
            title: 'T',
            rows: [],
            nextAfterSeq: null,
          });
        case 'thread.send':
          expect(frame.payload).toMatchObject({
            modelId: 'gemini-2.5-pro',
            effort: 'xhigh',
            permission: 'ask',
          });
          return reply('thread.accepted', {
            threadId: uuid1,
            turnId: uuid2,
            firstSeq: '2',
            lastSeq: '2',
          });
        case 'turn.stop':
        case 'turn.retry':
        case 'thread.archive':
        case 'thread.pin':
          return reply('thread.accepted', {
            threadId: uuid1,
            turnId: uuid2,
            firstSeq: '3',
            lastSeq: '3',
          });
        case 'turn.display.get':
          return reply('turn.display', {
            threadId: uuid1,
            turnId: uuid2,
            batch: 1,
            committedSeq: '3',
            delivery: { kind: 'unchanged' },
          });
        case 'thread.filter.set':
        case 'thread.filter.get':
          return reply('thread.filter.result', { filter: 'pinned' });
        case 'search.query':
          return reply('search.result', { hits: [] });
        case 'message.parts.get':
          return reply('message.parts.result', { threadId: uuid1, turnId: uuid2, parts: [] });
        case 'attachment.read':
        case 'grant.issue':
        case 'grant.revoke':
          return reply('attachment.result', { threadId: uuid1, refId: 'issue:1', granted: true });
        case 'checklist.get':
          return reply('checklist.result', { threadId: uuid1, turnId: uuid2, items: [] });
        case 'checklist.toggle':
          return reply('checklist.stale', {
            threadId: uuid1,
            turnId: uuid2,
            itemId: 'chk-1',
            currentRevision: 2,
            checked: true,
          });
        case 'turn.split':
          return reply('turn.split.result', {
            threadId: uuid1,
            sourceThreadId: uuid1,
            sourceTurnId: uuid2,
            caretByte: 0,
            firstSeq: '1',
            lastSeq: '1',
          });
        case 'blob.put':
          return reply('blob.put.result', {
            digest: 'a'.repeat(64),
            mediaType: 'image/png',
            width: 1,
            height: 1,
            byteLength: 4,
          });
        case 'blob.get':
          return reply('blob.get.result', {
            digest: 'a'.repeat(64),
            mediaType: 'image/png',
            width: 1,
            height: 1,
            contentBase64: 'AQIDBA==',
          });
        case 'harness.list':
        case 'harness.custom.upsert':
          return reply('harness.list.result', {
            harnesses: [
              {
                harnessId: 'opencode',
                displayName: 'OpenCode',
                availability: 'available',
                blocker: null,
                verifiedVersion: '2.1.0',
                enforceableReadOnly: true,
                isCustom: false,
                supportsModel: false,
                supportsEffort: false,
                customEndpointStyles: [],
              },
            ],
          });
        case 'thread.worktree.set':
          return reply('thread.worktree.result', {
            threadId: uuid1,
            rootPath: 'C:\\repo',
            envKind: 'windows',
            distro: null,
          });
        case 'harness.switch':
          return reply('harness.switched', {
            threadId: uuid1,
            packetId: 'pkt-1',
            digest: 'b'.repeat(64),
            prefixHash: 'c'.repeat(64),
            selectedCount: 1,
            omittedCount: 0,
            targetRoute: 'acp',
            targetHarnessId: 'opencode',
          });
        case 'approval.list':
          return reply('approval.list.result', { threadId: uuid1, pending: [] });
        case 'approval.respond':
          return reply('approval.resolved', {
            threadId: uuid1,
            requestId: 'apr-1',
            decision: 'allow_once',
            applied: true,
          });
        default:
          throw new Error(`unhandled ${frame.type}`);
      }
    });

    expect((await ipc.createThread('Test')).threadId).toBe(uuid1);
    expect((await ipc.listThreads()).items).toEqual([]);
    expect((await ipc.openThread(uuid1)).title).toBe('T');
    expect(
      (
        await ipc.sendTurn({
          threadId: uuid1,
          prompt: 'hi',
          presetId: 'builder',
          route: 'acp',
          harnessId: 'gemini-cli',
          modelId: 'gemini-2.5-pro',
          effort: 'xhigh',
          permission: 'ask',
        })
      ).turnId,
    ).toBe(uuid2);
    await ipc.stopTurn(uuid1, uuid2);
    await ipc.retryTurn(uuid1, uuid2);
    await ipc.getTurnDisplay(uuid1, uuid2, 0);
    await ipc.archiveThread(uuid1, true);
    await ipc.pinThread(uuid1, true);
    expect(await ipc.setThreadFilter('pinned')).toBe('pinned');
    expect(await ipc.getThreadFilter()).toBe('pinned');
    expect(await ipc.searchThreads('hi')).toEqual([]);
    expect(await ipc.getMessageParts(uuid1, uuid2)).toEqual([]);
    expect((await ipc.readAttachment(uuid1, 'issue:1')).granted).toBe(true);
    expect((await ipc.issueGrant('issue:1')).granted).toBe(true);
    expect((await ipc.revokeGrant('issue:1')).granted).toBe(true);
    expect(await ipc.getChecklist(uuid1, uuid2)).toEqual([]);
    expect(
      (
        await ipc.toggleChecklist({
          threadId: uuid1,
          turnId: uuid2,
          itemId: 'chk-1',
          expectedRevision: 0,
          checked: true,
        })
      ).kind,
    ).toBe('stale');
    expect((await ipc.splitTurn(uuid1, uuid2, 0)).caretByte).toBe(0);
    expect(
      (
        await ipc.putBlob({
          mediaType: 'image/png',
          width: 1,
          height: 1,
          contentBase64: 'AQIDBA==',
        })
      ).digest,
    ).toBe('a'.repeat(64));
    expect((await ipc.getBlob('a'.repeat(64))).digest).toBe('a'.repeat(64));
    expect((await ipc.listHarnesses())[0]?.harnessId).toBe('opencode');
    expect(
      (
        await ipc.upsertCustomHarness({
          harnessId: 'custom:local',
          displayName: 'Local',
          command: 'C:\\Tools\\custom.exe',
          args: ['acp'],
          envAllowlist: [],
        })
      ).length,
    ).toBe(1);
    expect((await ipc.setThreadWorktree(uuid1, 'C:\\repo')).envKind).toBe('windows');
    expect(
      (
        await ipc.switchHarness({
          threadId: uuid1,
          targetRoute: 'acp',
          targetHarnessId: 'opencode',
        })
      ).packetId,
    ).toBe('pkt-1');
    expect(await ipc.listApprovals(uuid1)).toEqual([]);
    expect(
      (
        await ipc.respondApproval({
          threadId: uuid1,
          requestId: 'apr-1',
          decision: 'allow_once',
        })
      ).applied,
    ).toBe(true);
  });

  test('opens on Chat by default, preserves drafts across opening Settings, and keeps theme views reachable', async () => {
    const fake = createStatefulChatIpc();
    const themeRoot = document.createElement('div');
    document.body.appendChild(themeRoot);
    roots.push(themeRoot);

    const view = render(() => (
      <AppShell
        ipc={createFakeAppearanceIpc()}
        chatIpc={fake.ipc}
        pickFile={async () => null}
        mediaPort={createStaticMediaPort()}
        themeRoot={themeRoot}
        locale="en"
      />
    ));
    await flush();

    // Default landing view is Chat; Settings is reachable.
    expect(view.getByRole('button', { name: 'Chat', pressed: true })).toBeTruthy();
    expect(view.getByRole('button', { name: 'Settings' })).toBeTruthy();
    expect(view.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(view.queryByRole('button', { name: 'Redo' })).toBeNull();
    expect(view.getByRole('button', { name: /^Context: 1% \(15 \/ 200k\)/ })).toBeTruthy();
    // Throughput is shown only while a turn streams (design guide: active-only live TPS).
    expect(document.body.textContent).not.toContain('t/s');

    // Type draft into composer.
    const box = view.getByLabelText('Message composer');
    const shell = box.closest('.ura-chat-composer-shell');
    expect(shell?.querySelector('.ura-scrollbar-track')).toBeTruthy();
    const toolbar = shell?.querySelector('.ura-chat-composer-toolbar');
    expect(toolbar?.contains(view.getByRole('button', { name: /Attach or link/ }))).toBe(true);
    expect(toolbar?.contains(view.getByRole('button', { name: /^Model/ }))).toBe(true);
    expect(toolbar?.contains(view.getByRole('button', { name: 'Send' }))).toBe(true);
    typeComposer(box, 'Preserved unsent message');

    // Open the Settings dialog and close without losing draft.
    fireEvent.click(view.getByRole('button', { name: 'Settings' }));
    await flush();
    // Settings opens on General.
    expect(view.getByRole('switch', { name: 'Jump to messages' })).toBeTruthy();

    fireEvent.click(view.getByRole('button', { name: 'Close' }));
    await flush();
    expect(composerText(view.getByLabelText('Message composer'))).toBe('Preserved unsent message');
  });

  test('Attach file turns a picked png/jpeg/webp/gif into an image part; other files stay file references', async () => {
    const fake = createStatefulChatIpc();
    const themeRoot = document.createElement('div');
    document.body.appendChild(themeRoot);
    roots.push(themeRoot);
    const picks = ['C:\\shots\\Screen Shot.PNG', 'C:\\docs\\notes.txt', 'C:\\shots\\scan.bmp'];
    const pickerCalls: unknown[][] = [];
    const reads: string[] = [];
    const pickFile = Object.assign(
      async (...args: unknown[]): Promise<string | null> => {
        pickerCalls.push(args);
        return picks.shift() ?? null;
      },
      {
        readBytes: async (path: string): Promise<Uint8Array> => {
          reads.push(path);
          return new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
        },
      },
    );

    const view = render(() => (
      <AppShell
        ipc={createFakeAppearanceIpc()}
        chatIpc={fake.ipc}
        pickFile={pickFile}
        mediaPort={createStaticMediaPort()}
        themeRoot={themeRoot}
        locale="en"
      />
    ));
    await flush();
    const box = view.getByLabelText('Message composer');
    const attachFile = async (): Promise<void> => {
      fireEvent.click(view.getByRole('button', { name: /Attach or link/ }));
      fireEvent.click(await view.findByRole('menuitem', { name: /Attach file/ }));
      await flush();
    };

    // 1. A picked image is read and becomes the same image part a paste makes.
    await attachFile();
    // Attach file opens the native picker without the theme-file (json/jsonc) filter.
    expect(pickerCalls[0]?.[2]).toEqual({ extensions: [] });
    expect(reads).toEqual(['C:\\shots\\Screen Shot.PNG']);
    await waitFor(() => {
      const chip = box.querySelector('[data-ref-kind="image"]');
      if (!chip) throw new Error('expected an image chip');
      // Ready, not just reserved: a pending or failed upload must not satisfy this.
      expect(chip.getAttribute('data-part-status')).toBe('ready');
      expect(chip.getAttribute('title') ?? '').toContain('Screen Shot.PNG');
    });
    expect(box.querySelector('[data-ref-kind="file"]')).toBeNull();

    // 2. A non-image stays a `file:` reference and is never read.
    await attachFile();
    await waitFor(() => {
      const chip = box.querySelector('[data-ref-kind="file"]');
      if (!chip) throw new Error('expected a file chip');
      expect(chip.textContent).toContain('notes.txt');
    });

    // 3. An image type the blob store does not take (.bmp) is a file reference too.
    await attachFile();
    await waitFor(() => {
      expect(box.querySelectorAll('[data-ref-kind="file"]')).toHaveLength(2);
    });
    expect(reads).toHaveLength(1);
    expect(box.querySelectorAll('[data-ref-kind="image"]')).toHaveLength(1);
  });

  test('Attach file keeps a picked image, or its file reference, in the draft it was picked from when the session switches during the read', async () => {
    const fake = createStatefulChatIpc();
    const session = createChatSession(fake.ipc);
    const imageParts = () => session.currentDraft().parts.filter((part) => part.kind === 'image');
    const fileRefs = () =>
      session
        .currentDraft()
        .parts.filter((part) => part.kind === 'forge_ref' && part.kindTag === 'file');
    const pendingReads: Array<{
      resolve: (bytes: Uint8Array) => void;
      reject: (err: Error) => void;
    }> = [];
    const pickFile = Object.assign(async (): Promise<string | null> => 'C:\\shots\\a.png', {
      readBytes: (): Promise<Uint8Array> =>
        new Promise<Uint8Array>((resolve, reject) => {
          pendingReads.push({ resolve, reject });
        }),
    });
    const view = render(() => <Composer session={session} pickFile={pickFile} />);
    try {
      await session.load();
      const threadA = await session.createAndOpenThread('A');
      const threadB = await session.createAndOpenThread('B');
      if (!threadA || !threadB) throw new Error('expected two threads');
      await session.selectThread(threadA);
      await flush();
      const attachFile = async (): Promise<void> => {
        fireEvent.click(view.getByRole('button', { name: /Attach or link/ }));
        fireEvent.click(await view.findByRole('menuitem', { name: /Attach file/ }));
        await flush();
      };

      // 1. The read resolves after switching to B: the image lands in A only, and uploads.
      await attachFile();
      await waitFor(() => expect(pendingReads).toHaveLength(1));
      await session.selectThread(threadB);
      await flush();
      pendingReads[0]?.resolve(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
      await flush();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(imageParts()).toHaveLength(0);
      await session.selectThread(threadA);
      await waitFor(() => {
        const images = imageParts();
        expect(images).toHaveLength(1);
        expect(images[0]).toMatchObject({ status: 'ready' });
      });

      // 2. A refused read falls back to a `file:` reference, also in the originating draft (A).
      await attachFile();
      await waitFor(() => expect(pendingReads).toHaveLength(2));
      await session.selectThread(threadB);
      await flush();
      pendingReads[1]?.reject(new Error('not_picked'));
      await flush();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(fileRefs()).toHaveLength(0);
      expect(imageParts()).toHaveLength(0);
      await session.selectThread(threadA);
      await flush();
      expect(fileRefs()).toHaveLength(1);
      expect(imageParts()).toHaveLength(1);
    } finally {
      view.unmount();
      session.dispose();
    }
  });

  test('shows completed reply metadata without a provider or status dot and uses quiet icon actions', async () => {
    const fake = createStatefulChatIpc({
      initialTurn: {
        route: 'acp',
        harnessId: 'opencode',
        providerId: 'custom:recursive',
        modelId: 'flint-v1.0:free',
        effort: 'xhigh',
      },
    });
    const sampleProvider = BUILTIN_PROVIDERS[0];
    if (!sampleProvider) throw new Error('expected a fixture provider');
    const providerIpc = {
      ...createNoopProviderIpc(),
      async getProviderRoster() {
        return {
          providers: [
            { ...sampleProvider, providerId: 'custom:recursive', displayName: 'Recursive' },
          ],
          models: [],
          harnesses: [],
        };
      },
    };
    const themeRoot = document.createElement('div');
    document.body.appendChild(themeRoot);
    roots.push(themeRoot);

    const view = render(() => (
      <AppShell
        ipc={createFakeAppearanceIpc()}
        chatIpc={fake.ipc}
        providerIpc={providerIpc}
        pickFile={async () => null}
        mediaPort={createStaticMediaPort()}
        themeRoot={themeRoot}
        locale="en"
      />
    ));
    await flush();

    await waitFor(() => {
      const footer = document.querySelector('article[data-turn-id] footer');
      if (!(footer instanceof HTMLElement)) throw new Error('expected assistant footer');
      expect(footer.querySelector('.ura-chat-status-dot') === null).toBe(true);
      expect(footer.querySelector('[data-turn-meta]')?.textContent).toBe(
        'flint-v1.0:freeOpenCodeXHigh',
      );
      expect(footer.querySelector('.ura-chat-rail .ura-chat-time')?.textContent).toBe('2.1s');
      const actions = footer.querySelector('.ura-chat-hover-actions');
      if (!(actions instanceof HTMLElement)) throw new Error('expected quiet action group');
      for (const name of ['Copy response', 'Split from here', 'More actions']) {
        const button = within(actions).getByRole('button', { name });
        expect(button.classList.contains('ura-chat-quiet-action')).toBe(true);
        expect(button.classList.contains('ura-chat-icon-action')).toBe(true);
        expect(button.getAttribute('aria-label')).toBe(name);
        expect(button.getAttribute('data-tooltip')).toBe(name);
        expect(button.textContent).toBe('');
      }
      expect(
        within(actions).getByRole('button', { name: 'Copy response' }).hasAttribute('disabled'),
      ).toBe(false);
    });
    expect(view.queryByText('Completed')).toBeNull();
    expect(view.queryByText('Builder v1')).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'More actions' }));
    expect(
      within(await view.findByRole('menu')).getByRole('menuitem', { name: 'Copy raw Markdown' }),
    ).toBeTruthy();
  });

  test('failed and stopped turn footers always offer Copy and Retry on hover', async () => {
    for (const initialTurn of [
      {
        status: 'stopped' as const,
        replyText: '',
        reason: 'adapter_failed',
        errorMessage: 'Request failed.',
      },
      { status: 'stopped' as const, replyText: '', needsReview: true },
    ]) {
      const fake = createStatefulChatIpc({ initialTurn });
      const themeRoot = document.createElement('div');
      document.body.appendChild(themeRoot);
      roots.push(themeRoot);
      const view = render(() => (
        <AppShell
          ipc={createFakeAppearanceIpc()}
          chatIpc={fake.ipc}
          providerIpc={createNoopProviderIpc()}
          pickFile={async () => null}
          mediaPort={createStaticMediaPort()}
          themeRoot={themeRoot}
          locale="en"
        />
      ));
      await flush();
      await waitFor(() => {
        const footer = document.querySelector('article[data-turn-id] footer');
        if (!(footer instanceof HTMLElement)) throw new Error('expected assistant footer');
        const actions = footer.querySelector('.ura-chat-hover-actions');
        if (!(actions instanceof HTMLElement)) throw new Error('expected footer actions');
        const copy = within(actions).getByRole('button', { name: 'Copy response' });
        expect(copy).toBeTruthy();
        expect(copy.hasAttribute('disabled')).toBe(true);
        expect(within(actions).getByRole('button', { name: 'Retry turn' })).toBeTruthy();
      });
      view.unmount();
      await flush();
    }
  });

  test('supports IME and stop/retry; Reviewer sends through a custom model and follows its updated binding', async () => {
    const fake = createStatefulChatIpc();
    const openrouter = BUILTIN_PROVIDERS.find((provider) => provider.providerId === 'openrouter');
    if (!openrouter) throw new Error('expected the built-in OpenRouter provider');
    const installed = (harnessId: string) => {
      const manifest = BUILTIN_HARNESS_MANIFESTS.find((entry) => entry.harnessId === harnessId);
      if (!manifest) throw new Error(`expected the built-in ${harnessId} harness`);
      return {
        manifest: {
          ...manifest,
          certification: {
            state: 'available' as const,
            blocker: null,
            verifiedVersion: '1.0.0',
            capabilityTestDate: '2026-11-24',
          },
        },
        adapterMode: 'acp' as const,
        osSupport: ['win32' as const],
        binaryPath: `C:\\bin\\${harnessId}.exe`,
        subscriptionLabel: 'Vendor-managed subscription',
      };
    };
    // Every endpoint is bound to a real installed harness (no direct route): Acme starts on OpenCode.
    let endpoint: ProviderRecord = {
      ...openrouter,
      apiStyle: 'openai-responses',
      providerId: 'custom:acme',
      displayName: 'Acme API',
      kind: 'custom',
      baseUrl: 'https://inference.example',
      useWith: 'opencode',
      useWiths: ['opencode'],
      models: [{ modelId: 'acme-model', displayName: 'Acme Model' }],
    };
    const keyRequests: string[] = [];
    const providerIpc = {
      ...createNoopProviderIpc(),
      async getProviderRoster() {
        return {
          providers: [{ ...openrouter, hasKey: true }, endpoint],
          models: [],
          harnesses: [installed('opencode'), installed('codex')],
        };
      },
      async setProviderKey(id: string) {
        keyRequests.push(id);
        endpoint = { ...endpoint, hasKey: true };
        return true;
      },
      async upsertProvider(input) {
        endpoint = { ...endpoint, useWith: input.useWith, useWiths: input.useWiths };
        return { provider: endpoint };
      },
      async setProviderBindings(_providerId: string, useWiths: readonly string[]) {
        endpoint = { ...endpoint, useWith: useWiths[0] ?? 'opencode', useWiths: [...useWiths] };
        return endpoint;
      },
      async setProviderEnabled(_providerId: string, enabled: boolean) {
        endpoint = { ...endpoint, enabled };
        return endpoint;
      },
    } satisfies ProviderSessionIpc;
    const listHarnesses = fake.ipc.listHarnesses;
    fake.ipc.listHarnesses = async () => [
      ...(await listHarnesses()),
      {
        harnessId: 'codex',
        displayName: 'OpenAI Codex',
        availability: 'available',
        blocker: null,
        verifiedVersion: '1.0.0',
        enforceableReadOnly: true,
        isCustom: false,
        supportsModel: true,
        supportsEffort: false,
        customEndpointStyles: ['openai-responses'],
      },
    ];
    const themeRoot = document.createElement('div');
    document.body.appendChild(themeRoot);
    roots.push(themeRoot);

    const view = render(() => (
      <AppShell
        ipc={createFakeAppearanceIpc()}
        chatIpc={fake.ipc}
        providerIpc={providerIpc}
        pickFile={async () => null}
        mediaPort={createStaticMediaPort()}
        themeRoot={themeRoot}
        locale="en"
      />
    ));
    await flush();

    const seg1 = view.getByLabelText('Message composer');
    typeComposer(seg1, 'STREAM_ME hello');
    await flush();

    // IME composition / keyCode 229 Enter must NOT send.
    fireEvent.keyDown(seg1, { key: 'Enter', isComposing: true, keyCode: 229 });
    await flush();
    expect(fake.counts.sendTurn).toBe(0);

    // Non-IME Enter sends as Builder.
    fireEvent.keyDown(seg1, { key: 'Enter', isComposing: false, keyCode: 13 });
    await flush();
    expect(fake.counts.sendTurn).toBe(1);

    // Stop active streaming turn, then Retry turn.
    const stopBtn = await view.findByRole('button', { name: 'Stop' });
    fireEvent.click(stopBtn);
    await flush();
    expect(fake.counts.stopTurn).toBe(1);

    const retryBtn = await view.findByRole('button', { name: 'Retry turn' });
    fireEvent.click(retryBtn);
    await flush();
    expect(fake.counts.retryTurn).toBe(1);
    await waitFor(() => expect(document.body.textContent).toContain('Completed after retry'));

    // Switch preset to Reviewer and pick a custom endpoint missing its key.
    // Agent mode is an icon-pill menu (design guide 4.3).
    fireEvent.click(view.getByLabelText('Agent preset'));
    fireEvent.click(await view.findByRole('menuitemradio', { name: 'Ask' }));
    // Route switches through the model picker's harness tabs.
    fireEvent.click(view.getByRole('button', { name: /^Model/ }));
    const picker = within(await view.findByRole('dialog', { name: 'Model' }));
    fireEvent.click(picker.getByRole('tab', { name: /^OpenCode/ }));
    await flush();
    const acme = picker.getByRole('option', { name: 'Acme Model' });
    expect(acme.getAttribute('aria-description')).toContain('key');
    fireEvent.click(acme);
    await flush();

    expect(view.queryByRole('button', { name: 'Set OpenRouter Key' })).toBeNull();
    expect(view.getByText('No API key for Acme API')).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Set up in Settings' }));
    const settingsEl = await view.findByRole('dialog', { name: 'Settings' });
    const settings = within(settingsEl);
    // Providers opens on its list; the provider's own page holds its key field.
    fireEvent.click(settings.getByRole('button', { name: /^Acme API(\s|$)/ }));
    const keyField = await settings.findByLabelText('API key');
    fireEvent.input(keyField, { target: { value: 'fake-acme-key' } });
    fireEvent.keyDown(keyField, { key: 'Enter' });
    await settings.findByRole('button', { name: 'Replace API key' });
    expect(keyRequests).toEqual(['custom:acme']);
    fireEvent.click(settings.getByRole('button', { name: 'Close' }));
    // Saving the key refreshes the provider list asynchronously; the note clears once it lands.
    await flush();
    expect(view.queryByText('No API key for Acme API')).toBeNull();

    typeComposer(view.getByLabelText('Message composer'), 'Reviewer audit check');
    await flush();
    fireEvent.click(view.getByRole('button', { name: 'Send' }));
    await flush();
    expect(fake.counts.sent.at(-1)).toMatchObject({
      route: 'acp',
      harnessId: 'opencode',
      modelId: 'acme-model',
      providerId: 'custom:acme',
    });
    expect(view.queryByText('Builder v1')).toBeNull();
    expect(view.queryByText('Reviewer v1')).toBeNull();

    fireEvent.click(view.getByRole('button', { name: 'Settings' }));
    const reopenedEl = await view.findByRole('dialog', { name: 'Settings' });
    const reopened = within(reopenedEl);
    fireEvent.click(reopened.getByRole('tab', { name: 'Providers' }));
    fireEvent.click(reopened.getByRole('button', { name: /^Acme API(\s|$)/ }));
    // Rebind Acme from OpenCode to Codex (add Codex, then drop OpenCode); each click saves.
    fireEvent.click(await reopened.findByRole('button', { name: /Codex/, pressed: false }));
    await waitFor(() => expect(endpoint.useWiths).toContain('codex'));
    await flush();
    fireEvent.click(reopened.getByRole('button', { name: /OpenCode/, pressed: true }));
    await waitFor(() => expect(endpoint.useWith).toBe('codex'));
    fireEvent.click(reopened.getByRole('button', { name: 'Close' }));

    fireEvent.click(view.getByRole('button', { name: /^Model/ }));
    const rebound = within(await view.findByRole('dialog', { name: 'Model' }));
    expect(rebound.getByRole('tab', { name: /^OpenAI Codex/ }).getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(rebound.getByRole('option', { name: 'Acme Model' })).toBeTruthy();
    fireEvent.click(rebound.getByRole('tab', { name: /^OpenCode/ }));
    expect(rebound.queryByRole('option', { name: 'Acme Model' })).toBeNull();
    fireEvent.click(view.getByRole('button', { name: /^Model/ }));
    typeComposer(view.getByLabelText('Message composer'), 'Rebound check');
    await flush();
    fireEvent.click(view.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(fake.counts.sent.at(-1)).toMatchObject({
        route: 'acp',
        harnessId: 'codex',
        modelId: 'acme-model',
        providerId: 'custom:acme',
      }),
    );
  });

  test('tells the engine an open Side chat is on screen, so its replies are not announced', async () => {
    const fake = createStatefulChatIpc();
    const viewing: (readonly string[])[] = [];
    const appRpc = {
      call: async (method: string, params: { readonly threadIds?: readonly string[] }) => {
        if (method === 'notifications.viewing') {
          viewing.push(params.threadIds ?? []);
          return {};
        }
        throw new Error('no_engine');
      },
      on: () => () => undefined,
      onReconnect: () => () => undefined,
    } as unknown as AppRpc;
    const themeRoot = document.createElement('div');
    document.body.appendChild(themeRoot);
    roots.push(themeRoot);
    const view = render(() => (
      <AppShell
        ipc={createFakeAppearanceIpc()}
        chatIpc={fake.ipc}
        appRpc={appRpc}
        pickFile={async () => null}
        mediaPort={createStaticMediaPort()}
        themeRoot={themeRoot}
        locale="en"
      />
    ));
    await flush();
    const main = viewing.at(-1) ?? [];
    expect(main).toHaveLength(1);

    const body = document.querySelector('[data-passage-turn]');
    if (!body) throw new Error('expected a selectable assistant message');
    selectPassage(body, 'selectable passage');
    fireEvent.click(await view.findByRole('button', { name: 'By the way…' }));
    const pane = await view.findByRole('region', { name: 'Side Chat' });
    const send = within(pane).getByRole('button', { name: 'Send' }) as HTMLButtonElement;
    fireEvent.input(within(pane).getByPlaceholderText('Ask a side question…'), {
      target: { value: 'Quick question' },
    });
    // Send turns on once the side thread exists, which is when the shell records its id.
    await waitFor(() => expect(send.disabled).toBe(false));
    await waitFor(() => expect(viewing.at(-1)).toHaveLength(2));
    expect(viewing.at(-1)?.[0]).toBe(main[0]);
  }, 20_000);

  test('supports ordered image paste slots, passage toolbar actions, Side Chat clear vs promote, grant denial, and split', async () => {
    const fake = createStatefulChatIpc();
    const themeRoot = document.createElement('div');
    document.body.appendChild(themeRoot);
    roots.push(themeRoot);

    const view = render(() => (
      <AppShell
        ipc={createFakeAppearanceIpc()}
        chatIpc={fake.ipc}
        pickFile={async () => null}
        mediaPort={createStaticMediaPort()}
        themeRoot={themeRoot}
        locale="en"
      />
    ));
    await flush();

    // 1. Vertical Inspector cards: Project, then Subagents (no Task list card).
    const inspector = view.getByLabelText('Inspector');
    expect(inspector.className).toContain('h-fit');
    expect(inspector.className).toContain('max-h-full');
    expect(within(inspector).queryByText('Attachments')).toBeNull();
    expect(within(inspector).queryByText('Notes')).toBeNull();
    const projectCard = within(inspector).getByRole('region', { name: 'Project' });
    expect(within(inspector).queryByRole('region', { name: 'Task list' })).toBeNull();
    const subagentsCard = within(inspector).getByRole('region', { name: 'Subagents' });
    expect(Boolean(projectCard && subagentsCard)).toBe(true);
    // The status strip leads with the branch picker; no unwired Checks row.
    expect(within(projectCard).getByRole('button', { name: /^Branch: / })).toBeTruthy();
    expect(within(projectCard).queryByText('Checks')).toBeNull();
    expect(within(projectCard).queryByText('Passing')).toBeNull();
    expect(projectCard.querySelector('[data-project-timeline]')).not.toBeNull();
    const commitBtn = within(projectCard).getByRole('button', { name: 'Git actions' });
    expect(within(projectCard).queryByRole('button', { name: 'Project settings' })).toBeNull();
    expect(commitBtn.getAttribute('data-tooltip')).toBe('Git actions');
    expect(commitBtn.getAttribute('aria-haspopup')).toBe('menu');
    fireEvent.mouseEnter(commitBtn);
    expect(within(projectCard).queryByRole('tooltip')).toBeNull();
    expect(within(subagentsCard).getByText('Subagents')).toBeTruthy();
    expect(within(subagentsCard).getByText('0')).toBeTruthy();
    expect(
      projectCard.compareDocumentPosition(subagentsCard) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // 2. Passage actions toolbar (Helpful toggle, Add to notes, Comment, By the way...).
    const selectReply = () => {
      const body = document.querySelector('[data-passage-turn]');
      if (!body) throw new Error('expected a selectable assistant message');
      selectPassage(body, 'selectable passage');
    };
    expect(view.queryByRole('toolbar', { name: 'Passage actions' })).toBeNull();
    selectReply();
    const toolbar = await view.findByRole('toolbar', { name: 'Passage actions' });
    expect(toolbar.hasAttribute('data-floating-passage-toolbar')).toBe(true);
    expect(toolbar.classList.contains('bg-glass-floating-bg')).toBe(true);
    expect(within(toolbar).getAllByRole('button')).toHaveLength(4);
    for (const button of within(toolbar).getAllByRole('button')) {
      expect(button.classList.contains('ura-chat-quiet-action')).toBe(true);
      expect(button.classList.contains('ura-passage-action')).toBe(true);
      expect(button.classList.contains('bg-element-fill-rest')).toBe(false);
    }
    selectPassage(inspector, 'Subagents');
    expect(view.queryByRole('toolbar', { name: 'Passage actions' })).toBeNull();
    selectReply();

    const reselectedToolbar = view.getByRole('toolbar', { name: 'Passage actions' });
    const helpful = within(reselectedToolbar).getByRole('button', { name: 'Helpful' });
    expect(helpful.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(helpful);
    expect(helpful.getAttribute('aria-pressed')).toBe('true');

    // Add to notes.
    fireEvent.click(within(reselectedToolbar).getByRole('button', { name: 'Add to notes' }));

    // Reopen passage toolbar and test By the way -> Side Chat Clear chat, then Promote to thread.
    // The quoted passage opens a Side Chat tab on its own thread, pinned on top; a send is a real turn.
    selectReply();
    fireEvent.click(await view.findByRole('button', { name: 'By the way…' }));
    const quotePane = await view.findByRole('region', { name: 'Side Chat' });
    await waitFor(() =>
      expect(quotePane.querySelector('blockquote')?.textContent).toBe('selectable passage'),
    );
    expect(quotePane.getAttribute('data-sidechat-quote')).toBe('true');
    const sideInput = (await within(quotePane).findByPlaceholderText(
      'Ask a side question…',
    )) as HTMLTextAreaElement;
    fireEvent.input(sideInput, { target: { value: 'Quick ephemeral question' } });
    // Send stays disabled until the side thread exists and is bound to the worktree (onThreadCreated).
    const sideSend = within(quotePane).getByRole('button', { name: 'Send' }) as HTMLButtonElement;
    await waitFor(() => expect(sideSend.disabled).toBe(false));
    fireEvent.click(sideSend);
    await waitFor(() => expect(fake.counts.sendTurn).toBe(1));
    // Clear chat starts the same tab over in place and drops the quote; nothing reaches Main.
    fireEvent.click(within(quotePane).getByRole('button', { name: 'Clear chat' }));
    await flush();
    await waitFor(() => expect(quotePane.querySelector('blockquote')).toBeNull());
    expect(quotePane.isConnected).toBe(true);
    expect(fake.counts.sendTurn).toBe(1);

    // By the way again opens a Side Chat tab quoting the passage (the cleared tab holds no quote).
    selectReply();
    fireEvent.click(await view.findByRole('button', { name: 'By the way…' }));
    const quotePane2 = await waitFor(() => {
      const pane = view
        .getAllByRole('region', { name: 'Side Chat' })
        .find((region) => region.querySelector('blockquote')?.textContent === 'selectable passage');
      if (!pane) throw new Error('expected a Side Chat tab quoting the passage');
      return pane;
    });
    const sideInput2 = (await within(quotePane2).findByPlaceholderText(
      'Ask a side question…',
    )) as HTMLTextAreaElement;
    fireEvent.input(sideInput2, { target: { value: 'Promote this note' } });
    const sideSend2 = within(quotePane2).getByRole('button', { name: 'Send' }) as HTMLButtonElement;
    await waitFor(() => expect(sideSend2.disabled).toBe(false));
    fireEvent.click(sideSend2);
    await waitFor(() => expect(fake.counts.sendTurn).toBe(2));
    // Promote stays disabled until the side thread's first turn hydrates, a few ticks after the send lands.
    const promoteButton = within(quotePane2).getByRole('button', {
      name: 'Promote to session',
    }) as HTMLButtonElement;
    await waitFor(() => expect(promoteButton.disabled).toBe(false));
    fireEvent.click(promoteButton);
    await waitFor(() => expect(fake.counts.sendTurn).toBe(3));

    // 4. Open wired + Add menu (Context / Git sections), attach file via file input, and test Ctrl+Z / Ctrl+Y undo/redo in composer.
    // The quote pane can still be mid-teardown here (its exit animation is timer-driven), so scope
    // to the main composer instead of waiting for the pane region to disappear.
    const attachButton = view
      .getAllByRole('button', { name: /Attach or link/ })
      .find((button) => !button.closest('.ura-sidechat'));
    expect(attachButton).toBeTruthy();
    if (attachButton) fireEvent.click(attachButton);
    expect(await view.findByRole('menuitem', { name: /Attach file/ })).toBeTruthy();
    expect(view.getByRole('menuitem', { name: /Pull Request/ })).toBeTruthy();
    expect(view.getByRole('menuitem', { name: /Git Issue/ })).toBeTruthy();
    fireEvent.click(view.getByRole('menuitem', { name: /Attach file/ }));
    const fileInput = view.container.querySelector('input[type="file"]') as HTMLInputElement | null;
    if (fileInput) {
      const sampleFile = new File(['hello'], 'notes.txt', { type: 'text/plain' });
      const fileList = {
        length: 1,
        item: (idx: number) => (idx === 0 ? sampleFile : null),
        0: sampleFile,
      } as unknown as FileList;
      Object.defineProperty(fileInput, 'files', { value: fileList, configurable: true });
      fireEvent.change(fileInput);
    }
    await flush();
    // The attached file shows as a chip inside the message box, in line with the text.
    const compSeg = view.getByLabelText('Message composer');
    const chip = compSeg.querySelector('[data-ref-kind="file"]');
    expect(chip?.textContent).toContain('notes.txt');
    expect(chip?.getAttribute('contenteditable')).toBe('false');
    fireEvent.keyDown(compSeg, { key: 'z', ctrlKey: true });
    await flush();
    const redoTarget = view.getAllByLabelText(/Message/)[0];
    if (redoTarget) {
      fireEvent.keyDown(redoTarget, { key: 'y', ctrlKey: true });
    }
    await flush();
    const mainSend = view
      .getAllByRole('button', { name: 'Send' })
      .find((button) => !button.closest('.ura-sidechat'));
    if (!mainSend) throw new Error('expected the main composer Send button');
    fireEvent.click(mainSend);
    await flush();
    expect(fake.counts.sendTurn).toBe(4);

    // 5. Split from turn, filter menu sections, pin, archive, sort, Local/WSL toggle, search, create thread.
    const splitButtons = view.getAllByRole('button', { name: 'Split from here' });
    const firstSplit = splitButtons[0];
    if (!firstSplit) {
      throw new Error('expected Split from here button');
    }
    fireEvent.click(firstSplit);
    await flush();
    expect(fake.counts.splitTurn).toBe(1);
    expect(document.body.textContent).toContain('(split)');

    const firstRow = within(view.getByRole('complementary', { name: 'Sessions' })).getAllByRole(
      'listitem',
    )[0];
    if (!firstRow) throw new Error('expected a thread row');
    const firstMenu = within(firstRow).getByRole('button', { name: 'More session actions' });
    fireEvent.click(firstMenu);
    await flush();
    fireEvent.click(view.getByRole('menuitem', { name: 'Pin session' }));
    await flush();
    const secondRow = within(view.getByRole('complementary', { name: 'Sessions' })).getAllByRole(
      'listitem',
    )[0];
    if (!secondRow) throw new Error('expected a thread row');
    const secondMenu = within(secondRow).getByRole('button', { name: 'More session actions' });
    fireEvent.click(secondMenu);
    await flush();
    fireEvent.click(view.getByRole('menuitem', { name: 'Archive session' }));
    await flush();

    // The archive button in the bottom row opens the archived sessions in the left pane, and its
    // back button returns to the sessions.
    fireEvent.click(view.getByRole('button', { name: 'Archived sessions' }));
    await flush();
    expect(view.getByRole('heading', { name: 'Archived sessions' })).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Back to sessions' }));
    await flush();
    expect(view.queryByRole('heading', { name: 'Archived sessions' })).toBeNull();

    // Explorer Settings holds the sort under a "Sort by" heading; close it after.
    fireEvent.click(view.getByRole('button', { name: 'Explorer Settings' }));
    await flush();
    const sortGroup = view.getByRole('group', { name: 'Sort by' });
    expect(
      within(sortGroup)
        .getAllByRole('menuitemradio')
        .map((el) => el.textContent?.replace(/(A-Z|Z-A)$/, '')),
    ).toEqual(['Newest', 'Oldest', 'Time created', 'Ascending', 'Descending']);
    expect(
      within(sortGroup).getByRole('menuitemradio', { name: 'Newest' }).getAttribute('aria-checked'),
    ).toBe('true');
    fireEvent.click(within(sortGroup).getByRole('menuitemradio', { name: 'Ascending' }));
    expect(
      within(sortGroup)
        .getByRole('menuitemradio', { name: 'Ascending' })
        .getAttribute('aria-checked'),
    ).toBe('true');
    fireEvent.click(within(sortGroup).getByRole('menuitemradio', { name: 'Newest' }));
    fireEvent.click(view.getByRole('button', { name: 'Explorer Settings' }));
    await flush();

    // Local -> WSL switcher, no fabricated usage rings, and header toggles.
    const envBtn = view.getByRole('button', { name: 'Environment: Local' });
    fireEvent.click(envBtn);
    await flush();
    fireEvent.click(view.getByRole('menuitemradio', { name: 'WSL' }));
    await flush();
    expect(envBtn.getAttribute('aria-label')).toBe('Environment: WSL');

    // No usage source is registered, so the rail shows no usage tracker at all (issue #39).
    expect(view.queryByRole('group', { name: 'Usage' })).toBeNull();
    expect(view.queryByRole('button', { name: /usage/i })).toBeNull();

    fireEvent.click(view.getByRole('button', { name: 'Open Terminal' }));
    await flush();
    // The drawer shows the terminal pane with its header actions in the shared tab bar.
    expect(view.container.querySelector('[data-terminal-view]')).toBeTruthy();
    expect(view.getByRole('button', { name: 'New terminal' })).toBeTruthy();
    expect(view.getByRole('button', { name: 'Show key row' })).toBeTruthy();
    // Toggling the key row renders it inside the floating bar above the bottom drawer.
    fireEvent.click(view.getByRole('button', { name: 'Show key row' }));
    await flush();
    expect(
      view.container.querySelector(
        '[data-bottom-drawer-floating="true"] [data-terminal-key-row="true"]',
      ),
    ).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Show key row' }));
    fireEvent.click(view.getByRole('button', { name: 'Close Terminal' }));

    // Clear chat kept its Side chat tab open in place (promote closed only the promoted tab); close that
    // last tab so the split collapses, then reopen it on the launcher.
    const leftoverSideTabs = view.container.querySelectorAll<HTMLButtonElement>(
      '[data-right-pane-group] [data-pane-tab] .ura-tab-close',
    );
    expect(leftoverSideTabs.length).toBe(1);
    fireEvent.click(leftoverSideTabs[0] as HTMLButtonElement);
    await flush();
    expect(view.queryByRole('region', { name: 'Side Chat' })).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Open Split Pane' }));
    await flush();
    fireEvent.click(view.getByRole('button', { name: /^Browser — / }));
    await flush();
    const addTabBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-pane-add-trigger="true"]',
    );
    expect(addTabBtn).not.toBeNull();
    if (addTabBtn) fireEvent.click(addTabBtn);
    await flush();
    fireEvent.click(view.getByRole('button', { name: /^Side Chat — / }));
    await flush();
    expect(view.getByRole('region', { name: 'Side Chat' })).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Close Split Pane' }));
    await flush();

    fireEvent.click(view.getByRole('button', { name: 'New session' }));
    await flush();

    fireEvent.click(view.getByRole('button', { name: 'Search sessions' }));
    await flush();
    const searchBox = document.getElementById('chat-thread-search') as HTMLInputElement;
    fireEvent.input(searchBox, { target: { value: 'Alpha' } });
    await flush();
    const alphaHits = await view.findAllByRole('button', { name: /Alpha initial thread/ });
    const originalAlphaHit = alphaHits.find((btn) => !(btn.textContent ?? '').includes('(split)'));
    if (!originalAlphaHit) {
      throw new Error('expected search hit for Alpha initial thread');
    }
    fireEvent.click(originalAlphaHit);
    await flush();

    // Escape dismisses open selected-passage toolbar cleanly.
    const userBody = document.querySelector('.ura-chat-user-bubble');
    if (!(userBody instanceof HTMLElement)) throw new Error('expected a selectable user message');
    userBody.focus();
    selectPassage(userBody, 'Hello');
    const openToolbar = await view.findByRole('toolbar', { name: 'Passage actions' });
    fireEvent.keyDown(userBody, { key: 'Tab' });
    const comment = within(openToolbar).getByRole('button', { name: 'Comment' });
    expect(document.activeElement).toBe(comment);
    fireEvent.keyDown(comment, { key: 'Escape' });
    await flush();
    expect(view.queryByRole('toolbar', { name: 'Passage actions' })).toBeNull();
    expect(document.activeElement).toBe(userBody);
  });

  test('preserves deferred out-of-order async image paste slots, allows mid-gap typing, and blocks failed image sends until removed', async () => {
    const deferred = new Map<string, { resolve: () => void; reject: (err: unknown) => void }>();
    const fake = createStatefulChatIpc({ deferBlobPut: deferred });
    const themeRoot = document.createElement('div');
    document.body.appendChild(themeRoot);
    roots.push(themeRoot);

    const view = render(() => (
      <AppShell
        ipc={createFakeAppearanceIpc()}
        chatIpc={fake.ipc}
        pickFile={async () => null}
        mediaPort={createStaticMediaPort()}
        themeRoot={themeRoot}
        locale="en"
      />
    ));
    await flush();

    const makeFile = (name: string, byte: number) =>
      new File([new Uint8Array([byte])], name, { type: 'image/png' });

    const composer = view.getByLabelText('Message composer');
    fireEvent.paste(composer, { clipboardData: { files: [makeFile('first.png', 1)] } });
    await flush();
    fireEvent.paste(composer, { clipboardData: { files: [makeFile('second.png', 2)] } });
    await flush();
    fireEvent.paste(composer, { clipboardData: { files: [makeFile('broken.png', 3)] } });
    await flush();
    // Each pasted image is a chip in the box, in paste order.
    expect(
      Array.from(composer.querySelectorAll('[data-ref-kind="image"]')).map((el) => el.textContent),
    ).toEqual([
      expect.stringContaining('first.png'),
      expect.stringContaining('second.png'),
      expect.stringContaining('broken.png'),
    ]);

    expect(deferred.size).toBe(3);
    expect(view.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(true);

    // Type between first.png and second.png while all uploads remain pending!
    const secondChip = composer.querySelectorAll('[data-ref-kind="image"]')[1];
    composer.insertBefore(document.createTextNode('between images'), secondChip ?? null);
    fireEvent.input(composer);
    await flush();

    const keys = [...deferred.keys()];
    const firstKey = keys[0];
    const secondKey = keys[1];
    const thirdKey = keys[2];
    if (!firstKey || !secondKey || !thirdKey) {
      throw new Error('expected 3 deferred blob puts');
    }

    // Resolve image 2 BEFORE image 1, and fail image 3!
    deferred.get(secondKey)?.resolve();
    await flush();
    deferred.get(firstKey)?.resolve();
    await flush();
    deferred.get(thirdKey)?.reject(new Error('decode_error'));
    await flush();

    // Failed image must still block silent incomplete send.
    expect(document.body.textContent).toContain(
      'Wait for pending images or remove failed uploads before sending.',
    );
    expect(view.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(true);

    // Undo / redo over ordered draft and remove failed image part to unblock Send.
    fireEvent.click(view.getByRole('button', { name: 'Remove broken.png' }));
    await flush();
    expect(view.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(false);

    fireEvent.click(view.getByRole('button', { name: 'Send' }));
    await flush();
    expect(fake.counts.sendTurn).toBe(1);
    const sentPrompt = fake.counts.prompts[0] ?? '';
    const idxFirst = sentPrompt.indexOf('first.png');
    const idxMid = sentPrompt.indexOf('between images');
    const idxSecond = sentPrompt.indexOf('second.png');
    expect(idxFirst).toBeGreaterThanOrEqual(0);
    expect(idxMid).toBeGreaterThan(idxFirst);
    expect(idxSecond).toBeGreaterThan(idxMid);
  });

  test('exercises createNoopChatIpc fallbacks, combined IPC resolution, and narrow viewport Inspector popover', async () => {
    const noop = createNoopChatIpc();
    const tid = '00000000-0000-4000-8000-000000000000';
    expect((await noop.createThread('t')).threadId).toBe(tid);
    expect((await noop.listThreads(null, 10)).items).toEqual([]);
    expect((await noop.openThread(tid, null, 10)).threadId).toBe(tid);
    expect(
      (await noop.sendTurn({ threadId: tid, prompt: 'hi', presetId: 'builder', route: 'fake' }))
        .threadId,
    ).toBe(tid);
    expect((await noop.stopTurn(tid, tid)).threadId).toBe(tid);
    expect((await noop.retryTurn(tid, tid)).threadId).toBe(tid);
    expect((await noop.getTurnDisplay(tid, tid, 0)).delivery.kind).toBe('unchanged');
    expect((await noop.archiveThread(tid, true)).threadId).toBe(tid);
    expect((await noop.pinThread(tid, true)).threadId).toBe(tid);
    expect(await noop.setThreadFilter('all')).toBe('all');
    expect(await noop.getThreadFilter()).toBe('active');
    expect(await noop.searchThreads('q')).toEqual([]);
    expect(await noop.getMessageParts(tid, tid)).toEqual([]);
    expect((await noop.readAttachment(tid, 'issue:1')).granted).toBe(false);
    expect((await noop.issueGrant('issue:1')).granted).toBe(false);
    expect((await noop.revokeGrant('issue:1')).granted).toBe(false);
    expect(await noop.getChecklist(tid, tid)).toEqual([]);
    expect(
      (
        await noop.toggleChecklist({
          threadId: tid,
          turnId: tid,
          itemId: 'c',
          expectedRevision: 0,
          checked: true,
        })
      ).kind,
    ).toBe('accepted');
    expect((await noop.splitTurn(tid, tid, 4)).caretByte).toBe(4);
    expect(
      (await noop.putBlob({ mediaType: 'image/png', width: 1, height: 1, contentBase64: 'AA==' }))
        .byteLength,
    ).toBe(1);
    expect((await noop.getBlob('0'.repeat(64))).digest).toBe('0'.repeat(64));
    expect(await noop.listHarnesses()).toEqual([]);
    expect(
      await noop.upsertCustomHarness({
        harnessId: 'custom:none',
        displayName: 'None',
        command: 'none',
        args: ['acp'],
        envAllowlist: [],
      }),
    ).toEqual([]);
    expect((await noop.setThreadWorktree(tid, 'C:\\repo')).rootPath).toBe('C:\\repo');
    expect((await noop.switchHarness({ threadId: tid, targetRoute: 'fake' })).packetId).toBe(
      'pkt-noop',
    );
    expect(await noop.listApprovals(tid)).toEqual([]);
    expect(
      (
        await noop.respondApproval({
          threadId: tid,
          requestId: 'apr-1',
          decision: 'reject_once',
        })
      ).applied,
    ).toBe(false);

    // Combined ipc prop without explicit chatIpc resolves chat methods directly, and narrow viewport moves the Inspector into a titlebar popover.
    const fake = createStatefulChatIpc();
    const combinedIpc = { ...createFakeAppearanceIpc(), ...fake.ipc };
    let narrowMatches = true;
    const listeners = new Set<(ev: MediaQueryListEvent) => void>();
    const mediaPort: MediaQueryPort = {
      matchMedia(query: string): MediaQueryListLike {
        if (query === '(max-width: 1023px)') {
          return {
            media: query,
            get matches() {
              return narrowMatches;
            },
            addEventListener: (_t, fn) => listeners.add(fn),
            removeEventListener: (_t, fn) => listeners.delete(fn),
          };
        }
        return {
          media: query,
          matches: false,
          addEventListener: () => {},
          removeEventListener: () => {},
        };
      },
    };
    const origMatchMedia = window.matchMedia;
    window.matchMedia = mediaPort.matchMedia as typeof window.matchMedia;

    const themeRoot = document.createElement('div');
    document.body.appendChild(themeRoot);
    roots.push(themeRoot);

    try {
      const view = render(() => (
        <AppShell
          ipc={combinedIpc}
          pickFile={async () => null}
          mediaPort={mediaPort}
          themeRoot={themeRoot}
          locale="en"
        />
      ));
      await flush();
      // Narrow: no floating Sheet and no docked aside; a titlebar button opens a popover instead.
      expect(document.getElementById('chat-inspector-sheet')).toBeNull();
      expect(view.queryByRole('complementary', { name: 'Inspector' })).toBeNull();
      const inspectorBtn = view.getByRole('button', { name: 'Inspector' });
      expect(inspectorBtn.getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(inspectorBtn);
      await flush();
      const popover = view.getByRole('dialog', { name: 'Inspector' });
      expect(popover.textContent).not.toContain('Task list');
      expect(popover.textContent).toContain('Subagents');
      expect(within(popover).queryByRole('button', { name: /close/i })).toBeNull();
      expect(inspectorBtn.getAttribute('aria-expanded')).toBe('true');
      fireEvent.keyDown(document, { key: 'Escape' });
      await flush();
      expect(view.queryByRole('dialog', { name: 'Inspector' })).toBeNull();
      expect(inspectorBtn.getAttribute('aria-expanded')).toBe('false');

      // Switch to wide desktop media query: the button goes away and the docked aside returns.
      narrowMatches = false;
      for (const fn of listeners) {
        fn({ matches: false, media: '(max-width: 1023px)' } as MediaQueryListEvent);
      }
      await flush();
      expect(view.queryByRole('button', { name: 'Inspector' })).toBeNull();
      expect(view.getByRole('complementary', { name: 'Inspector' })).toBeTruthy();
      fireEvent.click(view.getByRole('button', { name: 'Open Split Pane' }));
      await flush();
      fireEvent.click(view.getByRole('button', { name: 'Close Split Pane' }));
      await flush();
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });

  test('shows registered usage meters on the rail and lets Settings hide one (issue #39)', async () => {
    type UsageMeterSnapshot = {
      id: string;
      providerId: string;
      label: string;
      billing: 'quota' | 'credit';
      weeklyLimit?: { pctLeft: number; resetLabel: string };
      creditBalance?: { pctLeft: number; resetLabel: string };
    };
    const [meterA] = createSignal<UsageMeterSnapshot | null>({
      id: 'e2e-quota-a',
      providerId: 'claude-subscription',
      label: 'Test A',
      billing: 'quota',
      weeklyLimit: { pctLeft: 80, resetLabel: '2d' },
    });
    const [meterB, setMeterB] = createSignal<UsageMeterSnapshot | null>(null);
    const disposeA = usageMeterRegistry.register({
      id: 'e2e-quota-a',
      providerId: 'claude-subscription',
      label: 'Test A',
      sourceKind: 'quota',
      meter: meterA,
    });
    const disposeB = usageMeterRegistry.register({
      id: 'e2e-credit-b',
      providerId: 'openrouter',
      label: 'Test B',
      sourceKind: 'credit',
      meter: meterB,
    });
    const themeRoot = document.createElement('div');
    document.body.appendChild(themeRoot);
    roots.push(themeRoot);

    try {
      const view = render(() => (
        <AppShell
          ipc={createFakeAppearanceIpc()}
          chatIpc={createStatefulChatIpc().ipc}
          pickFile={async () => null}
          mediaPort={createStaticMediaPort()}
          themeRoot={themeRoot}
          locale="en"
        />
      ));
      await flush();

      // No data yet: Test B stays off the rail; Test A shows.
      expect(view.queryByRole('button', { name: 'Test B usage' })).toBeNull();
      const ringA = view.getByRole('button', { name: 'Test A usage' });
      fireEvent.click(ringA);
      await flush();
      expect(view.getByRole('dialog', { name: 'Usage' })).toBeTruthy();
      expect(view.getByRole('button', { name: 'Usage settings' })).toBeTruthy();
      fireEvent.keyDown(document, { key: 'Escape' });
      await flush();

      // Settings › Usage hides Test A; the rail drops it through AppShell's memo.
      fireEvent.click(view.getByRole('button', { name: 'Settings' }));
      await flush();
      fireEvent.click(view.getByRole('tab', { name: 'Usage' }));
      await flush();
      fireEvent.click(view.getByRole('switch', { name: /^Show Test A,/ }));
      await flush();
      fireEvent.click(view.getByRole('button', { name: 'Settings' }));
      await flush();
      expect(view.queryByRole('button', { name: 'Test A usage' })).toBeNull();

      // A source that gains data joins the rail immediately (Test B has no hidden pref).
      setMeterB({
        id: 'e2e-credit-b',
        providerId: 'openrouter',
        label: 'Test B',
        billing: 'credit',
        creditBalance: { pctLeft: 40, resetLabel: '$30 / $50' },
      });
      await flush();
      expect(view.getByRole('button', { name: 'Test B usage' })).toBeTruthy();
      // ...and Test A stays hidden by the preference, even with data available.
      expect(view.queryByRole('button', { name: 'Test A usage' })).toBeNull();
    } finally {
      disposeA();
      disposeB();
    }
  });

  test('hands off to the selected ACP model before sending and hides housekeeping updates and handoff pills', async () => {
    const fake = createStatefulChatIpc();
    const actions: string[] = [];
    let finishSwitch = () => {};
    const switchGate = new Promise<void>((resolve) => {
      finishSwitch = resolve;
    });
    const chatIpc: ChatSessionIpc = {
      ...fake.ipc,
      async switchHarness(input) {
        actions.push('switch:start');
        expect(input).toMatchObject({ targetRoute: 'acp', targetHarnessId: 'opencode' });
        if (actions.length === 1) throw new Error('handoff failed');
        await switchGate;
        const result = await fake.ipc.switchHarness(input);
        actions.push('switch:complete');
        return result;
      },
      async sendTurn(input) {
        actions.push('send');
        return fake.ipc.sendTurn(input);
      },
    };
    const themeRoot = document.createElement('div');
    document.body.appendChild(themeRoot);
    roots.push(themeRoot);

    const view = render(() => (
      <AppShell
        ipc={createFakeAppearanceIpc()}
        chatIpc={chatIpc}
        pickFile={async () => null}
        mediaPort={createStaticMediaPort()}
        themeRoot={themeRoot}
        locale="en"
      />
    ));
    await flush();

    // Switch to an ACP harness through the model picker's harness tabs.
    fireEvent.click(view.getByRole('button', { name: /^Model/ }));
    await flush();
    const picker = within(view.getByRole('dialog', { name: 'Model' }));
    expect(picker.queryByRole('tab', { name: /Gemini CLI/ })).toBeNull();
    // OpenCode is available; with no declared catalog it offers its own default model.
    fireEvent.click(picker.getByRole('tab', { name: /OpenCode/ }));
    await flush();
    fireEvent.click(picker.getByRole('option', { name: 'Default model' }));
    await flush();
    expect(actions).toEqual([]);
    expect(Boolean(view.queryByRole('button', { name: 'Switch harness' }))).toBe(false);

    const composerBox = view.getByLabelText('Message composer');
    typeComposer(composerBox, 'Run ACP diagnostics');
    fireEvent.click(view.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(view.getByText('Chat error (worker_failed)')).toBeTruthy();
    });
    expect(actions).toEqual(['switch:start']);
    expect(composerText(composerBox)).toBe('Run ACP diagnostics');

    fireEvent.keyDown(composerBox, { key: 'Enter' });
    fireEvent.keyDown(composerBox, { key: 'Enter' });
    await flush();
    expect(actions).toEqual(['switch:start', 'switch:start']);
    finishSwitch();
    await waitFor(() => {
      expect(fake.counts.sendTurn).toBe(1);
    });
    await flush();
    expect(actions).toEqual(['switch:start', 'switch:start', 'switch:complete', 'send']);
    expect(fake.counts.sent[0]).toMatchObject({ route: 'acp', harnessId: 'opencode' });

    fireEvent.click(view.getByRole('button', { name: /^Thought/ }));
    // The thought is both a timeline step and the raw reasoning text.
    expect(view.getAllByText('Planning ACP edit...').length).toBeGreaterThan(0);
    expect(view.getAllByText('Edit README').length).toBeGreaterThan(0);
    // The plan step shows in the Timeline; the Inspector has no Task list card.
    expect(view.getAllByText('Apply patch').length).toBeGreaterThanOrEqual(1);
    const activeInspector = view.getByLabelText('Inspector');
    expect(within(activeInspector).queryByRole('region', { name: 'Task list' })).toBeNull();
    expect(within(activeInspector).queryByText('Apply patch')).toBeNull();
    expect(view.queryAllByText(/^Unsupported update:/)).toHaveLength(0);
    expect(Boolean(view.queryByText('Switched harness (2 items packed)'))).toBe(false);
    expect(Boolean(view.queryByText('Handoff packet (2 items)'))).toBe(false);

    // Pending approval prompt appears with Allow once / Allow in thread / Reject actions.
    const pendingRegion = view.getByRole('region', { name: 'Pending tool approvals' });
    expect(within(pendingRegion).getByText('Write workspace file')).toBeTruthy();
    fireEvent.click(within(pendingRegion).getByRole('button', { name: 'Allow once' }));
    await waitFor(() => {
      expect(fake.counts.respondApproval).toBe(1);
    });
    await flush();
    expect(view.queryByRole('region', { name: 'Pending tool approvals' })).toBeNull();
    expect(view.queryByText('Allowed once')).toBeNull();

    // Manual worktree settings popover is removed; instead the Threads sidebar creates worktree threads directly.
    expect(view.queryByRole('button', { name: 'Project settings' })).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'New project' }));
    fireEvent.click(view.getByRole('menuitem', { name: 'New worktree session' }));
    await flush();

    // When all harnesses become unavailable, ACP Send fails closed.
    fake.setHarnesses([
      {
        harnessId: 'gemini-cli',
        displayName: 'Gemini CLI',
        availability: 'unavailable',
        blocker: 'uncertified_build',
        verifiedVersion: null,
        enforceableReadOnly: false,
        isCustom: false,
        supportsModel: true,
        supportsEffort: false,
        customEndpointStyles: [],
      },
    ]);
    // Reload into a fresh session with no available harnesses: Send stays disabled on ACP route.
    const session = createChatSession(fake.ipc);
    await session.load();
    session.setRoute('acp');
    expect(session.selectedHarnessId()).toBeNull();
    expect(await session.setThreadWorktree('relative\\bad')).toBe(false);
    expect(session.errorCode()).toBe('worker_failed');
    await session.createAndOpenThread('Worktree thread');
    expect(await session.setThreadWorktree('C:\\repo\\wt')).toBe(true);
    await session.refreshHarnesses();
    expect(session.harnesses().length).toBe(1);
    session.dispose();
  });

  test('sends the first message and same-harness follow-up without a handoff', async () => {
    const fake = createStatefulChatIpc();
    const session = createChatSession(fake.ipc);
    try {
      await session.refreshHarnesses();
      session.setRoute('acp');
      session.setSelectedHarnessId('opencode');
      expect(session.activeThreadId()).toBeNull();

      for (const text of ['Start in OpenCode', 'Continue in OpenCode']) {
        session.updateCurrentDraft((draft) => ({
          ...draft,
          parts: [{ id: 'text', kind: 'text', text }],
        }));
        await session.sendCurrentDraft();
      }

      expect(fake.counts.sent).toHaveLength(2);
      expect(fake.counts.sent[0]).toMatchObject({ route: 'acp', harnessId: 'opencode' });
      expect(fake.counts.sent[1]?.threadId).toBe(fake.counts.sent[0]?.threadId);
      expect(fake.counts.switchHarness).toBe(0);
    } finally {
      session.dispose();
    }
  });

  test('a saved legacy openrouter target falls back to the first available harness with nothing bound', async () => {
    const fake = createStatefulChatIpc();
    const values = new Map<string, string>([
      [
        'usagii.composer.v1:workspace-legacy',
        JSON.stringify({
          models: { openrouter: 'openai/gpt-5' },
          providers: { openrouter: 'custom:acme' },
          favorites: {},
          lastTarget: { route: 'openrouter', harnessId: null },
        }),
      ],
    ]);
    const port = createLocalStorageComposerPort(
      {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => {
          values.set(key, value);
        },
      },
      'workspace-legacy',
    );
    const session = createChatSession(fake.ipc, { composerStorage: port });
    try {
      await session.load();
      expect(session.route()).toBe('acp');
      expect(session.selectedHarnessId()).toBe('opencode');
      expect(session.modelId()).toBeNull();
      expect(session.providerId()).toBeNull();
      session.updateCurrentDraft((draft) => ({
        ...draft,
        parts: [{ id: 'text', kind: 'text', text: 'after the upgrade' }],
      }));
      await session.sendCurrentDraft();
      const sent = fake.counts.sent.at(-1);
      expect(sent).toMatchObject({ route: 'acp', harnessId: 'opencode' });
      expect(sent).not.toHaveProperty('modelId');
      expect(sent).not.toHaveProperty('providerId');
    } finally {
      session.dispose();
    }
  });

  test('auto-selects the first available harness when the selected one is uninstalled', async () => {
    const fake = createStatefulChatIpc();
    const summary = (harnessId: string, available: boolean) => ({
      harnessId,
      displayName: harnessId,
      availability: available ? ('available' as const) : ('unavailable' as const),
      blocker: available ? null : ('binary_not_found' as const),
      verifiedVersion: available ? '1.0.0' : null,
      enforceableReadOnly: true,
      isCustom: false,
      supportsModel: true,
      supportsEffort: false,
      customEndpointStyles: [],
    });
    const values = new Map<string, string>();
    const port = createLocalStorageComposerPort(
      {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => {
          values.set(key, value);
        },
      },
      'workspace-uninstall',
    );
    fake.setHarnesses([summary('opencode', true), summary('codex', true)]);
    const session = createChatSession(fake.ipc, { composerStorage: port });
    try {
      await session.load();
      session.setRoute('acp');
      session.setSelectedHarnessId('codex');

      // Codex is uninstalled while OpenCode is still available: switch to it instead of
      // leaving Send blocked. In memory only: the saved choice is not overwritten.
      fake.setHarnesses([summary('opencode', true), summary('codex', false)]);
      await session.refreshHarnesses();
      expect(session.selectedHarnessId()).toBe('opencode');
      expect(port.load()).toContain('"harnessId":"codex"');

      // Nothing available at all: a listed harness stays selected (the no-harness alert explains).
      fake.setHarnesses([summary('opencode', false), summary('codex', false)]);
      await session.refreshHarnesses();
      expect(session.selectedHarnessId()).toBe('opencode');
    } finally {
      session.dispose();
    }
  });

  test('sends and hydrates composer choices, then restores them in a new workspace session', async () => {
    const fake = createStatefulChatIpc();
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    };
    const port = createLocalStorageComposerPort(storage, 'workspace-1');
    const session = createChatSession(fake.ipc, { composerStorage: port });
    await session.load();
    session.setRoute('acp');
    session.setSelectedHarnessId('opencode');
    session.setModelId('openai/gpt-5');
    session.setEffort('high');
    session.setPermission('always');
    session.setLocalFavorite('fav-1', true, { route: 'acp', harnessId: 'codex' });
    session.updateCurrentDraft((draft) => ({
      ...draft,
      parts: [{ id: 'text', kind: 'text', text: 'Review the patch' }],
    }));
    await session.sendCurrentDraft();
    expect(fake.counts.sent[0]).toMatchObject({
      route: 'acp',
      harnessId: 'opencode',
      modelId: 'openai/gpt-5',
      effort: 'high',
      permission: 'always',
    });
    expect(session.activeThread()?.turns.at(-1)).toMatchObject({
      model: 'openai/gpt-5',
      effort: 'high',
      permission: 'always',
    });
    session.askSideChat('Follow-up');
    await session.promoteSideChat();
    expect(fake.counts.sent[1]).toMatchObject({
      modelId: 'openai/gpt-5',
      effort: 'high',
      permission: 'always',
    });
    session.dispose();

    const restored = createChatSession(fake.ipc, { composerStorage: port });
    // New sessions resume the last-used route + model (OpenChamber-style persistence).
    expect(restored.route()).toBe('acp');
    expect(restored.selectedHarnessId()).toBe('opencode');
    expect(restored.modelId()).toBe('openai/gpt-5');
    expect(restored.isLocalFavorite('fav-1', { route: 'acp', harnessId: 'codex' })).toBe(true);
    restored.setRoute('fake');
    expect(restored.modelId()).toBeNull();
    restored.setRoute('acp');
    expect(restored.modelId()).toBe('openai/gpt-5');
    expect(restored.effort()).toBe('high');
    // A pick stays with its chat; new sessions start with the default from Settings.
    expect(restored.permission()).toBeNull();
    restored.setAppPermission?.('risky');
    expect(restored.permission()).toBe('risky');
    await restored.load();
    await restored.selectThread(fake.counts.sent[0]?.threadId as string);
    expect(restored.permission()).toBe('always');
    restored.dispose();
  });

  test('skips a pinned ACP default without persisting an unavailable target or model', async () => {
    const fake = createStatefulChatIpc();
    const port = createLocalStorageComposerPort(window.localStorage, 'workspace-unavailable-pin');
    const session = createChatSession(fake.ipc, { composerStorage: port });
    await session.load();
    session.setRoute('acp');
    session.setSelectedHarnessId('opencode');
    session.setModelId('openai/gpt-5');
    const pinned = {
      route: 'acp',
      harnessId: 'custom:unavailable',
      modelId: 'pinned-model',
    } as const;
    session.setDefaultNewSession?.(pinned);
    const preferences = port.load();

    expect(await session.createAndOpenThread('New conversation')).not.toBeNull();
    // Only the session on screen changed.
    const withoutLast = (raw: string | null) => ({ ...JSON.parse(raw ?? '{}'), lastThreadId: '' });
    expect(withoutLast(port.load())).toEqual(withoutLast(preferences));
    expect(session.route()).toBe('acp');
    expect(session.selectedHarnessId()).toBe('opencode');
    expect(session.modelId()).toBe('openai/gpt-5');
    session.dispose();
  });

  test('sendTurn carries the endpoint providerId, which persists per target and clears on a plain model pick', async () => {
    const fake = createStatefulChatIpc();
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    };
    const port = createLocalStorageComposerPort(storage, 'workspace-endpoints');
    const session = createChatSession(fake.ipc, { composerStorage: port });
    await session.load();
    const send = async (text: string): Promise<void> => {
      session.updateCurrentDraft((draft) => ({
        ...draft,
        parts: [{ id: 'text', kind: 'text', text }],
      }));
      await session.sendCurrentDraft();
    };

    session.setRoute('acp');
    session.setSelectedHarnessId('opencode');
    expect(session.providerId()).toBeNull();
    session.setModelSelection({ modelId: 'acme-big', providerId: 'custom:acme' });
    expect(session.modelId()).toBe('acme-big');
    expect(session.providerId()).toBe('custom:acme');
    await send('through the endpoint');
    expect(fake.counts.sent[0]).toMatchObject({
      route: 'acp',
      harnessId: 'opencode',
      modelId: 'acme-big',
      providerId: 'custom:acme',
    });

    // The side-chat path uses the same selection.
    session.askSideChat('Follow-up');
    await session.promoteSideChat();
    expect(fake.counts.sent[1]).toMatchObject({ modelId: 'acme-big', providerId: 'custom:acme' });

    // Selection is per target: the fake route has none, and never sends a providerId.
    session.setRoute('fake');
    expect(session.providerId()).toBeNull();
    session.setRoute('acp');
    expect(session.providerId()).toBe('custom:acme');

    // A restored workspace session sees the same endpoint choice for that target.
    session.dispose();
    const restored = createChatSession(fake.ipc, { composerStorage: port });
    restored.setRoute('acp');
    expect(restored.selectedHarnessId()).toBe('opencode');
    expect(restored.providerId()).toBe('custom:acme');
    expect(restored.modelId()).toBe('acme-big');

    // Picking a plain model (the harness's own) clears the endpoint.
    restored.setModelId('openai/gpt-5');
    expect(restored.providerId()).toBeNull();
    await restored.load();
    restored.updateCurrentDraft((draft) => ({
      ...draft,
      parts: [{ id: 'text', kind: 'text', text: 'plain' }],
    }));
    await restored.sendCurrentDraft();
    const plain = fake.counts.sent.at(-1);
    expect(plain).toMatchObject({ modelId: 'openai/gpt-5' });
    expect(plain).not.toHaveProperty('providerId');

    // An invalid id is ignored instead of being stored or sent.
    restored.setModelSelection({ modelId: 'm', providerId: 'bad id with spaces' });
    expect(restored.providerId()).toBeNull();
    expect(restored.modelId()).toBe('openai/gpt-5');
    restored.dispose();
  });

  test('typing into the empty composer preserves the same message box node and focus across keystrokes', async () => {
    const fake = createStatefulChatIpc();
    const themeRoot = document.createElement('div');
    document.body.appendChild(themeRoot);
    roots.push(themeRoot);

    const view = render(() => (
      <AppShell
        ipc={createFakeAppearanceIpc()}
        chatIpc={fake.ipc}
        pickFile={async () => null}
        mediaPort={createStaticMediaPort()}
        themeRoot={themeRoot}
        locale="en"
      />
    ));
    await flush();

    const initialBox = view.getByLabelText('Message composer');
    initialBox.focus();
    expect(document.activeElement).toBe(initialBox);

    typeComposer(initialBox, 'h');
    await flush();
    expect(document.activeElement).toBe(initialBox);
    expect(view.getByLabelText('Message composer')).toBe(initialBox);
    expect(composerText(initialBox)).toBe('h');

    typeComposer(initialBox, 'hello');
    await flush();
    expect(document.activeElement).toBe(initialBox);
    expect(composerText(initialBox)).toBe('hello');
  });

  test('Rewind is gated by checkpoint.list and confirms through the ModalHost dialog', async () => {
    const themeRoot = document.createElement('div');
    document.body.appendChild(themeRoot);
    roots.push(themeRoot);
    const renderShell = (ipc: ChatSessionIpc) =>
      render(() => (
        <AppShell
          ipc={createFakeAppearanceIpc()}
          chatIpc={ipc}
          pickFile={async () => null}
          mediaPort={createStaticMediaPort()}
          themeRoot={themeRoot}
          locale="en"
        />
      ));
    const turnArticle = async (): Promise<HTMLElement> => {
      let article: HTMLElement | null = null;
      await waitFor(() => {
        article = document.querySelector('article[data-turn-id]');
        if (!article) throw new Error('expected a completed turn');
      });
      return article as unknown as HTMLElement;
    };

    // 1) The engine reports no captured turns: no Rewind trigger at all.
    const gated = createStatefulChatIpc({ initialTurn: {} });
    let listCalls = 0;
    const gatedView = renderShell({
      ...gated.ipc,
      listCheckpoints: async (threadId) => {
        listCalls += 1;
        return { threadId, turnIds: [] };
      },
      rewindTurn: async () => {
        throw new Error('must not rewind');
      },
    });
    await flush();
    await turnArticle();
    await waitFor(() => expect(listCalls).toBeGreaterThan(0));
    await flush();
    expect(gatedView.queryAllByRole('button', { name: 'Rewind' })).toHaveLength(0);
    gatedView.unmount();

    // 2) Captured turn: Rewind opens the ModalHost confirm; Cancel does nothing, Confirm rewinds
    //    the thread captured before the dialog opened.
    const fake = createStatefulChatIpc({ initialTurn: {} });
    const rewinds: Array<{ threadId: string; turnId: string }> = [];
    const view = renderShell({
      ...fake.ipc,
      // Every turn the fake engine knows for this thread counts as captured.
      listCheckpoints: async (threadId) => {
        const snapshot = await fake.ipc.openThread(threadId, null, 16);
        const ids = [
          ...new Set(
            snapshot.rows
              .map((row) => row.turnId)
              .filter((id): id is string => typeof id === 'string'),
          ),
        ];
        return { threadId, turnIds: ids };
      },
      rewindTurn: async (input) => {
        rewinds.push({ threadId: input.threadId, turnId: input.turnId });
        return {
          threadId: input.threadId,
          turnId: input.turnId,
          rewound: true,
          restoredFiles: ['src/a.ts'],
          removedFiles: [],
          skippedFiles: [],
          restoredCount: 1,
          removedCount: 0,
          skippedCount: 0,
          truncated: false,
          scope: 'code',
          turnsIncluded: 1,
        };
      },
    });
    await flush();
    const article = await turnArticle();
    const turnId = article.getAttribute('data-turn-id') ?? '';
    await waitFor(() => expect(view.getAllByRole('button', { name: 'Rewind' }).length).toBe(1));

    fireEvent.click(view.getByRole('button', { name: 'Rewind' }));
    await flush();
    const dialog = await waitFor(() => view.getByRole('dialog', { name: 'Rewind files?' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await flush();
    expect(view.queryByRole('dialog', { name: 'Rewind files?' })).toBeNull();
    expect(rewinds).toEqual([]);

    fireEvent.click(view.getByRole('button', { name: 'Rewind' }));
    await flush();
    const again = await waitFor(() => view.getByRole('dialog', { name: 'Rewind files?' }));
    fireEvent.click(within(again).getByRole('button', { name: 'Rewind' }));
    await waitFor(() => expect(rewinds).toHaveLength(1));
    expect(rewinds[0]?.turnId).toBe(turnId);
    expect(rewinds[0]?.threadId).toBeTruthy();
  });

  test('Rewind drops a stale clean-worktree read once a newer request has started', async () => {
    const themeRoot = document.createElement('div');
    document.body.appendChild(themeRoot);
    roots.push(themeRoot);
    const project: ProjectRecord = {
      projectId: 'rewind-project',
      name: 'Rewind project',
      rootPath: 'C:\\projects\\rewind',
      envKind: 'windows',
      distro: null,
      defaultBranch: 'main',
      createdAt: 0,
      updatedAt: 0,
    };
    const noop = createNoopWorkspaceIpc();
    type GitStatus = PayloadOf<'git.status.result'>;
    const statusFor = (repoPath: string, dirty: boolean): GitStatus => ({
      repoPath,
      envKind: 'windows',
      branch: 'main',
      headOid: null,
      indexVersion: '0'.repeat(64),
      entries: dirty ? [{ path: 'src/a.ts', indexStatus: '.', worktreeStatus: 'M' }] : [],
      worktrees: [],
    });
    let statusCalls = 0;
    let holdNextStatus = false;
    let releaseHeld: ((status: GitStatus) => void) | null = null;
    const workspaceIpc = {
      ...noop,
      async listProjects() {
        return { projects: [project], activeProjectId: project.projectId };
      },
      getGitStatus(repoPath: string): Promise<GitStatus> {
        statusCalls += 1;
        if (holdNextStatus) {
          holdNextStatus = false;
          return new Promise<GitStatus>((resolve) => {
            releaseHeld = resolve;
          });
        }
        return Promise.resolve(statusFor(repoPath, true));
      },
    };
    const fake = createStatefulChatIpc({ initialTurn: {} });
    const rewinds: string[] = [];
    const view = render(() => (
      <AppShell
        ipc={createFakeAppearanceIpc()}
        chatIpc={{
          ...fake.ipc,
          listCheckpoints: async (threadId) => {
            const snapshot = await fake.ipc.openThread(threadId, null, 16);
            const ids = snapshot.rows
              .map((row) => row.turnId)
              .filter((id): id is string => typeof id === 'string');
            return { threadId, turnIds: [...new Set(ids)] };
          },
          rewindTurn: async (input) => {
            rewinds.push(input.turnId);
            throw new Error('a stale request must not rewind');
          },
        }}
        workspaceIpc={workspaceIpc}
        pickFile={async () => null}
        mediaPort={createStaticMediaPort()}
        themeRoot={themeRoot}
        locale="en"
      />
    ));
    await flush();
    await waitFor(() => expect(view.getAllByRole('button', { name: 'Rewind' }).length).toBe(1));
    // The worktree is loaded once its first status read has happened.
    await waitFor(() => expect(statusCalls).toBeGreaterThan(0));
    await flush();

    // First request: its status read is held in flight.
    holdNextStatus = true;
    const callsBefore = statusCalls;
    fireEvent.click(view.getByRole('button', { name: 'Rewind' }));
    await waitFor(() => expect(releaseHeld).not.toBeNull());
    expect(statusCalls).toBe(callsBefore + 1);

    // Second request: its read finds a dirty worktree, so the confirm opens.
    fireEvent.click(view.getByRole('button', { name: 'Rewind' }));
    await waitFor(() => view.getByRole('dialog', { name: 'Rewind files?' }));

    // The first read now reports clean: it is stale and must neither auto-approve nor close the
    // newer confirm.
    (releaseHeld as unknown as (status: GitStatus) => void)(statusFor(project.rootPath, false));
    await flush();
    await flush();
    expect(rewinds).toEqual([]);
    const dialog = view.getByRole('dialog', { name: 'Rewind files?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await flush();
    expect(view.queryByRole('dialog', { name: 'Rewind files?' })).toBeNull();
    expect(rewinds).toEqual([]);
  });

  test('Rewind keeps the confirm when the initial git status failed to load', async () => {
    const themeRoot = document.createElement('div');
    document.body.appendChild(themeRoot);
    roots.push(themeRoot);
    const project: ProjectRecord = {
      projectId: 'rewind-project',
      name: 'Rewind project',
      rootPath: 'C:\\projects\\rewind',
      envKind: 'windows',
      distro: null,
      defaultBranch: 'main',
      createdAt: 0,
      updatedAt: 0,
    };
    const noop = createNoopWorkspaceIpc();
    type GitStatus = PayloadOf<'git.status.result'>;
    let failStatus = true;
    let statusCalls = 0;
    const workspaceIpc = {
      ...noop,
      async listProjects() {
        return { projects: [project], activeProjectId: project.projectId };
      },
      async getGitStatus(repoPath: string): Promise<GitStatus> {
        statusCalls += 1;
        if (failStatus) throw new Error('git status failed');
        // The fresh read finds the project root clean; without a loaded worktree list the UI
        // still cannot prove the engine will rewind this checkout.
        return {
          repoPath,
          envKind: 'windows',
          branch: 'main',
          headOid: null,
          indexVersion: '0'.repeat(64),
          entries: [],
          worktrees: [],
        };
      },
    };
    const fake = createStatefulChatIpc({ initialTurn: {} });
    const rewinds: string[] = [];
    const view = render(() => (
      <AppShell
        ipc={createFakeAppearanceIpc()}
        chatIpc={{
          ...fake.ipc,
          listCheckpoints: async (threadId) => {
            const snapshot = await fake.ipc.openThread(threadId, null, 16);
            const ids = snapshot.rows
              .map((row) => row.turnId)
              .filter((id): id is string => typeof id === 'string');
            return { threadId, turnIds: [...new Set(ids)] };
          },
          rewindTurn: async (input) => {
            rewinds.push(input.turnId);
            throw new Error('rewind must wait for the confirm');
          },
        }}
        workspaceIpc={workspaceIpc}
        pickFile={async () => null}
        mediaPort={createStaticMediaPort()}
        themeRoot={themeRoot}
        locale="en"
      />
    ));
    await flush();
    await waitFor(() => expect(view.getAllByRole('button', { name: 'Rewind' }).length).toBe(1));
    // The worktree load ran and its git status read failed, leaving gitStatus() null.
    await waitFor(() => expect(statusCalls).toBeGreaterThan(0));
    await flush();

    failStatus = false;
    fireEvent.click(view.getByRole('button', { name: 'Rewind' }));
    const dialog = await waitFor(() => view.getByRole('dialog', { name: 'Rewind files?' }));
    expect(rewinds).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await flush();
    expect(rewinds).toEqual([]);
  });
});

describe('chat session with an AHP client (hybrid: AHP actions, v1 authority)', () => {
  const T1 = '11111111-1111-4111-8111-111111111111';
  const TURN = '22222222-2222-4222-8222-222222222222';

  type Script = (action: AhpActionInput) => AhpDispatchResult | Promise<AhpDispatchResult>;

  function fakeAhp(live: boolean, script: Script = () => ({ status: 'ok' })) {
    const dispatched: AhpActionInput[] = [];
    let listener: AhpClientListener | undefined;
    let isLive = live;
    const client: AhpClient = {
      state: {
        status: live ? 'connected' : 'idle',
        lastServerSeq: '0',
        connectionId: null,
        pendingCount: 0,
        threads: {},
      },
      connect: async () => undefined,
      disconnect: async () => undefined,
      isLive: () => isLive,
      async dispatch(action, hooks = {}) {
        if (!isLive) return { status: 'not_connected' };
        dispatched.push(action);
        hooks.apply?.();
        const result = await script(action);
        if (result.status !== 'ok') hooks.rollback?.();
        return result;
      },
      subscribe(next) {
        listener = next;
        return () => {
          listener = undefined;
        };
      },
      dispose: () => undefined,
    };
    return {
      client,
      dispatched,
      setLive: (next: boolean) => {
        isLive = next;
      },
      emit: (envelopes: AhpEnvelope[]) => listener?.envelopes?.(envelopes),
      fullReload: () => listener?.fullReload?.(),
    };
  }

  const draft = (session: ReturnType<typeof createChatSession>, text: string) =>
    session.updateCurrentDraft((prev) => ({
      ...prev,
      parts: [{ id: 'text', kind: 'text', text }],
    }));

  test('an AHP-expressible send goes over AHP and clears the draft; v1 is not called', async () => {
    const fake = createStatefulChatIpc();
    const ahp = fakeAhp(true);
    const session = createChatSession(fake.ipc, { ahp: ahp.client });
    session.setRoute('fake');
    try {
      await session.load();
      await session.selectThread(T1);
      draft(session, 'over ahp');
      await session.sendCurrentDraft();
      expect(ahp.dispatched).toEqual([
        { type: 'send_turn', threadId: T1, prompt: 'over ahp', harnessId: 'fake', modelId: 'fake' },
      ]);
      expect(fake.counts.sendTurn).toBe(0);
      expect(session.currentDraft().parts.every((p) => p.kind !== 'text' || p.text === '')).toBe(
        true,
      );
    } finally {
      session.dispose();
    }
  });

  test('controls AHP cannot carry, or a dead link, fall back to v1', async () => {
    const fake = createStatefulChatIpc();
    const ahp = fakeAhp(true);
    const session = createChatSession(fake.ipc, { ahp: ahp.client });
    session.setRoute('fake');
    try {
      await session.load();
      await session.selectThread(T1);
      session.setPermission('always');
      draft(session, 'needs permission');
      await session.sendCurrentDraft();
      expect(ahp.dispatched).toHaveLength(0);
      expect(fake.counts.sendTurn).toBe(1);
      session.setPermission(null);
      ahp.setLive(false);
      draft(session, 'link down');
      await session.sendCurrentDraft();
      expect(fake.counts.sendTurn).toBe(2);
    } finally {
      session.dispose();
    }
  });

  test('a rejected send keeps the draft; a timed-out send is never resent over v1', async () => {
    const fake = createStatefulChatIpc();
    let next: AhpDispatchResult = { status: 'rejected', errorCode: 'MUTEX_LOCKED' };
    const ahp = fakeAhp(true, () => next);
    const session = createChatSession(fake.ipc, { ahp: ahp.client });
    session.setRoute('fake');
    try {
      await session.load();
      await session.selectThread(T1);
      draft(session, 'busy thread');
      await session.sendCurrentDraft();
      expect(session.errorCode()).toBe('thread_busy');
      expect(toPlainPrompt(session.currentDraft())).toBe('busy thread');
      next = { status: 'timeout' };
      await session.sendCurrentDraft();
      expect(session.errorCode()).toBe('ahp_timeout');
      expect(fake.counts.sendTurn).toBe(0);
      expect(toPlainPrompt(session.currentDraft())).toBe('busy thread');
    } finally {
      session.dispose();
    }
  });

  test('approvals map to AHP decisions with optimistic removal and rollback on a stale gate', async () => {
    const fake = createStatefulChatIpc();
    let next: AhpDispatchResult = { status: 'not_connected' };
    const ahp = fakeAhp(true, (action) =>
      action.type === 'send_turn' ? { status: 'not_connected' } : next,
    );
    const session = createChatSession(fake.ipc, { ahp: ahp.client });
    session.setRoute('fake');
    try {
      await session.refreshHarnesses();
      session.setRoute('acp');
      session.setSelectedHarnessId('opencode');
      draft(session, 'needs approval');
      await session.sendCurrentDraft(); // v1 fallback creates the pending approval
      expect(session.pendingApprovals().map((p) => p.requestId)).toEqual(['apr-ui-1']);

      next = { status: 'rejected', errorCode: 'CONFLICT_STALE_ACTION' };
      await session.respondToApproval('apr-ui-1', 'allow_tool_in_thread');
      expect(ahp.dispatched.at(-1)).toMatchObject({
        type: 'approve_gate',
        gateId: 'apr-ui-1',
        decision: 'allow_for_session',
      });
      expect(session.errorCode()).toBe('approval_stale');
      expect(fake.counts.respondApproval).toBe(0);

      next = { status: 'ok' };
      await session.respondToApproval('apr-ui-1', 'reject_once');
      expect(ahp.dispatched.at(-1)).toMatchObject({ type: 'approve_gate', decision: 'deny' });
      expect(fake.counts.respondApproval).toBe(0);
    } finally {
      session.dispose();
    }
  });

  test('an approval that settles after another chat was opened does not go back to the first', async () => {
    const fake = createStatefulChatIpc();
    let settle: (result: AhpDispatchResult) => void = () => {};
    const ahp = fakeAhp(true, (action) =>
      action.type === 'approve_gate'
        ? new Promise<AhpDispatchResult>((resolve) => {
            settle = resolve;
          })
        : { status: 'not_connected' },
    );
    const session = createChatSession(fake.ipc, { ahp: ahp.client });
    try {
      await session.refreshHarnesses();
      session.setRoute('acp');
      session.setSelectedHarnessId('opencode');
      draft(session, 'needs approval');
      await session.sendCurrentDraft();
      const answering = session.respondToApproval('apr-ui-1', 'allow_once');
      await session.selectThread(T1);
      settle({ status: 'ok' });
      await answering;
      expect(session.activeThreadId()).toBe(T1);
    } finally {
      session.dispose();
    }
  });

  test('stop and checklist toggles go over AHP; v1 refreshes the revision afterwards', async () => {
    const fake = createStatefulChatIpc();
    const ahp = fakeAhp(true);
    const session = createChatSession(fake.ipc, { ahp: ahp.client });
    session.setRoute('fake');
    try {
      await session.load();
      await session.selectThread(T1);
      await session.toggleChecklistItem('chk-1', 0, true);
      expect(ahp.dispatched.at(-1)).toEqual({
        type: 'toggle_checklist',
        threadId: T1,
        checklistItemId: 'chk-1',
        completed: true,
      });
      expect(session.checklistStale()).toBe(false);
      await session.stopActiveTurn(TURN);
      expect(ahp.dispatched.at(-1)).toEqual({ type: 'abort_turn', threadId: T1 });
      expect(fake.counts.stopTurn).toBe(0);
    } finally {
      session.dispose();
    }
  });

  test('AHP frames trigger a v1 refresh for the active thread; full reload re-hydrates', async () => {
    const fake = createStatefulChatIpc();
    const ahp = fakeAhp(true);
    let opens = 0;
    const openThread = fake.ipc.openThread;
    fake.ipc.openThread = async (...args) => {
      opens += 1;
      return openThread(...args);
    };
    const session = createChatSession(fake.ipc, { ahp: ahp.client });
    session.setRoute('fake');
    try {
      await session.load();
      await session.selectThread(T1);
      const before = opens;
      ahp.emit([
        {
          serverSeq: '1',
          threadId: T1,
          timestamp: 1,
          payload: { kind: 'turn.status', status: 'aborted', endReason: 'error' },
        },
      ]);
      await waitFor(() => expect(opens).toBeGreaterThan(before));
      const afterTurn = opens;
      ahp.fullReload();
      await waitFor(() => expect(opens).toBeGreaterThan(afterTurn));
    } finally {
      session.dispose();
    }
  });
});
