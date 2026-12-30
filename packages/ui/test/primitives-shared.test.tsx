import { describe, expect, test } from 'bun:test';
import { render } from '@solidjs/testing-library';
import { createI18n } from '../src/i18n/catalog';
import type { SupportedLocale } from '../src/i18n/types';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import {
  clampFloatingPopover,
  createPrimitiveId,
  PrimitiveErrorNote,
  PrimitiveI18nProvider,
  PrimitiveStatusNote,
  usePrimitiveTranslate,
} from '../src/primitives/shared';
import {
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  ElevatedIcon,
  ErrorIcon,
  InfoIcon,
  NeutralIcon,
  SpinnerIcon,
  SuccessIcon,
  WarningIcon,
} from '../src/primitives/shared-icons';
import { CATALOGS } from './helpers/catalogs';

const ICONS = [
  ['SpinnerIcon', SpinnerIcon],
  ['WarningIcon', WarningIcon],
  ['ErrorIcon', ErrorIcon],
  ['InfoIcon', InfoIcon],
  ['SuccessIcon', SuccessIcon],
  ['ElevatedIcon', ElevatedIcon],
  ['NeutralIcon', NeutralIcon],
  ['CloseIcon', CloseIcon],
  ['CheckIcon', CheckIcon],
  ['ChevronDownIcon', ChevronDownIcon],
] as const;

describe('PrimitiveI18nProvider and usePrimitiveTranslate', () => {
  test('translates reactively across all four supported locales inside the provider', () => {
    const i18n = createI18n('en');

    function Probe() {
      const t = usePrimitiveTranslate();
      return (
        <>
          <span data-testid="close">{t('primitive.close')}</span>
          <span data-testid="warning">{t('badge.warningLabel')}</span>
        </>
      );
    }

    const { getByTestId } = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <Probe />
      </PrimitiveI18nProvider>
    ));

    for (const locale of ['en', 'zh-Hans', 'zh-Hant', 'ja'] as const) {
      i18n.setLocale(locale);
      expect(getByTestId('close').textContent).toBe(CATALOGS[locale]['primitive.close']);
      expect(getByTestId('warning').textContent).toBe(CATALOGS[locale]['badge.warningLabel']);
    }
  });

  test('prefers the locale accessor prop over the document lang outside any provider', () => {
    document.documentElement.lang = 'ja';
    const [locale, setLocale] = createSignal<SupportedLocale | undefined>('zh-Hans');

    function Probe() {
      const t = usePrimitiveTranslate(locale);
      return <span data-testid="close">{t('primitive.close')}</span>;
    }

    const { getByTestId } = render(() => <Probe />);
    expect(getByTestId('close').textContent).toBe(CATALOGS['zh-Hans']['primitive.close']);

    setLocale('ja');
    expect(getByTestId('close').textContent).toBe(CATALOGS.ja['primitive.close']);
  });

  test('resolves document lang and falls back to English for unsupported locales', () => {
    function Probe() {
      const t = usePrimitiveTranslate();
      return <span data-testid="close">{t('primitive.close')}</span>;
    }

    document.documentElement.lang = 'zh-TW';
    const resolved = render(() => <Probe />);
    expect(resolved.getByTestId('close').textContent).toBe(CATALOGS['zh-Hant']['primitive.close']);
    resolved.unmount();

    document.documentElement.lang = 'fr-FR';
    const fallback = render(() => <Probe />);
    expect(fallback.getByTestId('close').textContent).toBe(CATALOGS.en['primitive.close']);
  });
});

describe('createPrimitiveId', () => {
  test('returns explicit id verbatim and generates unique prefixed ids', () => {
    expect(createPrimitiveId('input', 'custom-id')).toBe('custom-id');

    const first = createPrimitiveId('list');
    const second = createPrimitiveId('list');
    expect(first).toMatch(/^ura-list-[1-9][0-9]*$/);
    expect(second).toMatch(/^ura-list-[1-9][0-9]*$/);
    expect(second).not.toBe(first);
    expect(createPrimitiveId('menu')).toMatch(/^ura-menu-[1-9][0-9]*$/);
  });
});

describe('primitive icon set', () => {
  test('renders every icon as an aria-hidden inline svg', () => {
    for (const [name, Icon] of ICONS) {
      const { container, unmount } = render(() => <Icon />);
      const svg = container.querySelector('svg');
      expect(svg, `${name} should render an inline svg`).toBeTruthy();
      expect(svg?.getAttribute('aria-hidden')).toBe('true');
      unmount();
    }
  });
});

describe('PrimitiveStatusNote and PrimitiveErrorNote', () => {
  test('PrimitiveStatusNote renders localized loading fallback or explicit text', () => {
    document.documentElement.lang = 'en';
    const loadingView = render(() => <PrimitiveStatusNote loading />);
    const status = loadingView.getByRole('status');
    expect(status.querySelector('svg')).toBeTruthy();
    expect(status.textContent).toBe(CATALOGS.en['primitive.loading']);
    loadingView.unmount();

    const jaView = render(() => <PrimitiveStatusNote loading locale="ja" />);
    expect(jaView.getByRole('status').textContent).toBe(CATALOGS.ja['primitive.loading']);
    jaView.unmount();

    const textView = render(() => (
      <PrimitiveStatusNote id="scan-note" text="Scanning theme files" />
    ));
    const textStatus = textView.getByRole('status');
    expect(textStatus.id).toBe('scan-note');
    expect(textStatus.textContent).toContain('Scanning theme files');
    expect(textStatus.querySelector('svg')).toBeNull();
  });

  test('PrimitiveErrorNote renders role=alert with id, icon, and message', () => {
    const { getByRole } = render(() => (
      <PrimitiveErrorNote id="import-error" message="Theme import failed" />
    ));
    const alert = getByRole('alert');
    expect(alert.id).toBe('import-error');
    expect(alert.textContent).toContain('Theme import failed');
    expect(alert.querySelector('svg')).toBeTruthy();
  });
});

describe('clampFloatingPopover', () => {
  test('clamps a right-overflowing popover inside the viewport and clipping ancestor bounds', () => {
    const originalWidth = window.innerWidth;
    const originalHeight = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 800 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 600 });

    const container = document.createElement('div');
    container.style.overflowX = 'hidden';
    container.style.overflowY = 'hidden';
    const panel = document.createElement('div');
    container.appendChild(panel);
    document.body.appendChild(container);

    container.getBoundingClientRect = () =>
      ({
        left: 400,
        top: 0,
        right: 800,
        bottom: 600,
        width: 400,
        height: 600,
        x: 400,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    panel.getBoundingClientRect = () =>
      ({
        left: 700,
        top: 40,
        right: 920,
        bottom: 340,
        width: 220,
        height: 300,
        x: 700,
        y: 40,
        toJSON: () => ({}),
      }) as DOMRect;

    try {
      clampFloatingPopover(panel);
      expect(panel.style.transform).toBe('translateX(-128px)');
    } finally {
      container.remove();
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalHeight });
    }
  });
});
