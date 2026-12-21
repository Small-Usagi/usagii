import type { BlobMediaType } from '@usagii/shared';

export interface ImageDimensions {
  readonly width: number;
  readonly height: number;
}

const MAX_DIMENSION = 16_384;

function validDims(width: number, height: number): ImageDimensions | null {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > MAX_DIMENSION ||
    height > MAX_DIMENSION
  ) {
    return null;
  }
  return { width, height };
}

function readUint16BE(b: Uint8Array, offset: number): number {
  return ((b[offset] ?? 0) << 8) | (b[offset + 1] ?? 0);
}

function readUint16LE(b: Uint8Array, offset: number): number {
  return (b[offset] ?? 0) | ((b[offset + 1] ?? 0) << 8);
}

function readUint24LE(b: Uint8Array, offset: number): number {
  return (b[offset] ?? 0) | ((b[offset + 1] ?? 0) << 8) | ((b[offset + 2] ?? 0) << 16);
}

function readUint32BE(b: Uint8Array, offset: number): number {
  return (
    (((b[offset] ?? 0) << 24) >>> 0) +
    ((b[offset + 1] ?? 0) << 16) +
    ((b[offset + 2] ?? 0) << 8) +
    (b[offset + 3] ?? 0)
  );
}

function decodePng(b: Uint8Array): ImageDimensions | null {
  if (b.length < 24) return null;
  if (
    b[0] !== 0x89 ||
    b[1] !== 0x50 ||
    b[2] !== 0x4e ||
    b[3] !== 0x47 ||
    b[4] !== 0x0d ||
    b[5] !== 0x0a ||
    b[6] !== 0x1a ||
    b[7] !== 0x0a
  ) {
    return null;
  }
  return validDims(readUint32BE(b, 16), readUint32BE(b, 20));
}

function decodeGif(b: Uint8Array): ImageDimensions | null {
  if (b.length < 10) return null;
  if (b[0] !== 0x47 || b[1] !== 0x49 || b[2] !== 0x46 || b[3] !== 0x38) return null;
  return validDims(readUint16LE(b, 6), readUint16LE(b, 8));
}

function decodeJpeg(b: Uint8Array): ImageDimensions | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= b.length) {
    if (b[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < b.length && b[offset] === 0xff) offset += 1;
    if (offset >= b.length) break;
    const marker = b[offset] ?? 0;
    offset += 1;
    // Standalone markers without length
    if (
      marker === 0xd8 ||
      marker === 0xd9 ||
      marker === 0x01 ||
      (marker >= 0xd0 && marker <= 0xd7)
    ) {
      continue;
    }
    if (offset + 2 > b.length) break;
    const segLen = readUint16BE(b, offset);
    if (segLen < 2 || offset + segLen > b.length) break;
    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && segLen >= 7) {
      const height = readUint16BE(b, offset + 3);
      const width = readUint16BE(b, offset + 5);
      return validDims(width, height);
    }
    offset += segLen;
  }
  return null;
}

function decodeWebp(b: Uint8Array): ImageDimensions | null {
  if (b.length < 30) return null;
  // RIFF....WEBP
  if (
    b[0] !== 0x52 ||
    b[1] !== 0x49 ||
    b[2] !== 0x46 ||
    b[3] !== 0x46 ||
    b[8] !== 0x57 ||
    b[9] !== 0x45 ||
    b[10] !== 0x42 ||
    b[11] !== 0x50
  ) {
    return null;
  }
  const chunk = String.fromCharCode(b[12] ?? 0, b[13] ?? 0, b[14] ?? 0, b[15] ?? 0);
  if (chunk === 'VP8X') {
    return validDims(readUint24LE(b, 24) + 1, readUint24LE(b, 27) + 1);
  }
  if (chunk === 'VP8L') {
    if (b[20] !== 0x2f) return null;
    const bits = (b[21] ?? 0) | ((b[22] ?? 0) << 8) | ((b[23] ?? 0) << 16) | ((b[24] ?? 0) << 24);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >>> 14) & 0x3fff) + 1;
    return validDims(width, height);
  }
  if (chunk === 'VP8 ') {
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
    const width = readUint16LE(b, 26) & 0x3fff;
    const height = readUint16LE(b, 28) & 0x3fff;
    return validDims(width, height);
  }
  return null;
}

/** Decodes base64 image bytes into a `Uint8Array`, returning `null` if invalid. */
export function base64ToBytes(base64: string): Uint8Array | null {
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

/**
 * Decodes pixel dimensions from PNG, JPEG, GIF, or WebP bytes without DOM/Canvas decoding.
 * Returns `null` when the payload header is corrupt or does not match `mediaType`.
 */
export function decodeImageDimensions(
  mediaType: BlobMediaType,
  bytes: Uint8Array,
): ImageDimensions | null {
  switch (mediaType) {
    case 'image/png':
      return decodePng(bytes);
    case 'image/jpeg':
      return decodeJpeg(bytes);
    case 'image/gif':
      return decodeGif(bytes);
    case 'image/webp':
      return decodeWebp(bytes);
  }
}

/**
 * Decodes pixel dimensions from a base64-encoded image string.
 * Returns `null` if base64 decoding or image header parsing fails.
 */
export function decodeImageDimensionsFromBase64(
  mediaType: BlobMediaType,
  contentBase64: string,
): ImageDimensions | null {
  const bytes = base64ToBytes(contentBase64);
  if (!bytes) return null;
  return decodeImageDimensions(mediaType, bytes);
}
