/**
 * Text a reader sees in `root`: skips `aria-hidden` subtrees (such as a file-type emblem) and
 * puts a space between sibling elements, which the layout separates with a flex gap.
 */
export function visibleText(root: Element | null | undefined): string {
  if (!root) return '';
  const parts: string[] = [];
  const walk = (node: Node): void => {
    if (node.nodeType === 3) {
      parts.push(node.textContent ?? '');
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    if (el.getAttribute('aria-hidden') === 'true') return;
    parts.push(' ');
    for (const child of el.childNodes) walk(child);
    parts.push(' ');
  };
  walk(root);
  return parts.join('').replace(/\s+/g, ' ').trim();
}
