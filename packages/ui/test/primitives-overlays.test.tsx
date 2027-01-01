import { afterEach, describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { createI18n } from '../src/i18n/catalog';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { GlassPopover } from '../src/primitives/overlay/GlassPopover';
import { Menu } from '../src/primitives/overlay/Menu';
import { Sheet } from '../src/primitives/overlay/Sheet';
import { Tooltip } from '../src/primitives/overlay/Tooltip';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import { CATALOGS } from './helpers/catalogs';

function requireItem(items: readonly HTMLButtonElement[], index: number): HTMLButtonElement {
  const item = items[index];
  if (!item) throw new Error(`Expected menuitem at index ${index}`);
  return item;
}

function spyDialogShowModal(): { readonly calls: () => number; readonly restore: () => void } {
  const dialogCtor = (
    window as unknown as {
      HTMLDialogElement?: { prototype?: { showModal?: (...args: unknown[]) => unknown } };
    }
  ).HTMLDialogElement;
  const proto = dialogCtor?.prototype;
  if (!proto || typeof proto.showModal !== 'function') {
    return { calls: () => 0, restore: () => {} };
  }
  const original = proto.showModal;
  let count = 0;
  proto.showModal = function trackedShowModal(...args: unknown[]): unknown {
    count += 1;
    return original.apply(this, args);
  };
  return {
    calls: () => count,
    restore: () => {
      proto.showModal = original;
    },
  };
}

afterEach(() => {
  document.documentElement.lang = 'en';
  delete document.documentElement.dataset.mode;
  delete document.documentElement.dataset.reducedTransparency;
  delete document.documentElement.dataset.reducedMotion;
});

describe('Tooltip', () => {
  test('opens on hover/focus, links aria-describedby only while open, and closes on leave/blur/Escape', () => {
    const changes: boolean[] = [];
    const { getByRole, queryByRole } = render(() => (
      <Tooltip
        id="cmd-palette-tip"
        content="Open command palette (Ctrl+K)"
        onOpenChange={(next) => changes.push(next)}
      >
        {(triggerProps) => (
          <button type="button" {...triggerProps}>
            Command palette
          </button>
        )}
      </Tooltip>
    ));

    const trigger = getByRole('button', { name: 'Command palette' });
    expect(queryByRole('tooltip')).toBeNull();
    expect(trigger.getAttribute('aria-describedby')).toBeNull();

    fireEvent.mouseEnter(trigger);
    const hoveredTip = getByRole('tooltip');
    expect(hoveredTip.id).toBe('cmd-palette-tip');
    expect(hoveredTip.textContent).toContain('Open command palette (Ctrl+K)');
    expect(trigger.getAttribute('aria-describedby')).toBe('cmd-palette-tip');
    expect(changes).toEqual([true]);

    fireEvent.mouseLeave(trigger);
    expect(queryByRole('tooltip')).toBeNull();
    expect(trigger.getAttribute('aria-describedby')).toBeNull();
    expect(changes).toEqual([true, false]);

    fireEvent.focus(trigger);
    expect(trigger.getAttribute('aria-describedby')).toBe(getByRole('tooltip').id);
    fireEvent.blur(trigger);
    expect(queryByRole('tooltip')).toBeNull();

    fireEvent.focus(trigger);
    expect(getByRole('tooltip')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(queryByRole('tooltip')).toBeNull();
    expect(trigger.getAttribute('aria-describedby')).toBeNull();
  });

  test('describes an element it does not wrap while open, and keeps its other descriptions', () => {
    const [open, setOpen] = createSignal(false);
    const [row, setRow] = createSignal<HTMLElement | undefined>(undefined);
    const view = render(() => (
      <>
        <div data-row="a" aria-describedby="hint" />
        <div data-row="b" />
        <Tooltip id="row-path" open={open()} anchorEl={row} content="src/a.ts" />
      </>
    ));
    const rowOf = (name: string) =>
      view.container.querySelector<HTMLElement>(`[data-row="${name}"]`) as HTMLElement;
    const described = () => ['a', 'b'].map((name) => rowOf(name).getAttribute('aria-describedby'));
    setRow(rowOf('a'));
    setOpen(true);
    const { id } = view.getByRole('tooltip');
    expect(described()).toEqual([`hint ${id}`, null]);
    setRow(rowOf('b'));
    expect(described()).toEqual(['hint', id]);
    setOpen(false);
    expect(described()).toEqual(['hint', null]);
  });

  test('respects defaultOpen, controlled open, disabled, loading, and error states', () => {
    const [controlledOpen, setControlledOpen] = createSignal(false);
    const controlledChanges: boolean[] = [];
    const controlled = render(() => (
      <Tooltip
        content="Controlled tooltip"
        open={controlledOpen()}
        onOpenChange={(next) => controlledChanges.push(next)}
      >
        {(triggerProps) => (
          <button type="button" {...triggerProps}>
            Controlled trigger
          </button>
        )}
      </Tooltip>
    ));
    const controlledTrigger = controlled.getByRole('button', { name: 'Controlled trigger' });
    fireEvent.mouseEnter(controlledTrigger);
    expect(controlledChanges).toEqual([true]);
    setControlledOpen(true);
    expect(controlledTrigger.getAttribute('aria-describedby')).toBe(
      controlled.getByRole('tooltip').id,
    );
    setControlledOpen(false);
    expect(controlled.queryByRole('tooltip')).toBeNull();
    controlled.unmount();

    const defaultOpened = render(() => (
      <Tooltip defaultOpen content="Initially visible hint">
        {(triggerProps) => (
          <button type="button" {...triggerProps}>
            Default open trigger
          </button>
        )}
      </Tooltip>
    ));
    const defaultTrigger = defaultOpened.getByRole('button', { name: 'Default open trigger' });
    expect(defaultOpened.getByRole('tooltip')).toBeTruthy();
    fireEvent.keyDown(defaultTrigger, { key: 'Escape' });
    expect(defaultOpened.queryByRole('tooltip')).toBeNull();
    defaultOpened.unmount();

    let disabledCalls = 0;
    const disabledView = render(() => (
      <Tooltip
        disabled
        content="Hidden when disabled"
        onOpenChange={() => {
          disabledCalls += 1;
        }}
      >
        {(triggerProps) => (
          <button type="button" {...triggerProps}>
            Disabled trigger
          </button>
        )}
      </Tooltip>
    ));
    const disabledTrigger = disabledView.getByRole('button', { name: 'Disabled trigger' });
    fireEvent.mouseEnter(disabledTrigger);
    fireEvent.focus(disabledTrigger);
    expect(disabledView.queryByRole('tooltip')).toBeNull();
    expect(disabledCalls).toBe(0);
    disabledView.unmount();

    const statusError = render(() => (
      <Tooltip
        defaultOpen
        loading
        locale="ja"
        content="Checking shortcut binding…"
        error="Shortcut hint unavailable due to conflict."
      >
        {(triggerProps) => (
          <button type="button" {...triggerProps}>
            Status trigger
          </button>
        )}
      </Tooltip>
    ));
    expect(statusError.getByRole('status').textContent).toBe(CATALOGS.ja['primitive.loading']);
    expect(statusError.container.textContent).toContain(
      'Shortcut hint unavailable due to conflict.',
    );
  });
});

describe('Menu', () => {
  test('renders trigger ARIA, menu items, and localized empty state', () => {
    const { getByRole, queryByRole, unmount } = render(() => (
      <Menu
        id="session-actions-menu"
        label="Session actions"
        items={[
          { id: 'rename', label: 'Rename session', shortcut: 'F2' },
          { id: 'duplicate', label: 'Duplicate thread', shortcut: 'Ctrl+D' },
          { id: 'delete', label: 'Delete session', shortcut: 'Del', danger: true },
        ]}
      />
    ));

    const trigger = getByRole('button', { name: 'Session actions' });
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.getAttribute('aria-controls')).toBeNull();
    expect(queryByRole('menu')).toBeNull();

    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(trigger.getAttribute('aria-controls')).toBe('session-actions-menu');

    const items = getByRole('menu').querySelectorAll<HTMLButtonElement>('button[role="menuitem"]');
    expect(items.length).toBe(3);
    expect(items[0]?.tabIndex).toBe(0);
    expect(items[1]?.tabIndex).toBe(-1);
    expect(items[0]?.textContent).toContain('F2');

    fireEvent.click(trigger);
    expect(queryByRole('menu')).toBeNull();
    unmount();

    const emptyView = render(() => (
      <Menu defaultOpen label="Empty actions" locale="zh-Hans" items={[]} />
    ));
    expect(emptyView.getByRole('menu').textContent).toContain(
      CATALOGS['zh-Hans']['primitive.emptyList'],
    );
  });

  test('navigates with keyboard skipping disabled items, restores focus on select/Escape, and closes on outside pointerdown', () => {
    const selected: string[] = [];
    const openChanges: boolean[] = [];

    const { getByRole, queryByRole } = render(() => (
      <div>
        <button type="button">Outside control</button>
        <Menu
          label="Session menu"
          onOpenChange={(next) => openChanges.push(next)}
          items={[
            { id: 'u', label: 'Unavailable', disabled: true, onSelect: () => selected.push('u') },
            { id: 'rename', label: 'Rename', onSelect: () => selected.push('rename') },
            { id: 'l', label: 'Locked', disabled: true, onSelect: () => selected.push('l') },
            { id: 'dup', label: 'Duplicate', onSelect: () => selected.push('dup') },
            { id: 'del', label: 'Delete', danger: true, onSelect: () => selected.push('del') },
            { id: 'a', label: 'Archived', disabled: true, onSelect: () => selected.push('a') },
          ]}
        />
      </div>
    ));

    const outside = getByRole('button', { name: 'Outside control' });
    const trigger = getByRole('button', { name: 'Session menu' });
    trigger.focus();

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const menu = getByRole('menu');
    const getItems = (root: Element = menu) =>
      Array.from(root.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'));

    let items = getItems();
    expect(document.activeElement).toBe(requireItem(items, 1));
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(requireItem(items, 3));
    fireEvent.keyDown(menu, { key: 'End' });
    expect(document.activeElement).toBe(requireItem(items, 4));
    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(requireItem(items, 3));
    fireEvent.keyDown(menu, { key: 'Home' });
    expect(document.activeElement).toBe(requireItem(items, 1));

    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(selected).toEqual([]);

    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    items = getItems(getByRole('menu'));
    expect(document.activeElement).toBe(requireItem(items, 4));
    fireEvent.keyDown(requireItem(items, 4), { key: 'Enter' });
    expect(selected).toEqual(['del']);
    expect(document.activeElement).toBe(trigger);

    fireEvent.keyDown(trigger, { key: 'Enter' });
    items = getItems(getByRole('menu'));
    expect(document.activeElement).toBe(requireItem(items, 1));
    fireEvent.keyDown(requireItem(items, 1), { key: ' ' });
    expect(selected).toEqual(['del', 'rename']);
    expect(document.activeElement).toBe(trigger);

    fireEvent.keyDown(trigger, { key: ' ' });
    expect(getByRole('menu')).toBeTruthy();
    fireEvent.pointerDown(outside);
    expect(queryByRole('menu')).toBeNull();
    expect(openChanges[openChanges.length - 1]).toBe(false);
  });

  test('verifies disabled, loading, error, and controlled open states', () => {
    let calls = 0;
    const disabledView = render(() => (
      <Menu
        disabled
        label="Disabled actions"
        items={[{ id: 'a', label: 'Action A', onSelect: () => (calls += 1) }]}
      />
    ));
    const disabledTrigger = disabledView.getByRole('button', { name: 'Disabled actions' });
    expect(disabledTrigger.hasAttribute('disabled')).toBe(true);
    fireEvent.click(disabledTrigger);
    fireEvent.keyDown(disabledTrigger, { key: 'ArrowDown' });
    expect(disabledView.queryByRole('menu')).toBeNull();
    expect(calls).toBe(0);
    disabledView.unmount();

    const loadingErrorView = render(() => (
      <Menu
        defaultOpen
        loading
        loadingText="Loading menu actions…"
        error="Action list is out of sync."
        label="Status actions"
        items={[
          {
            id: 'disabled-row',
            label: 'Disabled row',
            disabled: true,
            onSelect: () => (calls += 1),
          },
        ]}
      />
    ));
    const disabledItem = loadingErrorView.getByRole('menuitem', { name: 'Disabled row' });
    expect(disabledItem.hasAttribute('disabled')).toBe(true);
    fireEvent.click(disabledItem);
    expect(calls).toBe(0);
    expect(loadingErrorView.getByRole('status').textContent).toContain('Loading menu actions…');
    expect(loadingErrorView.getByRole('alert').textContent).toContain(
      'Action list is out of sync.',
    );
    loadingErrorView.unmount();

    const [isOpen, setIsOpen] = createSignal(false);
    const controlledView = render(() => (
      <Menu
        open={isOpen()}
        onOpenChange={setIsOpen}
        label="Controlled menu"
        items={[{ id: 'one', label: 'One' }]}
      />
    ));
    expect(controlledView.queryByRole('menu')).toBeNull();
    fireEvent.click(controlledView.getByRole('button', { name: 'Controlled menu' }));
    expect(controlledView.getByRole('menu')).toBeTruthy();
  });
});

for (const [name, Overlay] of [['Sheet', Sheet]] as const) {
  describe(name, () => {
    test('renders non-modal <dialog open>, ARIA links, actions, and 4-locale Close label', () => {
      const showModalSpy = spyDialogShowModal();
      try {
        const i18n = createI18n('en');
        const [open, setOpen] = createSignal(false);

        const { container, getByRole, queryByRole } = render(() => (
          <PrimitiveI18nProvider i18n={i18n}>
            <Overlay
              id={`${name.toLowerCase()}-panel`}
              open={open()}
              title={`${name} title`}
              description={`${name} description`}
              onClose={() => setOpen(false)}
              actions={<button type="button">Primary action</button>}
            >
              <p>{name} body</p>
            </Overlay>
          </PrimitiveI18nProvider>
        ));

        expect(queryByRole('dialog')).toBeNull();
        setOpen(true);

        const dialog = container.querySelector('dialog[open]');
        if (!dialog) throw new Error(`Expected open <dialog> for ${name}`);
        expect(showModalSpy.calls()).toBe(0);
        expect(dialog.getAttribute('aria-modal')).toBe('false');

        const labelledBy = dialog.getAttribute('aria-labelledby');
        expect(labelledBy ? document.getElementById(labelledBy)?.textContent : null).toContain(
          `${name} title`,
        );
        const describedBy = dialog.getAttribute('aria-describedby');
        expect(describedBy ? document.getElementById(describedBy)?.textContent : null).toContain(
          `${name} description`,
        );
        expect(dialog.textContent).toContain(`${name} body`);
        expect(getByRole('button', { name: 'Primary action' })).toBeTruthy();

        for (const locale of ['en', 'zh-Hans', 'zh-Hant', 'ja'] as const) {
          i18n.setLocale(locale);
          const closeText = CATALOGS[locale]['primitive.close'];
          const closeButton = Array.from(dialog.querySelectorAll('button')).find(
            (btn) =>
              btn.textContent?.includes(closeText) ||
              btn.getAttribute('aria-label')?.includes(closeText),
          );
          expect(closeButton, `expected localized ${name} close button for ${locale}`).toBeTruthy();
        }
      } finally {
        showModalSpy.restore();
      }

      const noDescView = render(() => (
        <Overlay open title="Minimal" closeLabel="Dismiss panel" onClose={() => {}} />
      ));
      expect(
        noDescView.container.querySelector('dialog[open]')?.getAttribute('aria-describedby'),
      ).toBeNull();
      expect(noDescView.getByRole('button', { name: 'Dismiss panel' })).toBeTruthy();
    });

    test('dismisses on Escape and Close button with explicit/implicit focus restoration and respects closeOnEscape=false', () => {
      const [open, setOpen] = createSignal(false);
      let closeCount = 0;
      let triggerButton: HTMLButtonElement | undefined;

      const { getByRole, unmount } = render(() => (
        <div>
          <button
            type="button"
            ref={(el) => {
              triggerButton = el;
            }}
            onClick={() => setOpen(true)}
          >
            Open panel
          </button>
          <Overlay
            open={open()}
            title={`${name} title`}
            triggerEl={triggerButton ?? null}
            onClose={() => {
              closeCount += 1;
              setOpen(false);
            }}
          >
            <button type="button">Inside panel</button>
          </Overlay>
        </div>
      ));

      const trigger = getByRole('button', { name: 'Open panel' });
      trigger.focus();
      fireEvent.click(trigger);

      getByRole('button', { name: 'Inside panel' }).focus();
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(closeCount).toBe(1);
      expect(open()).toBe(false);
      expect(document.activeElement).toBe(trigger);

      fireEvent.click(trigger);
      fireEvent.click(getByRole('button', { name: CATALOGS.en['primitive.close'] }));
      expect(closeCount).toBe(2);
      expect(document.activeElement).toBe(trigger);
      unmount();

      const [implicitOpen, setImplicitOpen] = createSignal(false);
      let implicitTrigger!: HTMLButtonElement;
      const implicitView = render(() => (
        <div>
          <button
            type="button"
            ref={(el) => {
              implicitTrigger = el;
            }}
          >
            Prior focus target
          </button>
          <Overlay open={implicitOpen()} title="Implicit" onClose={() => setImplicitOpen(false)}>
            <button type="button">Panel action</button>
          </Overlay>
        </div>
      ));
      implicitTrigger.focus();
      setImplicitOpen(true);
      implicitView.getByRole('button', { name: 'Panel action' }).focus();
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(implicitOpen()).toBe(false);
      expect(document.activeElement).toBe(implicitTrigger);
      implicitView.unmount();

      let blockedCloseCalls = 0;
      render(() => (
        <Overlay
          open
          closeOnEscape={false}
          title="Pinned"
          onClose={() => {
            blockedCloseCalls += 1;
          }}
        />
      ));
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(blockedCloseCalls).toBe(0);
    });

    test('renders disabled/loading/error states and never blocks concurrent streaming or workspace clicks (R9)', () => {
      const stateView = render(() => (
        <Overlay
          open
          disabled
          loading
          loadingText="Loading panel…"
          error="Panel load failed."
          title="State panel"
          onClose={() => {}}
        />
      ));
      expect(stateView.container.querySelector('dialog[open]')?.getAttribute('aria-disabled')).toBe(
        'true',
      );
      expect(stateView.getByRole('status').textContent).toContain('Loading panel…');
      expect(stateView.getByRole('alert').textContent).toContain('Panel load failed.');
      stateView.unmount();

      const [streamText, setStreamText] = createSignal('chunk-0');
      const [open, setOpen] = createSignal(true);
      let workspaceClicks = 0;
      let closeCalls = 0;

      const { container, getByRole, getByTestId } = render(() => (
        <div>
          <section data-testid="workspace">
            <p data-testid="stream-output">{streamText()}</p>
            <button type="button" onClick={() => (workspaceClicks += 1)}>
              Workspace action
            </button>
          </section>
          <Overlay
            open={open()}
            title="Live panel"
            onClose={() => {
              closeCalls += 1;
              setOpen(false);
            }}
          >
            <p>Non-modal body</p>
          </Overlay>
        </div>
      ));

      const dialog = container.querySelector('dialog[open]');
      expect(dialog?.getAttribute('aria-modal')).toBe('false');
      expect(document.querySelectorAll('[inert]').length).toBe(0);

      setStreamText('chunk-0 chunk-1');
      expect(getByTestId('stream-output').textContent).toBe('chunk-0 chunk-1');
      fireEvent.click(getByRole('button', { name: 'Workspace action' }));
      expect(workspaceClicks).toBe(1);
      expect(closeCalls).toBe(0);
      expect(container.querySelector('dialog[open]')).toBe(dialog);

      document.documentElement.dataset.reducedTransparency = 'true';
      document.documentElement.dataset.mode = 'hc';
      setStreamText('chunk-0 chunk-1 chunk-2');
      expect(getByTestId('stream-output').textContent).toBe('chunk-0 chunk-1 chunk-2');
      expect(container.querySelector('dialog[open]')).toBe(dialog);
    });
  });
}

describe('GlassPopover retained origin bloom', () => {
  interface FakeAnim {
    readonly el: HTMLElement;
    readonly name: string;
    cancelled: boolean;
    playState: AnimationPlayState;
    onfinish: (() => void) | null;
    finish(): void;
  }
  const MID: Record<string, string> = { opacity: '0.5', transform: 'scale(0.97)' };
  let anims: FakeAnim[] = [];
  let restore: (() => void) | undefined;

  const flushMicrotasks = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  };
  const finishAll = async (): Promise<void> => {
    for (const anim of anims.filter((a) => !a.cancelled && a.onfinish)) anim.finish();
    await flushMicrotasks();
  };

  function installFakeWaapi(): void {
    anims = [];
    const { EventTarget: eventTarget, getComputedStyle: computedStyle } = globalThis;
    restore = () => {
      globalThis.EventTarget = eventTarget;
      globalThis.getComputedStyle = computedStyle;
      Object.defineProperty(HTMLElement.prototype, 'animate', {
        value: undefined,
        writable: true,
        configurable: true,
      });
    };
    globalThis.EventTarget = Object.getPrototypeOf(Node.prototype).constructor;
    globalThis.getComputedStyle = (el, pseudo) => {
      const style = computedStyle(el, pseudo);
      return new Proxy(style, {
        get(target, prop, receiver) {
          if (prop !== 'getPropertyValue') return Reflect.get(target, prop, receiver);
          return (name: string) => {
            const active = anims.some(
              (a) => a.el === el && a.name === name && a.playState === 'running',
            );
            return (active ? MID[name] : undefined) ?? target.getPropertyValue(name);
          };
        },
      });
    };
    Object.defineProperty(HTMLElement.prototype, 'animate', {
      configurable: true,
      writable: true,
      value(this: HTMLElement, keyframes: Record<string, unknown>) {
        const name = Object.keys(keyframes).find((k) => k !== 'offset' && k !== 'easing') ?? '';
        const anim = {
          el: this,
          name,
          cancelled: false,
          onfinish: null as (() => void) | null,
          playState: 'running' as AnimationPlayState,
          currentTime: 0,
          startTime: 0,
          playbackRate: 1,
          effect: { getComputedTiming: () => ({ duration: 200 }), updateTiming: () => {} },
          play() {},
          pause() {},
          finish() {
            anim.playState = 'finished';
            anim.onfinish?.();
          },
          cancel() {
            anim.cancelled = true;
            anim.playState = 'idle';
          },
        };
        anims.push(anim);
        return anim;
      },
    });
  }

  afterEach(() => {
    restore?.();
    restore = undefined;
  });

  function renderPopover() {
    const [open, setOpen] = createSignal(false);
    const view = render(() => (
      <GlassPopover open={open()} onClose={() => setOpen(false)} ariaLabel="Bloom">
        <button type="button">item</button>
      </GlassPopover>
    ));
    const surface = (): HTMLElement | null =>
      document.querySelector<HTMLElement>('[data-popover-surface="true"][aria-label="Bloom"]');
    return { ...view, open, setOpen, surface };
  }

  test('keeps the same inert surface through exit, reverses on reopen, disposes after the last exit', async () => {
    installFakeWaapi();
    const { setOpen, surface, unmount } = renderPopover();

    setOpen(true);
    await flushMicrotasks();
    const el = surface();
    expect(el).not.toBeNull();
    expect(el?.hasAttribute('data-origin-bloom')).toBe(false);
    await finishAll();
    el?.style.setProperty('pointer-events', 'auto');

    setOpen(false);
    await flushMicrotasks();
    expect(surface()).toBe(el);
    expect(el?.hasAttribute('inert')).toBe(true);
    expect(el?.getAttribute('data-exiting')).toBe('true');
    expect(el?.getAttribute('data-motion-bloom')).toBe('true');
    expect(el?.style.pointerEvents).toBe('none');

    setOpen(true);
    await flushMicrotasks();
    expect(surface()).toBe(el);
    expect(el?.hasAttribute('inert')).toBe(false);
    expect(el?.hasAttribute('data-exiting')).toBe(false);
    expect(el?.style.pointerEvents).toBe('auto');
    await finishAll();
    expect(surface()).toBe(el);

    setOpen(false);
    await flushMicrotasks();
    expect(surface()).toBe(el);
    await finishAll();
    expect(surface()).toBeNull();
    expect(el?.isConnected).toBe(false);

    setOpen(true);
    await flushMicrotasks();
    const reopened = surface();
    expect(reopened).not.toBeNull();
    expect(reopened).not.toBe(el);
    unmount();
  });

  test('without WAAPI the surface unmounts as soon as it closes', async () => {
    const { setOpen, surface, unmount } = renderPopover();
    setOpen(true);
    await flushMicrotasks();
    expect(surface()).not.toBeNull();
    setOpen(false);
    await flushMicrotasks();
    expect(surface()).toBeNull();
    unmount();
  });
});

describe('GlassPopover window blur', () => {
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  };

  async function renderOpenPopover(dismissOnWindowBlur?: boolean) {
    const { GlassPopover } = await import('../src/primitives/overlay/GlassPopover');
    let closes = 0;
    const view = render(() => (
      <GlassPopover
        open
        onClose={() => {
          closes += 1;
        }}
        ariaLabel="Blur"
        originBloom={false}
        {...(dismissOnWindowBlur === undefined ? {} : { dismissOnWindowBlur })}
      >
        <button type="button">item</button>
      </GlassPopover>
    ));
    await settle();
    return { ...view, closes: () => closes };
  }

  test('a window blur dismisses by default', async () => {
    const { closes, unmount } = await renderOpenPopover();
    window.dispatchEvent(new window.Event('blur'));
    expect(closes()).toBe(1);
    unmount();
  });

  test('dismissOnWindowBlur={false} survives a window blur but still closes on Escape', async () => {
    const { closes, unmount } = await renderOpenPopover(false);
    window.dispatchEvent(new window.Event('blur'));
    expect(closes()).toBe(0);
    expect(
      document.querySelector('[data-popover-surface="true"][aria-label="Blur"]'),
    ).not.toBeNull();
    // Focus coming back re-positions the surface; it must not close it either.
    window.dispatchEvent(new window.Event('focus'));
    expect(closes()).toBe(0);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(closes()).toBe(1);
    unmount();
  });
});
