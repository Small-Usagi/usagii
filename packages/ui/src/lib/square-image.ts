const MAX_FILE_BYTES = 20 * 1024 * 1024;

/** File types `squareImage` can read. SVG is left out: it can hold more than a picture. */
export const SQUARE_IMAGE_TYPES = 'image/png,image/jpeg,image/webp,image/gif';

/**
 * The middle of a picture as a small square data URL, for an avatar. An animation keeps its first frame.
 * Rejects when the file is too large or no picture.
 */
export async function squareImage(file: File, size = 128): Promise<string> {
  if (!SQUARE_IMAGE_TYPES.split(',').includes(file.type) || file.size > MAX_FILE_BYTES) {
    throw new Error('unsupported image');
  }
  const whole = await createImageBitmap(file);
  try {
    const side = Math.min(whole.width, whole.height);
    const square = await createImageBitmap(
      whole,
      Math.floor((whole.width - side) / 2),
      Math.floor((whole.height - side) / 2),
      side,
      side,
      { resizeWidth: size, resizeHeight: size, resizeQuality: 'high' },
    );
    try {
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('no canvas');
      context.drawImage(square, 0, 0);
      return canvas.toDataURL('image/webp', 0.88);
    } finally {
      square.close();
    }
  } finally {
    whole.close();
  }
}
