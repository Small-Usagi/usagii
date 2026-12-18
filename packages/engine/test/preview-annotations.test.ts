import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  AnnotationShape,
  CssSpaceRect,
  DomAccessibilityNode,
  FrozenFrameMetadata,
  LocatorCandidate,
} from '@usagii/shared';
import {
  computeBoundingNormalizedRect,
  cssSpaceToNormalized,
  extractStableLocators,
  imageToNormalized,
  normalizedToCssSpace,
  normalizedToImage,
  projectAnnotationShapeToCss,
  transformAnnotationShapeToNormalized,
} from '../src/preview/annotation-coords';
import {
  buildAnnotationSendPreview,
  createProfileAnnotationStore,
} from '../src/preview/annotation-store';
import { createPreviewBlobPort, type FsPort } from '../src/preview/artifact-port';

const FRAME_MIXED_DPI: FrozenFrameMetadata = {
  targetId: 'preview-1',
  frameId: 'frame-main',
  navigationGeneration: 3,
  pageUrl: 'http://127.0.0.1:4173/checkout',
  viewportWidthCss: 1000,
  viewportHeightCss: 800,
  imageWidthPx: 2500,
  imageHeightPx: 2000,
  scrollX: 120,
  scrollY: 480,
  zoom: 1.25,
  deviceScaleFactor: 2,
  hostDpiScale: 1.5,
  screenshotHash: 'a'.repeat(64),
  capturedAt: 1_763_000_000_000,
};

function makeMemoryFsPort(): { fs: FsPort; corrupt: (digest: string) => void } {
  const map = new Map<string, Uint8Array>();
  const ops: string[] = [];
  return {
    corrupt(digest) {
      const buf = map.get(digest);
      if (buf) buf.fill(0xff);
    },
    fs: {
      writeTempAndRename(bytes, name) {
        ops.push(`temp:${name}`);
        const hasher = new Bun.CryptoHasher('sha256');
        hasher.update(bytes);
        const digest = hasher.digest('hex');
        map.set(digest, bytes.slice());
        ops.push(`rename:${digest}`);
        return { ok: true, path: `mem://${digest}` };
      },
      read(digest) {
        ops.push(`read:${digest}`);
        return map.get(digest);
      },
      operations: () => ops,
    },
  };
}

async function errorCodeOf(run: () => Promise<unknown> | unknown): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (err) {
    if (err instanceof Error && 'code' in err && typeof err.code === 'string') {
      return err.code;
    }
    throw err;
  }
}

describe('frozen-frame coordinate transforms & stable locators', () => {
  test('maps image <-> normalized <-> CSS space consistently across mixed DPI, zoom and scroll', () => {
    const normPt = imageToNormalized({ x: 1250, y: 1000 }, FRAME_MIXED_DPI);
    expect(normPt.x).toBeCloseTo(0.5, 6);
    expect(normPt.y).toBeCloseTo(0.5, 6);
    expect(normalizedToImage(normPt, FRAME_MIXED_DPI)).toEqual({ x: 1250, y: 1000 });

    const cssRect = normalizedToCssSpace(
      { x: 0.25, y: 0.5, width: 0.5, height: 0.25 },
      FRAME_MIXED_DPI,
    );
    // Viewport width 1000 / zoom 1.25 = 800 logical CSS viewport units + scrollX 120.
    // Viewport height 800 / zoom 1.25 = 640 logical CSS viewport units + scrollY 480.
    expect(cssRect.x).toBeCloseTo(120 + 0.25 * (1000 / 1.25), 5);
    expect(cssRect.y).toBeCloseTo(480 + 0.5 * (800 / 1.25), 5);
    expect(cssRect.width).toBeCloseTo(0.5 * (1000 / 1.25), 5);
    expect(cssRect.height).toBeCloseTo(0.25 * (800 / 1.25), 5);

    const roundTripped = cssSpaceToNormalized(cssRect, FRAME_MIXED_DPI);
    expect(roundTripped.x).toBeCloseTo(0.25, 6);
    expect(roundTripped.y).toBeCloseTo(0.5, 6);
    expect(roundTripped.width).toBeCloseTo(0.5, 6);
    expect(roundTripped.height).toBeCloseTo(0.25, 6);
  });

  test('box, freehand, arrow and text share the exact same normalized and CSS coordinate transform', () => {
    const boxNorm = transformAnnotationShapeToNormalized(
      { tool: 'box', rect: { x: 250, y: 400, width: 500, height: 200 } },
      FRAME_MIXED_DPI,
    );
    const freehandNorm = transformAnnotationShapeToNormalized(
      {
        tool: 'freehand',
        points: [
          { x: 250, y: 400 },
          { x: 750, y: 600 },
        ],
      },
      FRAME_MIXED_DPI,
    );
    const arrowNorm = transformAnnotationShapeToNormalized(
      { tool: 'arrow', from: { x: 250, y: 400 }, to: { x: 750, y: 600 } },
      FRAME_MIXED_DPI,
    );
    const textNorm = transformAnnotationShapeToNormalized(
      { tool: 'text', at: { x: 250, y: 400 }, label: 'Spacing off' },
      FRAME_MIXED_DPI,
    );

    const boxCss = projectAnnotationShapeToCss(boxNorm, FRAME_MIXED_DPI);
    const freeCss = projectAnnotationShapeToCss(freehandNorm, FRAME_MIXED_DPI);
    const arrowCss = projectAnnotationShapeToCss(arrowNorm, FRAME_MIXED_DPI);
    const textCss = projectAnnotationShapeToCss(textNorm, FRAME_MIXED_DPI);

    expect(freeCss).toEqual(boxCss);
    expect(arrowCss).toEqual(boxCss);
    expect(textCss.x).toBeCloseTo(boxCss.x, 6);
    expect(textCss.y).toBeCloseTo(boxCss.y, 6);

    const bounds = computeBoundingNormalizedRect([boxNorm, freehandNorm, arrowNorm, textNorm]);
    expect(bounds.x).toBeCloseTo(0.1, 6);
    expect(bounds.y).toBeCloseTo(0.2, 6);
    expect(bounds.width).toBeCloseTo(0.2, 6);
    expect(bounds.height).toBeCloseTo(0.1, 6);
  });

  test('clamps out-of-bounds image points and extracts prioritized stable locators', () => {
    const clamped = imageToNormalized({ x: -50, y: 9999 }, FRAME_MIXED_DPI);
    expect(clamped).toEqual({ x: 0, y: 1 });

    const nodes: DomAccessibilityNode[] = [
      {
        nodeId: 'n-bg',
        role: 'main',
        name: 'Workspace',
        tagName: 'main',
        boundsCss: { x: 0, y: 0, width: 1200, height: 900 },
      },
      {
        nodeId: 'n-submit',
        role: 'button',
        name: 'Confirm order',
        tagName: 'button',
        boundsCss: { x: 300, y: 780, width: 140, height: 40 },
        testId: 'checkout-submit',
        domId: 'btn-submit',
        ariaLabel: 'Confirm order',
        textExcerpt: 'Confirm order',
      },
    ];

    const extracted = extractStableLocators(nodes, { x: 310, y: 785, width: 120, height: 30 });
    expect(extracted.matchedNodes[0]?.nodeId).toBe('n-submit');
    expect(extracted.candidates[0]).toMatchObject({
      locatorKind: 'testid',
      selector: '[data-testid="checkout-submit"]',
    });
    expect(extracted.candidates.some((c) => c.locatorKind === 'role-name')).toBe(true);
    expect(extracted.candidates.some((c) => c.locatorKind === 'id')).toBe(true);
  });
});

describe('M2-compatible blob descriptors & durable frozen annotations', () => {
  test('blob port validates profile/type/dimensions/size, deduplicates, and rejects corruption', async () => {
    const mem = makeMemoryFsPort();
    const port = createPreviewBlobPort(mem.fs, 'profile-alpha');

    const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]);
    const d1 = await port.submit(
      { bytes: png, mediaType: 'image/png', width: 2, height: 2, profile: 'profile-alpha' },
      0,
    );
    const d2 = await port.submit(
      { bytes: png, mediaType: 'image/png', width: 2, height: 2, profile: 'profile-alpha' },
      1,
    );
    expect(d1.digest).toBe(d2.digest);
    expect(d1.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(port.descriptors().map((d) => d.ordinal)).toEqual([0, 1]);
    expect(await port.read(d1.digest)).toEqual(png);

    const beforeOps = mem.fs.operations().length;
    expect(
      await errorCodeOf(() =>
        port.submit(
          {
            bytes: png,
            mediaType: 'image/png',
            width: 2,
            height: 2,
            profile: 'profile-other',
          },
          0,
        ),
      ),
    ).toBe('wrong_profile');
    expect(
      await errorCodeOf(() =>
        port.submit(
          {
            bytes: png,
            mediaType: 'application/x-msdownload',
            width: 2,
            height: 2,
            profile: 'profile-alpha',
          },
          0,
        ),
      ),
    ).toBe('unsupported_media_type');
    expect(
      await errorCodeOf(() =>
        port.submit(
          {
            bytes: new Uint8Array(0),
            mediaType: 'image/png',
            width: 2,
            height: 2,
            profile: 'profile-alpha',
          },
          0,
        ),
      ),
    ).toBe('empty_blob');
    expect(mem.fs.operations().length).toBe(beforeOps);

    mem.corrupt(d1.digest);
    expect(await errorCodeOf(() => port.read(d1.digest))).toBe('blob_digest_mismatch');
  });

  test('annotations survive refresh, full DB/store restart and source removal with exact anchor and hash', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-m5-ann-'));
    const dbPath = join(dir, 'profile.db');
    const blobDir = join(dir, 'blobs');
    const sourceFile = join(dir, 'ephemeral-source.html');
    await Bun.write(sourceFile, '<h1>Temporary preview page</h1>');

    const pngBytes = new Uint8Array([137, 80, 78, 71, 0, 0, 0, 13, 73, 72, 68, 82, 9, 8, 7, 6]);
    const hasher = new Bun.CryptoHasher('sha256');
    hasher.update(pngBytes);
    const expectedHash = hasher.digest('hex');

    const frame: FrozenFrameMetadata = {
      targetId: 'preview-1',
      frameId: 'frame-main',
      navigationGeneration: 7,
      pageUrl: `file://${sourceFile}`,
      viewportWidthCss: 1280,
      viewportHeightCss: 800,
      imageWidthPx: 2560,
      imageHeightPx: 1600,
      scrollX: 40,
      scrollY: 120,
      zoom: 1,
      deviceScaleFactor: 2,
      hostDpiScale: 1.5,
      screenshotHash: expectedHash,
      capturedAt: 1_763_000_000_000,
    };

    const shapes: AnnotationShape[] = [
      { tool: 'box', rect: { x: 0.125, y: 0.25, width: 0.375, height: 0.25 } },
      { tool: 'text', at: { x: 0.125, y: 0.25 }, label: 'Header wraps awkwardly' },
    ];
    const cssMapping: CssSpaceRect[] = [
      { x: 200, y: 320, width: 480, height: 200 },
      { x: 200, y: 320, width: 0, height: 0 },
    ];
    const locators: LocatorCandidate[] = [
      { locatorKind: 'testid', selector: '[data-testid="hero-title"]', confidence: 0.99 },
    ];

    try {
      const storeA = createProfileAnnotationStore({
        dbPath,
        blobDir,
        profileId: 'profile-alpha',
        now: () => 1_763_000_000_123,
      });
      const saved = await storeA.saveAnnotation({
        annotationId: 'ann-1',
        anchor: { messageId: 'msg-42', startOrdinal: 1, endOrdinal: 2 },
        frame,
        screenshotBytes: pngBytes,
        screenshotMediaType: 'image/png',
        shapes,
        cssMapping,
        domSnapshotExcerpt: [
          {
            nodeId: 'hero',
            role: 'heading',
            name: 'Hero',
            tagName: 'h1',
            boundsCss: { x: 200, y: 320, width: 480, height: 200 },
            testId: 'hero-title',
          },
        ],
        locatorCandidates: locators,
        noteText: 'Check hero overlap at 150% DPI',
      });
      expect(saved.autoForwardToProvider).toBe(false);
      expect(saved.screenshotBlobDigest).toBe(expectedHash);
      expect(saved.sourceProfile).toBe('profile-alpha');
      storeA.close();

      // Remove original source page; saved artifact & annotation must remain self-contained.
      rmSync(sourceFile, { force: true });

      const reopened = createProfileAnnotationStore({
        dbPath,
        blobDir,
        profileId: 'profile-alpha',
      });
      const loaded = reopened.getAnnotation('ann-1');
      expect(loaded).toEqual(saved);
      expect(reopened.listByAnchor('msg-42', 1, 2)).toEqual([saved]);
      expect(await reopened.readVerifiedScreenshot(saved.screenshotBlobDigest)).toEqual(pngBytes);
      reopened.close();

      // Different profile cannot read another profile's saved annotation or blob.
      const foreign = createProfileAnnotationStore({
        dbPath,
        blobDir,
        profileId: 'profile-beta',
      });
      expect(foreign.getAnnotation('ann-1')).toBeNull();
      expect(await errorCodeOf(() => foreign.readVerifiedScreenshot(expectedHash))).toBe(
        'not_found',
      );
      foreign.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('send preview verifies exact region/text, rejects stale navigation context, and never auto-forwards', async () => {
    const providerForwardCalls: string[] = [];

    const frame: FrozenFrameMetadata = {
      targetId: 'preview-1',
      frameId: 'frame-main',
      navigationGeneration: 9,
      pageUrl: 'http://127.0.0.1:4173/',
      viewportWidthCss: 1000,
      viewportHeightCss: 800,
      imageWidthPx: 2000,
      imageHeightPx: 1600,
      scrollX: 0,
      scrollY: 100,
      zoom: 1,
      deviceScaleFactor: 2,
      hostDpiScale: 1,
      screenshotHash: 'c'.repeat(64),
      capturedAt: 1_763_000_000_000,
    };

    const preview = buildAnnotationSendPreview({
      frozenFrame: frame,
      currentTarget: { targetId: 'preview-1', frameId: 'frame-main', navigationGeneration: 9 },
      shapes: [{ tool: 'box', rect: { x: 0.2, y: 0.25, width: 0.3, height: 0.25 } }],
      noteText: 'Bearer sk-synthetic-leak should be redacted',
      redactor: (t) => t.replace(/sk-[a-z0-9-]+/gi, '[REDACTED]'),
    });
    expect(preview.autoForwardToProvider).toBe(false);
    expect(preview.boundingRegionNorm).toEqual({ x: 0.2, y: 0.25, width: 0.3, height: 0.25 });
    expect(preview.boundingRegionCss).toEqual({ x: 200, y: 300, width: 300, height: 200 });
    expect(preview.redactedText).not.toContain('sk-synthetic-leak');
    expect(providerForwardCalls).toHaveLength(0);

    expect(
      await errorCodeOf(() =>
        buildAnnotationSendPreview({
          frozenFrame: frame,
          currentTarget: {
            targetId: 'preview-1',
            frameId: 'frame-main',
            navigationGeneration: 10,
          },
          shapes: [{ tool: 'box', rect: { x: 0.2, y: 0.25, width: 0.3, height: 0.25 } }],
          noteText: 'stale frame test',
        }),
      ),
    ).toBe('stale_navigation_context');
  });
});
