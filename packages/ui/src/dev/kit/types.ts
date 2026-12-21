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
  | 'timeline'
  | 'side-chat'
  | 'workspace'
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
  { id: 'animations', label: 'Motion' },
  { id: 'buttons', label: 'Buttons & Actions' },
  { id: 'forms', label: 'Form Controls' },
  { id: 'overlays', label: 'Overlays & Feedback' },
  { id: 'display', label: 'Cards & Display' },
  { id: 'layout', label: 'Navigation & Tabs' },
  { id: 'chat', label: 'Composer' },
  { id: 'timeline', label: 'Chat Timeline' },
  { id: 'side-chat', label: 'Side Chat' },
  { id: 'workspace', label: 'Workspace Panes' },
  { id: 'usage', label: 'Usage Meters' },
  { id: 'genui', label: 'GenUI' },
  { id: 'audit', label: 'Guidelines & Audit' },
];

/** The fixed heights a kit example frame may take, for panes that fill their parent. */
export type KitFrameHeight = 200 | 240 | 320 | 360 | 420 | 520 | 560;

/** The `.ura-kit-frame-h-*` class for one {@link KitFrameHeight}. */
export const kitFrameHeightClass = (height: KitFrameHeight): string => `ura-kit-frame-h-${height}`;
