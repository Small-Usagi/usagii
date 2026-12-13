import type { JSX } from '@solidjs/web';

export type DocSectionId =
  | 'overview'
  | 'foundations'
  | 'layout'
  | 'buttons'
  | 'forms'
  | 'overlays'
  | 'display'
  | 'usage'
  | 'animations'
  | 'chat'
  | 'motion-blocks'
  | 'genui'
  | 'audit';

export type DocStatus = 'canonical' | 'drift' | 'legacy';

export interface DocSectionMeta {
  readonly id: DocSectionId;
  readonly label: string;
}

export interface DocPropRow {
  readonly name: string;
  readonly type: string;
  readonly defaultValue?: string;
  readonly description: string;
}

export interface DocExample {
  readonly title: string;
  readonly description?: string;
  readonly render: () => JSX.Element;
}

export interface ComponentDocEntry {
  readonly id: string;
  readonly name: string;
  readonly section: Exclude<DocSectionId, 'overview'>;
  readonly status: DocStatus;
  readonly summary: string;
  readonly importStatement: string;
  readonly sourcePath: string;
  readonly driftNote?: string;
  readonly guidelines?: {
    readonly doUse: readonly string[];
    readonly avoid: readonly string[];
  };
  readonly props?: readonly DocPropRow[];
  readonly playground: () => JSX.Element;
  readonly examples?: readonly DocExample[];
  readonly keywords?: readonly string[];
}

export const DOC_SECTIONS: readonly DocSectionMeta[] = [
  { id: 'overview', label: 'Getting Started' },
  { id: 'foundations', label: 'Foundations' },
  { id: 'layout', label: 'Layout & Navigation' },
  { id: 'buttons', label: 'Buttons & Actions' },
  { id: 'forms', label: 'Form Controls' },
  { id: 'overlays', label: 'Overlays & Feedback' },
  { id: 'display', label: 'Cards & Display' },
  { id: 'usage', label: 'Usage Meters' },
  { id: 'animations', label: 'Animations' },
  { id: 'chat', label: 'Chat & Composer' },
  { id: 'motion-blocks', label: 'Chat Blocks' },
  { id: 'genui', label: 'GenUI' },
  { id: 'audit', label: 'Guidelines & Audit' },
];

/** The fixed heights a kit example frame may take, for panes that fill their parent. */
export type KitFrameHeight = 200 | 240 | 320 | 360 | 420 | 520 | 560;

/** The `.ura-kit-frame-h-*` class for one {@link KitFrameHeight}. */
export const kitFrameHeightClass = (height: KitFrameHeight): string => `ura-kit-frame-h-${height}`;
