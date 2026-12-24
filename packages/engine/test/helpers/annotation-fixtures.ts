import type { AnnotationRequest } from '../../src/browser/annotation-controller';

export const annotationRequest = (
  mode: AnnotationRequest['mode'] = 'element',
  pinned = false,
): AnnotationRequest => ({
  mode,
  pinned,
  theme: {
    accent: 'rgb(229, 163, 26)',
    onAccent: '#1b1508',
    surface: '#ffffff',
    text: '#181614',
    mutedText: '#575049',
    border: '#787066',
    hover: '#26221d12',
    focusRing: '#9e6600',
    danger: '#b3261e',
    font: 'Inter, system-ui, sans-serif',
    reducedMotion: true,
  },
  labels: {
    comment: 'Comment',
    placeholder: 'What should change?',
    add: 'Add',
    undo: 'Undo last stroke',
    pin: 'Keep open after adding',
    cancel: 'Cancel',
    area: 'Area',
    palette: 'Annotation tools',
    move: 'Move palette',
    toolElement: 'Pick an element',
    toolArea: 'Highlight an area',
    toolDraw: 'Draw on the page',
    failed: 'Could not add this note.',
  },
});

/** A PNG header is all the controller reads; the store is faked. */
export function pngHeader(width: number, height: number): string {
  const bytes = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12, 'latin1');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes.toString('base64');
}
