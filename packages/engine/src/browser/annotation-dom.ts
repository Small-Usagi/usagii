/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * DOM helpers bundled into the injected annotation overlay. Pure functions over live elements: no
 * state, no engine imports, so the same code runs in the page and in unit tests.
 */

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface DomTarget {
  readonly selector: string;
  readonly tag: string;
  readonly role?: string;
  readonly textSnippet?: string;
  readonly styles?: string;
  readonly rect: Box;
}

const TEST_ATTRIBUTES = ['data-testid', 'data-test-id', 'data-test', 'data-cy', 'data-qa'];
const INTERACTIVE =
  'button,a[href],input,select,textarea,label,summary,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="option"],[role="checkbox"],[role="switch"],[role="radio"]';
const SEMANTIC_TAGS = new Set(
  'a,article,aside,audio,blockquote,button,canvas,caption,code,details,dialog,dd,dt,fieldset,figcaption,figure,footer,form,h1,h2,h3,h4,h5,h6,header,hr,iframe,img,input,label,legend,li,main,menu,nav,ol,option,p,picture,pre,progress,section,select,summary,svg,table,td,textarea,th,tr,ul,video'.split(
    ',',
  ),
);
const SKIPPED_TEXT = new Set(['script', 'style', 'noscript', 'template', 'textarea', 'select']);
const IMPLICIT_ROLES: Readonly<Record<string, string>> = {
  article: 'article',
  aside: 'complementary',
  button: 'button',
  dialog: 'dialog',
  form: 'form',
  h1: 'heading',
  h2: 'heading',
  h3: 'heading',
  h4: 'heading',
  h5: 'heading',
  h6: 'heading',
  img: 'img',
  li: 'listitem',
  main: 'main',
  nav: 'navigation',
  ol: 'list',
  progress: 'progressbar',
  select: 'combobox',
  table: 'table',
  textarea: 'textbox',
  ul: 'list',
};
const MAX_SCANNED_ELEMENTS = 6000;

export const boxOf = (rect: DOMRect | Box): Box => ({
  x: rect.x,
  y: rect.y,
  width: rect.width,
  height: rect.height,
});
const areaOf = (box: Box): number => box.width * box.height;

/** Shared area of two boxes. */
export function overlapArea(a: Box, b: Box): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

/** Smallest box around every point of every stroke, grown by `pad`; `null` without points. */
export function strokesBounds(
  strokes: readonly (readonly (readonly [number, number, number?])[])[],
  pad = 0,
): Box | null {
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const stroke of strokes) {
    for (const [x, y] of stroke) {
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  if (left > right) return null;
  return {
    x: left - pad,
    y: top - pad,
    width: right - left + pad * 2,
    height: bottom - top + pad * 2,
  };
}

/** Closed SVG path through a `perfect-freehand` outline. */
export function outlinePath(points: readonly (readonly number[])[]): string {
  const [first] = points;
  if (!first || points.length < 3) return '';
  const at = (index: number): readonly number[] => points[index % points.length] ?? first;
  const mid = (a: readonly number[], b: readonly number[]): string =>
    `${(((a[0] ?? 0) + (b[0] ?? 0)) / 2).toFixed(1)} ${(((a[1] ?? 0) + (b[1] ?? 0)) / 2).toFixed(1)}`;
  let path = `M${mid(at(0), at(1))}`;
  for (let i = 1; i <= points.length; i += 1) {
    const point = at(i);
    path += `Q${(point[0] ?? 0).toFixed(1)} ${(point[1] ?? 0).toFixed(1)} ${mid(point, at(i + 1))}`;
  }
  return `${path}Z`;
}

/** Parent across shadow roots. */
export function composedParent(element: Element): Element | null {
  return element.parentElement ?? (element.getRootNode() as Partial<ShadowRoot>).host ?? null;
}

/** True when `outer` is `inner` or one of its ancestors, across shadow roots. */
export function composedContains(outer: Element, inner: Element): boolean {
  for (let node: Element | null = inner; node; node = composedParent(node)) {
    if (node === outer) return true;
  }
  return false;
}

/**
 * Orders by area, smallest first, and drops every element that contains, or sits inside, one that
 * was already kept. At most `max` survive.
 */
export function dedupeTargets<T>(
  candidates: readonly { readonly node: T; readonly area: number }[],
  contains: (outer: T, inner: T) => boolean,
  max = 5,
): T[] {
  const kept: T[] = [];
  for (const { node } of [...candidates].sort((a, b) => a.area - b.area)) {
    if (kept.length >= max) break;
    if (kept.some((other) => contains(node, other) || contains(other, node))) continue;
    kept.push(node);
  }
  return kept;
}

/** Ids that frameworks generate per render or build, so they never identify an element. */
export function isStableId(id: string): boolean {
  if (id.length === 0 || id.length > 80) return false;
  if (/^(?:\d|:|_r_|«|radix-|headlessui-|react-aria|kb-|cl-|ember\d|mui-\d|el-id-)/i.test(id)) {
    return false;
  }
  if (/:r[0-9a-z]*:|[0-9]{4,}/i.test(id)) return false;
  // A long run mixing digits and hex letters is a hash, not a word.
  return !/(?=[a-f0-9]*\d)(?=[a-f0-9]*[a-f])[a-f0-9]{8,}/i.test(id);
}

/** Class names a person wrote; build hashes, CSS-in-JS and utility classes are filtered out. */
export function isStableClass(name: string): boolean {
  if (name.length < 3 || name.length > 48) return false;
  // Arbitrary values, variants and fractions only occur in utility classes.
  if (/[[\]:/!@%.\\]/.test(name)) return false;
  if (/^(?:css|sc|jsx|emotion|svelte|astro|chakra|jss\d|makeStyles|_)-?/i.test(name)) return false;
  if (/__[\w-]*[A-Za-z0-9]{5,}$/.test(name) && /\d|[a-z][A-Z]/.test(name.split('__').at(-1) ?? ''))
    return false;
  const tail = name.split(/[-_]/).at(-1) ?? '';
  if (tail.length >= 5 && /\d/.test(tail) && /[a-z]/i.test(tail)) return false;
  if (/^[a-z]+[A-Z][a-z]*\d|^[A-Za-z]{1,2}\d/.test(name)) return false;
  if (
    /^-?(?:m|p|mx|my|mt|mb|ml|mr|px|py|pt|pb|pl|pr|w|h|min-w|min-h|max-w|max-h|size|gap|gap-x|gap-y|space-x|space-y|top|left|right|bottom|inset|z|text|font|leading|tracking|bg|border|rounded|shadow|ring|opacity|flex|grid|col|row|order|basis|grow|shrink|justify|items|content|self|place|object|overflow|cursor|select|transition|duration|ease|delay|animate|scale|rotate|translate|origin|fill|stroke|line-clamp|whitespace|break|underline|decoration|outline|pointer-events|sr|not-sr|aspect|columns|list|divide|from|to|via|blur|backdrop)-[\w-]+$/.test(
      name,
    )
  ) {
    return false;
  }
  return !/^(?:flex|grid|block|inline|hidden|relative|absolute|fixed|sticky|static|truncate|uppercase|lowercase|capitalize|italic|underline|container|contents|table|border|rounded|shadow|ring|transition|visible|invisible|antialiased|grow|shrink|group|peer|active|selected|open|hover|focus|disabled)$/.test(
    name,
  );
}

const quoted = (value: string): string =>
  `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\s/g, ' ')}"`;
const escapeIdent = (value: string): string =>
  value.replace(/^(-?)(\d)/, '$1\\3$2 ').replace(/[^\w\-\u0080-\uffff\\ ]/g, '\\$&');

function matchesOnce(root: ParentNode, selector: string, element: Element): boolean {
  try {
    const found = root.querySelectorAll(selector);
    return found.length === 1 && found[0] === element;
  } catch {
    return false;
  }
}

/** Selector parts that identify the element on their own, best first. */
function anchors(element: Element): string[] {
  const tag = element.localName;
  const out: string[] = [];
  for (const name of TEST_ATTRIBUTES) {
    const value = element.getAttribute(name);
    if (value && value.length <= 120) out.push(`[${name}=${quoted(value)}]`);
  }
  if (isStableId(element.id)) out.push(`#${escapeIdent(element.id)}`);
  const label = element.getAttribute('aria-label');
  if (label && label.length <= 80) out.push(`${tag}[aria-label=${quoted(label)}]`);
  const name = element.getAttribute('name');
  if (name && name.length <= 80) out.push(`${tag}[name=${quoted(name)}]`);
  return out;
}

function pathStep(element: Element): string {
  const tag = element.localName;
  const stable = Array.from(element.classList).find(isStableClass);
  const step = stable ? `${tag}.${escapeIdent(stable)}` : tag;
  const siblings = Array.from(element.parentElement?.children ?? []);
  const matchesStep = (other: Element): boolean => {
    try {
      return other.matches(step);
    } catch {
      return false;
    }
  };
  if (siblings.filter(matchesStep).length <= 1) return step;
  const position = siblings.filter((other) => other.localName === tag).indexOf(element) + 1;
  return `${step}:nth-of-type(${position})`;
}

function selectorWithin(root: ParentNode, element: Element): string {
  for (const anchor of anchors(element)) if (matchesOnce(root, anchor, element)) return anchor;
  let path = '';
  for (let node: Element | null = element; node; node = node.parentElement) {
    // An ancestor's own anchor ends the walk early and keeps the selector short.
    const anchor =
      node === element ? undefined : anchors(node).find((part) => matchesOnce(root, part, node));
    path = path ? `${anchor ?? pathStep(node)} > ${path}` : pathStep(node);
    if (anchor || matchesOnce(root, path, element)) return path;
  }
  return path || element.localName;
}

/**
 * Short selector that survives a rebuild: test id, id, `aria-label` or `name` when unique, else a
 * path from the nearest such ancestor. Shadow roots and same-origin frames are joined with `>>>`.
 */
export function stableSelector(element: Element): string {
  const parts: string[] = [];
  let node: Element | null = element;
  while (node) {
    const root = node.getRootNode();
    const scope = 'querySelectorAll' in root ? (root as unknown as ParentNode) : node.ownerDocument;
    parts.unshift(selectorWithin(scope, node));
    const host: Element | null = (root as Partial<ShadowRoot>).host ?? null;
    let frame: Element | null = null;
    if (!host) {
      try {
        frame = node.ownerDocument.defaultView?.frameElement ?? null;
      } catch {
        frame = null;
      }
    }
    node = host ?? frame;
  }
  const selector = parts.join(' >>> ');
  return selector.length > 512 ? selector.slice(-512) : selector;
}

export function roleOf(element: Element): string | undefined {
  const explicit = element.getAttribute('role')?.trim().split(/\s+/)[0];
  if (explicit) return explicit.slice(0, 64);
  const tag = element.localName;
  if (tag === 'a') return element.hasAttribute('href') ? 'link' : undefined;
  if (tag === 'input') {
    const type = (element.getAttribute('type') ?? 'text').toLowerCase();
    if (type === 'hidden') return undefined;
    if (type === 'checkbox' || type === 'radio') return type;
    if (type === 'range') return 'slider';
    return ['button', 'submit', 'reset', 'image'].includes(type) ? 'button' : 'textbox';
  }
  return IMPLICIT_ROLES[tag];
}

/** Rendered text only: nothing typed into a field or an editable region is ever read. */
export function textSnippet(element: Element, max = 120): string | undefined {
  const parts: string[] = [];
  let length = 0;
  const visit = (node: Node): void => {
    if (length > max) return;
    if (node.nodeType === 3) {
      const text = (node.nodeValue ?? '').replace(/\s+/g, ' ');
      if (text.trim()) {
        parts.push(text);
        length += text.length;
      }
      return;
    }
    if (node.nodeType !== 1) return;
    const child = node as Element;
    if (SKIPPED_TEXT.has(child.localName)) return;
    const editable = child.getAttribute('contenteditable');
    if (editable !== null && editable !== 'false') return;
    for (const next of Array.from(child.childNodes)) visit(next);
  };
  // Inside an editor, even a plain child element holds typed text.
  if (element.closest('[contenteditable]:not([contenteditable="false"])')) return undefined;
  visit(element);
  const text =
    parts.join(' ').replace(/\s+/g, ' ').trim() ||
    element.getAttribute('alt')?.trim() ||
    element.getAttribute('title')?.trim() ||
    '';
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** The handful of computed styles that explain most visual feedback. */
export function styleSummary(element: Element): string | undefined {
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  if (!style) return undefined;
  const out: string[] = [];
  const add = (name: string, value: string | undefined, skip: readonly string[] = []): void => {
    if (value && !skip.includes(value)) out.push(`${name}:${value}`);
  };
  add('display', style.display, ['block', 'inline']);
  add('position', style.position, ['static']);
  add('margin', style.margin, ['0px']);
  add('padding', style.padding, ['0px']);
  add('gap', style.gap, ['normal', '0px']);
  add('font', [style.fontWeight, style.fontSize, style.lineHeight].filter(Boolean).join(' '));
  add('color', style.color);
  add('background', style.backgroundColor, ['rgba(0, 0, 0, 0)', 'transparent']);
  add('border', style.border, ['0px none', 'none', '']);
  add('border-radius', style.borderRadius, ['0px']);
  add('opacity', style.opacity, ['1']);
  const summary = out.join('; ');
  return summary ? summary.slice(0, 400) : undefined;
}

/** Position in the top document, whatever same-origin frame the element lives in. */
export function boxInTopFrame(element: Element): Box {
  const own = element.getBoundingClientRect();
  let { x, y } = own;
  let view = element.ownerDocument.defaultView;
  while (view) {
    let frame: Element | null = null;
    try {
      frame = view.frameElement;
    } catch {
      frame = null;
    }
    if (!frame) break;
    const outer = frame.getBoundingClientRect();
    x += outer.x + frame.clientLeft;
    y += outer.y + frame.clientTop;
    view = frame.ownerDocument.defaultView;
  }
  return { x, y, width: own.width, height: own.height };
}

export function describeTarget(element: Element): DomTarget {
  const role = roleOf(element);
  const text = textSnippet(element);
  const styles = styleSummary(element);
  return {
    selector: stableSelector(element),
    tag: element.localName.slice(0, 64),
    ...(role ? { role } : {}),
    ...(text ? { textSnippet: text } : {}),
    ...(styles ? { styles } : {}),
    rect: boxInTopFrame(element),
  };
}

/** Deepest element at a point, skipping `ignored`, through open shadow roots and own frames. */
export function deepestAt(
  x: number,
  y: number,
  ignored: Element | null,
  start: Document = document,
): Element | null {
  let scope: Document | ShadowRoot = start;
  let px = x;
  let py = y;
  let hit: Element | null = null;
  for (;;) {
    const next: Element | undefined = scope.elementsFromPoint(px, py).find((el) => el !== ignored);
    if (!next || next === hit) return hit;
    hit = next;
    if (next.shadowRoot) {
      scope = next.shadowRoot;
      continue;
    }
    if (next.localName !== 'iframe') return hit;
    let inner: Document | null = null;
    try {
      inner = (next as HTMLIFrameElement).contentDocument;
    } catch {
      inner = null;
    }
    if (!inner) return hit;
    const rect = next.getBoundingClientRect();
    px -= rect.x + next.clientLeft;
    py -= rect.y + next.clientTop;
    scope = inner;
  }
}

/** The control an icon or label inside it stands for. */
export function promote(element: Element): Element {
  const control = element.closest(INTERACTIVE);
  if (control) return control;
  return element.closest('svg') ?? element;
}

const isPageRoot = (element: Element): boolean =>
  element.localName === 'html' || element.localName === 'body';

function isMeaningful(element: Element): boolean {
  return (
    SEMANTIC_TAGS.has(element.localName) ||
    element.localName.includes('-') ||
    element.hasAttribute('role') ||
    element.hasAttribute('aria-label') ||
    TEST_ATTRIBUTES.some((name) => element.hasAttribute(name)) ||
    (element.childElementCount === 0 && Boolean(element.textContent?.trim()))
  );
}

/**
 * Elements a rectangle or drawing is about: those at least half inside it, else whatever lies under
 * the sampled `points`, else the element at its centre.
 */
export function targetsInRegion(
  region: Box,
  ignored: Element | null,
  points: readonly (readonly [number, number, number?])[] = [],
  max = 5,
): Element[] {
  const inside = new Map<Element, number>();
  let scanned = 0;
  const scan = (root: ParentNode): void => {
    for (const element of Array.from(root.querySelectorAll('*'))) {
      scanned += 1;
      if (scanned > MAX_SCANNED_ELEMENTS) return;
      if (element === ignored) continue;
      if (element.shadowRoot) scan(element.shadowRoot);
      if (isPageRoot(element) || !isMeaningful(element)) continue;
      const box = boxInTopFrame(promote(element));
      const area = areaOf(box);
      if (area < 1 || overlapArea(box, region) < area * 0.5) continue;
      const style = element.ownerDocument.defaultView?.getComputedStyle(element);
      if (style?.visibility === 'hidden' || style?.opacity === '0') continue;
      inside.set(promote(element), area);
    }
  };
  scan(document);
  if (inside.size > 0) {
    return dedupeTargets(
      [...inside].map(([node, area]) => ({ node, area })),
      composedContains,
      max,
    );
  }

  const step = Math.max(1, Math.floor(points.length / 40));
  const hits = new Map<Element, number>();
  for (let i = 0; i < points.length; i += step) {
    const [x, y] = points[i] as readonly [number, number, number?];
    const element = deepestAt(x, y, ignored);
    if (!element || isPageRoot(element)) continue;
    const target = promote(element);
    hits.set(target, (hits.get(target) ?? 0) + 1);
  }
  const touched = [...hits].sort((a, b) => b[1] - a[1]).map(([element]) => element);
  if (touched.length > 0) return touched.slice(0, max);
  const centre = deepestAt(region.x + region.width / 2, region.y + region.height / 2, ignored);
  return centre && !isPageRoot(centre) ? [promote(centre)] : [];
}
