import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { fireEvent, render, waitFor } from '@solidjs/testing-library';
import {
  type AppearanceState,
  DEFAULT_APPEARANCE_SETTINGS,
  encodeMessage,
  PROTOCOL_VERSION,
} from '@usagii/shared';
import { AppShell, createNoopQualificationIpc } from '../src/AppShell';
import { createI18n } from '../src/i18n/catalog';
import {
  createEngineIpc,
  type PayloadOf,
  type QualificationSessionIpc,
} from '../src/lib/engine-ipc';
import { startThemeController } from '../src/theme/apply-theme';
import type { MediaQueryPort } from '../src/theme/media-queries';
import { createFakeAppearanceIpc } from './helpers/appearance-ipc';

function createFakeMediaPort(overrides?: {
  forcedColors?: boolean;
  contrastMore?: boolean;
  reducedMotion?: boolean;
  reducedTransparency?: boolean;
}): MediaQueryPort {
  return {
    matchMedia(query: string) {
      const matches =
        (query.includes('forced-colors') && (overrides?.forcedColors ?? false)) ||
        (query.includes('prefers-contrast') && (overrides?.contrastMore ?? false)) ||
        (query.includes('prefers-reduced-motion') && (overrides?.reducedMotion ?? false)) ||
        (query.includes('prefers-reduced-transparency') &&
          (overrides?.reducedTransparency ?? false));
      return {
        matches,
        media: query,
        addEventListener() {},
        removeEventListener() {},
      };
    },
  };
}

const cleanups: Array<() => void> = [];
beforeEach(() => {
  window.localStorage.removeItem('usagii.layout.v1');
});

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

describe('accessibility and CJK overrides, and backup and update IPC wiring', () => {
  test('verifies high-contrast, reduce-motion, reduce-transparency, forced-colors, and 4 locales in AppShell', async () => {
    const root = document.createElement('div');
    const state: AppearanceState = {
      settings: {
        ...DEFAULT_APPEARANCE_SETTINGS,
        reduceMotion: 'on',
        highContrast: 'on',
        reduceTransparency: true,
      },
      themes: [],
    };
    const controller = startThemeController(
      root,
      state,
      createFakeMediaPort({
        forcedColors: true,
        contrastMore: true,
        reducedMotion: true,
        reducedTransparency: true,
      }),
      () => {},
    );
    cleanups.push(() => controller.dispose());
    expect(root.getAttribute('data-mode')).toBe('hc');
    expect(root.getAttribute('data-reduced-motion')).toBe('true');
    expect(root.getAttribute('data-reduced-transparency')).toBe('true');
    expect(root.getAttribute('data-forced-colors')).toBe('true');

    const appearanceIpc = createFakeAppearanceIpc(state);

    for (const locale of ['en', 'ja', 'zh-Hans', 'zh-Hant'] as const) {
      const i18n = createI18n(locale);
      const view = render(() => (
        <AppShell
          ipc={appearanceIpc}
          pickFile={async () => null}
          mediaPort={createFakeMediaPort()}
          themeRoot={root}
          locale={locale}
        />
      ));
      const settingsBtn = view.getByRole('button', { name: i18n.t('shell.view.settings') });
      fireEvent.click(settingsBtn);
      await waitFor(() =>
        expect(view.getByRole('tab', { name: i18n.t('updates.page.title') })).toBeTruthy(),
      );
      fireEvent.click(view.getByRole('tab', { name: i18n.t('updates.page.title') }));
      await waitFor(() => expect(view.getByText(i18n.t('updates.page.description'))).toBeTruthy());
      view.unmount();
    }
  });

  test('exercises createEngineIpc M10 wire methods and createNoopQualificationIpc', async () => {
    const noop = createNoopQualificationIpc();
    expect((await noop.getQualificationStatus()).schemaVersion).toBe(11);
    expect((await noop.createBackup({ backupId: 'b1', targetDir: 'C:/tmp' })).allowed).toBe(true);
    expect(
      (
        await noop.restoreBackup({
          backupId: 'b1',
          targetDbPath: 'C:/tmp/out.db',
          currentSchemaVersion: 11,
          allowCleanTarget: false,
        })
      ).allowed,
    ).toBe(false);
    expect(
      (
        await noop.stageUpdate({
          updateId: 'u1',
          targetVersion: '0.2.0',
          protocolVersion: 1,
          artifactBytesBase64: 'dGVzdA==',
          artifactSha256: 'a'.repeat(64),
          signatureBase64: 'c2ln',
          publicKeyPem: 'key',
          activeJobCount: 1,
          deferUntilDrain: true,
        })
      ).updateState?.status,
    ).toBe('deferred_until_drain');
    expect(
      (
        await noop.runBenchmark({
          benchmarkId: 'bm1',
          corpusDocs: 100,
          streamCount: 6,
          tokensPerStream: 50,
        })
      ).allowed,
    ).toBe(true);

    const engineIpc = createEngineIpc(async (_cmd, args) => {
      const frame = JSON.parse(String(args?.rawJson));
      const reply = (type: string, payload: unknown) =>
        encodeMessage({ v: PROTOCOL_VERSION, id: frame.id, type, payload } as never);
      switch (frame.type) {
        case 'qualification.status':
          return reply('qualification.status.result', await noop.getQualificationStatus());
        case 'backup.create':
          return reply('backup.create.result', await noop.createBackup(frame.payload));
        case 'backup.restore':
          return reply('backup.restore.result', await noop.restoreBackup(frame.payload));
        case 'update.stage':
          return reply('update.result', await noop.stageUpdate(frame.payload));
        case 'benchmark.run':
          return reply('benchmark.result', await noop.runBenchmark(frame.payload));
        default:
          throw new Error(`unexpected ${frame.type}`);
      }
    });

    expect((await engineIpc.getQualificationStatus()).protocolVersion).toBe(1);
    expect((await engineIpc.createBackup({ backupId: 'b2', targetDir: 'C:/tmp' })).allowed).toBe(
      true,
    );
    expect(
      (
        await engineIpc.restoreBackup({
          backupId: 'b2',
          targetDbPath: 'C:/tmp/r.db',
          currentSchemaVersion: 11,
          allowCleanTarget: false,
        })
      ).blocker,
    ).toBe('backup_not_found');
    expect(
      (
        await engineIpc.stageUpdate({
          updateId: 'u2',
          targetVersion: '0.2.0',
          protocolVersion: 1,
          artifactBytesBase64: 'dGVzdA==',
          artifactSha256: 'a'.repeat(64),
          signatureBase64: 'c2ln',
          publicKeyPem: 'key',
          activeJobCount: 0,
          deferUntilDrain: false,
        })
      ).allowed,
    ).toBe(false);
    expect(
      (
        await engineIpc.runBenchmark({
          benchmarkId: 'bm2',
          corpusDocs: 100,
          streamCount: 6,
          tokensPerStream: 50,
        })
      ).report.benchmarkId,
    ).toBe('bm2');
  });
});
