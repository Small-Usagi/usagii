import type { MessagePartDescriptor, PermissionLevel, ReasoningEffort } from '@usagii/shared';

/** Session reference whose transcript should be expanded into the prompt before `thread.send`. */
export interface SideThreadAttachedSession {
  readonly threadId: string;
  readonly refId: string;
  readonly label: string;
}

/** The send-side fields a side pane passes to `thread.send`. */
export interface SideThreadSendSelection {
  readonly presetId?: string;
  readonly route?: 'fake' | 'openrouter' | 'acp';
  readonly harnessId?: string | null;
  readonly modelId?: string;
  readonly providerId?: string;
  readonly effort?: ReasoningEffort;
  readonly permission?: PermissionLevel;
  readonly parts?: readonly MessagePartDescriptor[];
  readonly attachedSessions?: readonly SideThreadAttachedSession[];
}
