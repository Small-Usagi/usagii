import { describe, expect, test } from 'bun:test';
import { createPreviewBlobPort, type FsPort } from '../src/preview/artifact-port';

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

describe('preview blob port', () => {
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
});
