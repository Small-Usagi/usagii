import type { Message } from '@usagii/shared';
import type { AppearanceSessionIpc } from './appearance-session';
import { type ChatSessionIpc, createChatIpc } from './engine-ipc/chat';
import type { ContextItemsIpc } from './engine-ipc/context-items';
import { createDailyDriverIpc, type DailyDriverIpc } from './engine-ipc/daily-driver';
import {
  createPlatformIpc,
  type ExtensibilitySessionIpc,
  type ParallelSessionIpc,
  type QualificationSessionIpc,
} from './engine-ipc/platform';
import { createProviderIpc, type ProviderSessionIpc } from './engine-ipc/providers';
import {
  createPushFrameBus,
  PUSH_BUS_DEDUPE_WINDOW,
  type PushFrameBus,
  type PushFrameBusOptions,
  type PushSubscribeOptions,
} from './engine-ipc/push-bus';
import {
  type ContextSessionIpc,
  createSettingsIpc,
  type HotkeySettingsIpc,
  type OptionalToolsSessionIpc,
  type ProjectSettingsIpc,
  type SkillsImportSessionIpc,
  type ThreadTitleSettingsIpc,
  type UsageSettingsIpc,
} from './engine-ipc/settings';
import {
  createSubagentIpc,
  type SubagentDispatchIpc,
  type SubagentSessionIpc,
} from './engine-ipc/subagents';
import {
  AppearanceIpcError,
  type AttachedInfo,
  createEngineTransport,
  createLifecycleIpc,
  createRecentIdSet,
  ENGINE_RECONNECTED_EVENT,
  ENGINE_STATUS_EVENT,
  type EngineLinkStatus,
  GENUI_FRAME_EVENT,
  type InvokeFn,
  type ListenFn,
  type PayloadOf,
  type RecentIdSet,
} from './engine-ipc/transport';
import { createWorkspaceIpc, type WorkspaceSessionIpc } from './engine-ipc/workspace';

export {
  AppearanceIpcError,
  type AttachedInfo,
  type ChatSessionIpc,
  type ContextItemsIpc,
  type ContextSessionIpc,
  createPushFrameBus,
  createRecentIdSet,
  type DailyDriverIpc,
  ENGINE_RECONNECTED_EVENT,
  ENGINE_STATUS_EVENT,
  type EngineLinkStatus,
  type ExtensibilitySessionIpc,
  GENUI_FRAME_EVENT,
  type HotkeySettingsIpc,
  type InvokeFn,
  type ListenFn,
  type OptionalToolsSessionIpc,
  type ParallelSessionIpc,
  type PayloadOf,
  type ProjectSettingsIpc,
  type ProviderSessionIpc,
  PUSH_BUS_DEDUPE_WINDOW,
  type PushFrameBus,
  type PushFrameBusOptions,
  type PushSubscribeOptions,
  type QualificationSessionIpc,
  type RecentIdSet,
  type SkillsImportSessionIpc,
  type SubagentDispatchIpc,
  type SubagentSessionIpc,
  type ThreadTitleSettingsIpc,
  type UsageSettingsIpc,
  type WorkspaceSessionIpc,
};

export interface EngineIpc
  extends AppearanceSessionIpc,
    ChatSessionIpc,
    WorkspaceSessionIpc,
    HotkeySettingsIpc,
    ProviderSessionIpc,
    ParallelSessionIpc,
    ExtensibilitySessionIpc,
    QualificationSessionIpc,
    SkillsImportSessionIpc,
    ContextSessionIpc,
    OptionalToolsSessionIpc,
    SubagentSessionIpc,
    SubagentDispatchIpc,
    UsageSettingsIpc,
    ThreadTitleSettingsIpc,
    DailyDriverIpc,
    ProjectSettingsIpc {
  deleteTheme(themeId: string): Promise<PayloadOf<'appearance.state'>>;
  attach(): Promise<AttachedInfo>;
  detach(): Promise<void>;
  getStatus(id?: string): Promise<Message>;
  runFakeStream(
    streamId: string,
    seed: number,
    tokensPerSecond: number,
    maxTokens: number,
  ): Promise<Message[]>;
  quit(drainTimeoutMs?: number): Promise<void>;
}

/** Injecting `invoke` lets unit tests run without a WebView. */
export function createEngineIpc(invoke: InvokeFn, listen?: ListenFn): EngineIpc {
  const transport = createEngineTransport(invoke, listen);
  const pushBus = createPushFrameBus(listen);

  return {
    ...createSettingsIpc(transport),
    ...createChatIpc(transport, pushBus),
    ...createWorkspaceIpc(transport, pushBus),
    ...createProviderIpc(transport),
    ...createPlatformIpc(transport),
    ...createSubagentIpc(transport, pushBus),
    ...createDailyDriverIpc(transport),
    ...createLifecycleIpc(transport),
  };
}
