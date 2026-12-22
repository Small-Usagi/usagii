import { BrowserControlError } from './control-lease';

/** What a short `@eN` ref stands for. */
export interface InteractiveRef {
  readonly ref: string;
  readonly frameId: string;
  readonly backendNodeId: number;
  readonly origin: string;
  readonly role: string;
  readonly name: string;
}

/** The subset of a CDP `Accessibility.AXNode` the snapshot reads. */
export interface AxNode {
  readonly nodeId?: string;
  readonly parentId?: string;
  readonly ignored?: boolean;
  readonly backendDOMNodeId?: number;
  readonly role?: { readonly value?: unknown };
  readonly name?: { readonly value?: unknown };
  readonly value?: { readonly value?: unknown };
  readonly properties?: readonly {
    readonly name: string;
    readonly value?: { readonly value?: unknown };
  }[];
}

export interface FrameAxTree {
  readonly frameId: string;
  readonly origin: string;
  readonly nodes: readonly AxNode[];
}

const INTERACTIVE_ROLES: ReadonlySet<string> = new Set([
  'button',
  'checkbox',
  'combobox',
  'link',
  'listbox',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'option',
  'radio',
  'searchbox',
  'slider',
  'spinbutton',
  'switch',
  'tab',
  'textbox',
  'treeitem',
]);
/** Shown without a ref, so the agent can orient itself. */
const CONTEXT_ROLES: ReadonlySet<string> = new Set(['heading', 'alert', 'status', 'dialog']);
const STATE_PROPERTIES = ['disabled', 'checked', 'expanded', 'selected', 'required'] as const;
const MAX_TEXT = 100;
const MAX_LINES = 400;

function clean(value: unknown): string {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
}

/**
 * @primitive InteractiveRefTable
 * @invariants
 * - Per tab. A ref number is never reused for another node, so an old ref can only miss
 *   (`STALE_REF`); it can never resolve to a different element.
 * - Navigation and human takeover `invalidate` every ref; a child-frame navigation drops that
 *   frame's refs only. The same live node keeps its ref between snapshots.
 * - The value of a tainted node, and of any masked input, is always `[REDACTED]`: neither the text
 *   nor its length is printed.
 * @consumers `BrowserAgentService`, `packages/engine/test/browser-refs.test.ts`
 */
export class InteractiveRefTable {
  private refs = new Map<string, InteractiveRef>();
  private byNode = new Map<string, string>();
  private counter = 0;

  resolve(ref: string): InteractiveRef {
    const entry = this.refs.get(ref);
    if (!entry) {
      throw new BrowserControlError(
        'STALE_REF',
        'That ref is not from the current page. Call browser_snapshot for fresh refs.',
      );
    }
    return entry;
  }

  entries(): readonly InteractiveRef[] {
    return [...this.refs.values()];
  }

  invalidate(frameId?: string): void {
    for (const [ref, entry] of this.refs) {
      if (frameId !== undefined && entry.frameId !== frameId) continue;
      this.refs.delete(ref);
      this.byNode.delete(`${entry.frameId}:${entry.backendNodeId}`);
    }
  }

  /** Renders the compact snapshot and records a ref for every interactive node in it. */
  render(
    trees: readonly FrameAxTree[],
    isTainted: (frameId: string, backendNodeId: number) => boolean,
  ): string {
    const lines: string[] = [];
    const seen = new Set<string>();
    let omitted = 0;
    for (const tree of trees) {
      for (const node of tree.nodes) {
        const role = String(node.role?.value ?? '').toLowerCase();
        const nodeId = node.backendDOMNodeId;
        if (node.ignored || nodeId === undefined) continue;
        const name = clean(node.name?.value);
        const interactive = INTERACTIVE_ROLES.has(role);
        if (!interactive && !(CONTEXT_ROLES.has(role) && name)) continue;
        if (lines.length >= MAX_LINES) {
          omitted += 1;
          continue;
        }
        if (!interactive) {
          lines.push(`[${role}] ${JSON.stringify(name)}`);
          continue;
        }
        const ref = this.refFor(tree, nodeId, role, name);
        seen.add(ref);
        lines.push(
          [
            `${ref} [${role}] ${JSON.stringify(name)}`,
            ...this.states(node),
            ...this.value(node, isTainted(tree.frameId, nodeId)),
          ].join(' '),
        );
      }
    }
    for (const [ref, entry] of this.refs) {
      if (seen.has(ref)) continue;
      this.refs.delete(ref);
      this.byNode.delete(`${entry.frameId}:${entry.backendNodeId}`);
    }
    if (omitted > 0) lines.push(`(${omitted} more elements omitted)`);
    return lines.join('\n');
  }

  private refFor(tree: FrameAxTree, backendNodeId: number, role: string, name: string): string {
    const key = `${tree.frameId}:${backendNodeId}`;
    let ref = this.byNode.get(key);
    if (!ref) {
      this.counter += 1;
      ref = `@e${this.counter}`;
      this.byNode.set(key, ref);
    }
    const { frameId, origin } = tree;
    this.refs.set(ref, { ref, frameId, backendNodeId, origin, role, name });
    return ref;
  }

  private states(node: AxNode): string[] {
    const on = (name: string): boolean => {
      const value = node.properties?.find((p) => p.name === name)?.value?.value;
      return value === true || value === 'true' || value === 'mixed';
    };
    return STATE_PROPERTIES.filter(on);
  }

  private value(node: AxNode, tainted: boolean): string[] {
    const value = clean(node.value?.value);
    // A password field's accessible value is one bullet per character, which leaks its length.
    if (tainted || /^[•●∙*]+…?$/.test(value)) return ['value=[REDACTED]'];
    return value ? [`value=${JSON.stringify(value)}`] : [];
  }
}

/** Every snapshot line of an element starts with its ref; other lines have no identity. */
const refOf = (line: string): string | null => /^@e\d+/.exec(line)?.[0] ?? null;

/**
 * Compares two rendered snapshots: `+` added, `-` removed, `~` same element with new text or state.
 * Refs in `+` and `~` lines are current.
 */
export function diffSnapshots(before: string, after: string): string {
  const beforeLines = before === '' ? [] : before.split('\n');
  const afterLines = after === '' ? [] : after.split('\n');
  const old = new Map<string, number>();
  const oldRefs = new Set<string>();
  for (const line of beforeLines) {
    old.set(line, (old.get(line) ?? 0) + 1);
    const ref = refOf(line);
    if (ref) oldRefs.add(ref);
  }
  const changed = new Set<string>();
  const out: string[] = [];
  for (const line of afterLines) {
    const count = old.get(line) ?? 0;
    if (count > 0) {
      old.set(line, count - 1);
      continue;
    }
    const ref = refOf(line);
    if (ref && oldRefs.has(ref)) {
      changed.add(ref);
      out.push(`~ ${line}`);
    } else out.push(`+ ${line}`);
  }
  for (const [line, count] of old) {
    const ref = refOf(line);
    if (ref && changed.has(ref)) continue;
    for (let i = 0; i < count; i += 1) out.push(`- ${line}`);
  }
  return out.join('\n');
}

/**
 * All text a screenshot could show, untruncated, except inside `isMasked` nodes. Adjacent text
 * nodes are joined, so a value split across inline elements is still one string.
 */
export function visibleText(
  nodes: readonly AxNode[],
  isMasked: (backendNodeId: number) => boolean,
): string {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const masked = (node: AxNode | undefined): boolean => {
    for (let at = node; at; at = at.parentId === undefined ? undefined : byId.get(at.parentId)) {
      if (at.backendDOMNodeId !== undefined && isMasked(at.backendDOMNodeId)) return true;
    }
    return false;
  };
  const shown = nodes.filter((node) => !masked(node));
  const statics = shown.filter((node) => node.role?.value === 'StaticText');
  return [
    statics.map((node) => String(node.name?.value ?? '')).join(''),
    ...shown.flatMap((node) => [String(node.name?.value ?? ''), String(node.value?.value ?? '')]),
  ].join('\n');
}
