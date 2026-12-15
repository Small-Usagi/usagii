import {
  $applyNodeReplacement,
  type EditorConfig,
  type LexicalNode,
  type NodeKey,
  type SerializedTextNode,
  type Spread,
  TextNode,
} from 'lexical';
import type { EditorTriggerPrefix } from './trigger-detector';

export interface AttachedChip {
  readonly id: string;
  readonly prefix: EditorTriggerPrefix;
  /** Raw trigger text restored on Backspace unwrapping (e.g. `!diff`, `@explore`). */
  readonly rawText: string;
  /** Display label without prefix (e.g. `diff`, `explore`, `ui-primitives`). */
  readonly label: string;
  readonly kind?: string;
  readonly tokenCount?: number;
  readonly payload?: Readonly<Record<string, unknown>>;
}

export type SerializedContextChipNode = Spread<
  {
    chipId: string;
    prefix: EditorTriggerPrefix;
    rawText: string;
    label: string;
    kind?: string;
    tokenCount?: number;
    payload?: Readonly<Record<string, unknown>>;
  },
  SerializedTextNode
>;

export function formatChipTokenCount(tokens: number | undefined): string | null {
  if (tokens === undefined || !Number.isFinite(tokens) || tokens <= 0) return null;
  if (tokens >= 1_000) {
    return `${(tokens / 1_000).toFixed(1)}k tok`;
  }
  return `${Math.round(tokens)} tok`;
}

/**
 * Atomic inline chip node for vanilla Lexical plain-text editors (`mode = 'token'`).
 *
 * Renders as a non-editable `--ura-*` pill (`9999px` radius) with prefix, label, and
 * optional `gpt-tokenizer` cost badge. Arrow keys step cleanly over it as a single unit,
 * and pressing Backspace immediately after it unwraps the chip back into editable raw
 * trigger text (`rawText`).
 */
export class ContextChipNode extends TextNode {
  __chipId: string;
  __prefix: EditorTriggerPrefix;
  __rawText: string;
  __label: string;
  __kind: string | undefined;
  __tokenCount: number | undefined;
  __payload: Readonly<Record<string, unknown>> | undefined;

  static override getType(): string {
    return 'context-chip';
  }

  static override clone(node: ContextChipNode): ContextChipNode {
    return new ContextChipNode(
      {
        id: node.__chipId,
        prefix: node.__prefix,
        rawText: node.__rawText,
        label: node.__label,
        kind: node.__kind,
        tokenCount: node.__tokenCount,
        payload: node.__payload,
      },
      node.__key,
    );
  }

  constructor(chip: AttachedChip, key?: NodeKey) {
    super(chip.rawText, key);
    this.__chipId = chip.id;
    this.__prefix = chip.prefix;
    this.__rawText = chip.rawText;
    this.__label = chip.label;
    this.__kind = chip.kind;
    this.__tokenCount = chip.tokenCount;
    this.__payload = chip.payload;
    this.setMode('token');
  }

  getChip(): AttachedChip {
    const latest = this.getLatest();
    return {
      id: latest.__chipId,
      prefix: latest.__prefix,
      rawText: latest.__rawText,
      label: latest.__label,
      ...(latest.__kind !== undefined ? { kind: latest.__kind } : {}),
      ...(latest.__tokenCount !== undefined ? { tokenCount: latest.__tokenCount } : {}),
      ...(latest.__payload !== undefined ? { payload: latest.__payload } : {}),
    };
  }

  override createDOM(_config: EditorConfig): HTMLElement {
    const dom = document.createElement('span');
    dom.className = 'ura-editor-chip';
    dom.setAttribute('data-lexical-context-chip', 'true');
    dom.setAttribute('data-chip-id', this.__chipId);
    dom.setAttribute('data-chip-prefix', this.__prefix);
    if (this.__kind) {
      dom.setAttribute('data-chip-kind', this.__kind);
    }
    dom.setAttribute('contenteditable', 'false');

    const prefixEl = document.createElement('span');
    prefixEl.className = 'ura-editor-chip-prefix';
    prefixEl.textContent = this.__prefix;
    dom.appendChild(prefixEl);

    const labelEl = document.createElement('span');
    labelEl.className = 'ura-editor-chip-label';
    labelEl.textContent = this.__label;
    dom.appendChild(labelEl);

    const formattedTokens = formatChipTokenCount(this.__tokenCount);
    if (formattedTokens) {
      const sepEl = document.createElement('span');
      sepEl.className = 'ura-editor-chip-sep';
      sepEl.setAttribute('aria-hidden', 'true');
      sepEl.textContent = '·';
      dom.appendChild(sepEl);

      const tokEl = document.createElement('span');
      tokEl.className = 'ura-editor-chip-tokens';
      tokEl.textContent = formattedTokens;
      dom.appendChild(tokEl);
    }

    return dom;
  }

  override updateDOM(): boolean {
    return false;
  }

  override canInsertTextBefore(): boolean {
    return false;
  }

  override canInsertTextAfter(): boolean {
    return false;
  }

  override isTextEntity(): true {
    return true;
  }

  override exportJSON(): SerializedContextChipNode {
    return {
      ...super.exportJSON(),
      type: 'context-chip',
      version: 1,
      chipId: this.__chipId,
      prefix: this.__prefix,
      rawText: this.__rawText,
      label: this.__label,
      ...(this.__kind !== undefined ? { kind: this.__kind } : {}),
      ...(this.__tokenCount !== undefined ? { tokenCount: this.__tokenCount } : {}),
      ...(this.__payload !== undefined ? { payload: this.__payload } : {}),
    };
  }

  static override importJSON(serialized: SerializedContextChipNode): ContextChipNode {
    return $createContextChipNode({
      id: serialized.chipId,
      prefix: serialized.prefix,
      rawText: serialized.rawText,
      label: serialized.label,
      ...(serialized.kind !== undefined ? { kind: serialized.kind } : {}),
      ...(serialized.tokenCount !== undefined ? { tokenCount: serialized.tokenCount } : {}),
      ...(serialized.payload !== undefined ? { payload: serialized.payload } : {}),
    });
  }
}

export function $createContextChipNode(chip: AttachedChip): ContextChipNode {
  return $applyNodeReplacement(new ContextChipNode(chip));
}

export function $isContextChipNode(node: LexicalNode | null | undefined): node is ContextChipNode {
  return node instanceof ContextChipNode;
}
