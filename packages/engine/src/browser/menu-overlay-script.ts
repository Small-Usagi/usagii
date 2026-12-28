import type { BrowserMenuAnchor, BrowserMenuEntry, BrowserMenuTheme } from '@usagii/shared';

/**
 * Pure helper building the isolated-world mount/open expression for a Tier 1 Closed Shadow DOM
 * `popover="manual"` menu. Exported for unit tests.
 */
export function buildTier1MenuMountExpression(input: {
  readonly bindingName: string;
  readonly menuToken: number;
  readonly anchor: BrowserMenuAnchor;
  readonly items: readonly BrowserMenuEntry[];
  readonly theme: BrowserMenuTheme;
  readonly ariaLabel: string;
  readonly initialFocus: 'first' | 'last' | 'none';
}): string {
  const payloadJson = JSON.stringify(input);
  return `((cfg) => {
    const ROOT_KEY = '__ura_chrome_menu_state_v1__';
    const g = globalThis;
    const prev = g[ROOT_KEY];
    if (prev && typeof prev.cleanup === 'function') {
      try { prev.cleanup(); } catch {}
    }

    const doc = document;
    const root = doc.documentElement;
    if (!root) return { ok: false, reason: 'no_document_element' };

    const emit = (detail) => {
      const fn = g[cfg.bindingName];
      if (typeof fn === 'function') {
        try { fn(JSON.stringify({ menuToken: cfg.menuToken, ...detail })); } catch {}
      }
    };

    let host = doc.querySelector('[data-ura-chrome-menu-host="true"]');
    let state = prev;
    let shadow = state && state.host === host ? state.shadow : null;
    if (!host || !shadow) {
      if (host && host.parentNode) host.parentNode.removeChild(host);
      host = doc.createElement('div');
      host.setAttribute('data-ura-chrome-menu-host', 'true');
      host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;background:transparent;border:0;margin:0;padding:0;';
      shadow = host.attachShadow({ mode: 'closed' });
      root.appendChild(host);
    }

    const t = cfg.theme;
    const a = cfg.anchor;
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(\`
      /* Important rules in a shadow tree beat the page's, so its CSS cannot hide or restyle the menu. */
      :host {
        all: initial !important; position: fixed !important; inset: 0 !important; display: block !important;
        pointer-events: none !important; z-index: 2147483647 !important; color-scheme: \${t.colorScheme} !important;
      }
      .ura-menu {
        box-sizing: border-box;
        position: fixed;
        inset: auto;
        right: \${a.right}px;
        top: \${a.top}px;
        margin: 0;
        padding: 6px;
        border: 1px solid \${t.border};
        border-radius: 14px;
        background: \${t.bg};
        color: \${t.fgPrimary};
        font-family: \${t.fontFamily};
        font-size: 13px;
        line-height: 1.25;
        backdrop-filter: blur(22px) saturate(155%);
        -webkit-backdrop-filter: blur(22px) saturate(155%);
        box-shadow: none;
        width: min(\${a.maxWidth}px, calc(100vw - 16px));
        max-height: min(\${a.maxHeight}px, calc(100vh - 16px));
        overflow-y: auto;
        overscroll-behavior: contain;
        pointer-events: auto;
        outline: none;
        transform-origin: top right;
        animation: \${t.reducedMotion ? 'none' : 'uraMenuBloom 300ms cubic-bezier(0.18, 1.18, 0.32, 1) both'};
      }
      @keyframes uraMenuBloom {
        from { opacity: 0; transform: scale(0.9); }
        to { opacity: 1; transform: scale(1.00001); }
      }
      @media (prefers-reduced-motion: reduce) {
        .ura-menu { animation: none !important; }
      }
      .ura-section { padding: 6px 8px 4px; font-size: 11px; font-weight: 500; color: \${t.fgMuted}; user-select: none; }
      .ura-sep { height: 1px; margin: 4px 6px; background: \${t.border}; border: 0; }
      .ura-item {
        box-sizing: border-box; width: 100%; display: flex; align-items: center; justify-content: space-between;
        gap: 8px; min-height: 30px; padding: 6px 8px; border: 0; border-radius: 8px; background: transparent;
        color: \${t.fgPrimary}; font: inherit; font-weight: 500; text-align: left; cursor: pointer; outline: none;
      }
      .ura-item:hover:not(:disabled), .ura-item:focus-visible:not(:disabled) { background: \${t.elementFillHover}; }
      .ura-item:focus-visible { box-shadow: inset 0 0 0 2px \${t.focusRing}; }
      .ura-item[aria-checked="true"] { background: \${t.accentSubtle}; }
      .ura-item[data-danger="true"] { color: #c93b3b; }
      .ura-item:disabled { opacity: 0.45; cursor: default; }
      .ura-item-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .ura-item-meta { flex: 0 0 auto; font-family: \${t.codeFontFamily}; font-size: 11px; color: \${t.fgMuted}; }
      .ura-radio-dot { width: 8px; height: 8px; border-radius: 9999px; background: \${t.accentSolid}; flex: 0 0 auto; }
    \`);
    shadow.adoptedStyleSheets = [sheet];
    shadow.replaceChildren();

    const menu = doc.createElement('div');
    menu.className = 'ura-menu';
    menu.setAttribute('popover', 'manual');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', cfg.ariaLabel);
    menu.setAttribute('tabindex', '-1');

    const buttons = [];
    for (const entry of cfg.items) {
      if (entry.kind === 'separator') {
        const sep = doc.createElement('hr');
        sep.className = 'ura-sep';
        sep.setAttribute('role', 'separator');
        menu.appendChild(sep);
        continue;
      }
      if (entry.kind === 'section') {
        const sec = doc.createElement('div');
        sec.className = 'ura-section';
        sec.textContent = entry.label;
        menu.appendChild(sec);
        continue;
      }
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'ura-item';
      btn.setAttribute('role', entry.kind === 'radio' ? 'menuitemradio' : 'menuitem');
      btn.setAttribute('data-item-id', entry.id);
      if (entry.kind === 'radio') btn.setAttribute('aria-checked', entry.checked ? 'true' : 'false');
      if (entry.disabled) btn.disabled = true;
      if (entry.kind === 'item' && entry.danger) btn.setAttribute('data-danger', 'true');

      const labelSpan = doc.createElement('span');
      labelSpan.className = 'ura-item-label';
      labelSpan.textContent = entry.label;
      btn.appendChild(labelSpan);

      if (entry.kind === 'radio' && entry.checked) {
        const dot = doc.createElement('span');
        dot.className = 'ura-radio-dot';
        dot.setAttribute('aria-hidden', 'true');
        btn.appendChild(dot);
      } else if (entry.kind === 'item' && (entry.shortcut || entry.detail)) {
        const meta = doc.createElement('span');
        meta.className = 'ura-item-meta';
        meta.textContent = entry.shortcut || entry.detail || '';
        btn.appendChild(meta);
      }

      btn.addEventListener('click', (ev) => {
        if (!ev.isTrusted) return;
        ev.preventDefault();
        ev.stopPropagation();
        if (btn.disabled) return;
        closeLocal();
        emit({ kind: 'select', itemId: entry.id, restoreFocus: true });
      });

      menu.appendChild(btn);
      if (!entry.disabled) buttons.push(btn);
    }

    shadow.appendChild(menu);

    let closed = false;
    const closeLocal = () => {
      if (closed) return;
      closed = true;
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onBlur);
      try { if (menu.matches && menu.matches(':popover-open')) menu.hidePopover(); } catch {}
      shadow.replaceChildren();
    };

    const focusAt = (index) => {
      if (buttons.length === 0) return;
      const target = buttons[(index + buttons.length) % buttons.length];
      if (target) target.focus();
    };

    // The page can dispatch events of its own on window: only real input may drive the menu.
    const onPointerDown = (ev) => {
      if (!ev.isTrusted) return;
      const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [];
      if (path.includes(menu)) return;
      closeLocal();
      emit({ kind: 'dismiss', reason: 'outside_pointer', restoreFocus: false });
    };

    const onBlur = (ev) => {
      if (!ev.isTrusted) return;
      closeLocal();
      emit({ kind: 'dismiss', reason: 'blur', restoreFocus: false });
    };

    const onKeyDown = (ev) => {
      if (!ev.isTrusted) return;
      const key = ev.key;
      if (key === 'Escape') {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        closeLocal();
        emit({ kind: 'dismiss', reason: 'escape', restoreFocus: true });
        return;
      }
      if (key === 'Tab') {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        closeLocal();
        emit({ kind: 'dismiss', reason: 'tab', restoreFocus: false });
        return;
      }
      const active = shadow.activeElement;
      const idx = buttons.indexOf(active);
      if (key === 'ArrowDown') {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        focusAt(idx < 0 ? 0 : idx + 1);
      } else if (key === 'ArrowUp') {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        focusAt(idx <= 0 ? buttons.length - 1 : idx - 1);
      } else if (key === 'Home') {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        focusAt(0);
      } else if (key === 'End') {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        focusAt(buttons.length - 1);
      } else if ((key === 'Enter' || key === ' ') && idx >= 0) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        const itemId = buttons[idx].getAttribute('data-item-id');
        if (itemId) {
          closeLocal();
          emit({ kind: 'select', itemId, restoreFocus: true });
        }
      }
    };

    try { if (menu.matches && menu.matches(':popover-open')) menu.hidePopover(); } catch {}
    try { menu.showPopover(); } catch {}

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onBlur);

    if (cfg.initialFocus === 'first' && buttons.length > 0) buttons[0].focus();
    else if (cfg.initialFocus === 'last' && buttons.length > 0) buttons[buttons.length - 1].focus();
    else menu.focus();

    g[ROOT_KEY] = { host, shadow, cleanup: closeLocal };
    return { ok: true };
  })(${payloadJson})`;
}

/** Pure helper building the isolated-world unmount expression. */
export function buildTier1MenuCloseExpression(): string {
  return `(() => {
    const ROOT_KEY = '__ura_chrome_menu_state_v1__';
    const state = globalThis[ROOT_KEY];
    if (state && typeof state.cleanup === 'function') {
      try { state.cleanup(); } catch {}
    }
    return { ok: true };
  })()`;
}
