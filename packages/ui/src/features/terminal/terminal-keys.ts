/** Applies sticky key-row modifiers to one typed chunk (only single keystrokes are modified). */
export function applyModifiers(data: string, mods: { ctrl: boolean; alt: boolean }): string {
  if (!mods.ctrl && !mods.alt) return data;
  let out = data;
  if (mods.ctrl && data.length === 1) {
    const code = data.toUpperCase().charCodeAt(0);
    // @ A..Z [ \ ] ^ _  ->  control codes 0..31
    if (code >= 64 && code <= 95) out = String.fromCharCode(code - 64);
    else if (data === ' ') out = '\x00';
    else if (data === '?') out = '\x7f';
  }
  return mods.alt ? `\x1b${out}` : out;
}

/** Escape sequence for a key-row key, honoring armed modifiers (xterm modifier encoding). */
export function keySequence(
  key: 'esc' | 'tab' | 'up' | 'down' | 'left' | 'right' | 'home' | 'end',
  mods: { ctrl: boolean; alt: boolean },
): string {
  const param = 1 + (mods.alt ? 2 : 0) + (mods.ctrl ? 4 : 0);
  const csi = (final: string): string =>
    param === 1 ? `\x1b[${final}` : `\x1b[1;${param}${final}`;
  switch (key) {
    case 'esc':
      return '\x1b';
    case 'tab':
      return mods.alt ? '\x1b\t' : '\t';
    case 'up':
      return csi('A');
    case 'down':
      return csi('B');
    case 'right':
      return csi('C');
    case 'left':
      return csi('D');
    case 'home':
      return csi('H');
    case 'end':
      return csi('F');
  }
}
