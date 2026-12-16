import type { BlobMediaType } from '@usagii/shared';

const IMAGE_MEDIA_TYPE_BY_EXTENSION: Readonly<Record<string, BlobMediaType>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

/**
 * The image media type a file path's extension names (case-insensitive), or `null`. Only the
 * types the engine's blob store accepts (`blobMediaTypeSchema`), the same ones paste and the
 * hidden file input attach as image parts: `.bmp`, `.svg` and the rest stay file references.
 */
export function imageMediaTypeForPath(path: string): BlobMediaType | null {
  const name = path.split(/[\\/]/).pop() ?? path;
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return null;
  return IMAGE_MEDIA_TYPE_BY_EXTENSION[name.slice(dot + 1).toLowerCase()] ?? null;
}
