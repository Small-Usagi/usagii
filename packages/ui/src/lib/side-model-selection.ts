import type { MessagePartDescriptor, PermissionLevel, ReasoningEffort } from '@usagii/shared';
import type { Accessor } from 'solid-js';
import type { SideThreadAttachedSession, SideThreadSendSelection } from './side-thread-send';
import { createSyncedSignal, syncFlush, withoutSyncFlush } from './sync-signal';

/** Per-pane sandboxed model, effort, and permission selection (never mutates Main's `ChatSession`). */
export interface SideModelSelection {
  readonly route: Accessor<'fake' | 'openrouter' | 'acp'>;
  readonly harnessId: Accessor<string | null>;
  readonly modelId: Accessor<string | null>;
  readonly providerId: Accessor<string | null>;
  readonly effort: Accessor<ReasoningEffort>;
  readonly permission: Accessor<PermissionLevel>;
  readonly setSelection: (next: {
    readonly route: 'fake' | 'openrouter' | 'acp';
    readonly harnessId: string | null;
    readonly modelId: string | null;
    readonly providerId: string | null;
  }) => void;
  readonly setEffort: (effort: ReasoningEffort) => void;
  readonly setPermission: (permission: PermissionLevel) => void;
  readonly toSendSelection: (defaults?: {
    readonly presetId?: string;
    readonly permission?: PermissionLevel | null;
    readonly parts?: readonly MessagePartDescriptor[];
    readonly attachedSessions?: readonly SideThreadAttachedSession[];
  }) => SideThreadSendSelection;
}

export interface SideModelSelectionInit {
  readonly route?: 'fake' | 'openrouter' | 'acp';
  readonly harnessId?: string | null;
  readonly modelId?: string | null;
  readonly providerId?: string | null;
  readonly effort?: ReasoningEffort;
  readonly permission?: PermissionLevel | null;
}

/** Creates an isolated model/effort/permission selection store seeded once from an initial snapshot. */
export function createSideModelSelection(initial?: SideModelSelectionInit): SideModelSelection {
  const [route, setRoute] = createSyncedSignal<'fake' | 'openrouter' | 'acp'>(
    initial?.route ?? 'acp',
  );
  const [harnessId, setHarnessId] = createSyncedSignal<string | null>(initial?.harnessId ?? null);
  const [modelId, setModelId] = createSyncedSignal<string | null>(initial?.modelId ?? null);
  const [providerId, setProviderId] = createSyncedSignal<string | null>(
    initial?.providerId ?? null,
  );
  const [effort, setEffort] = createSyncedSignal<ReasoningEffort>(initial?.effort ?? 'medium');
  const [permission, setPermission] = createSyncedSignal<PermissionLevel>(
    initial?.permission ?? 'ask',
  );

  const setSelection: SideModelSelection['setSelection'] = (next) => {
    withoutSyncFlush(() => {
      setRoute(next.route);
      setHarnessId(next.route === 'acp' ? next.harnessId : null);
      setModelId(next.modelId);
      setProviderId(next.route !== 'fake' ? next.providerId : null);
    });
    syncFlush();
  };

  const toSendSelection: SideModelSelection['toSendSelection'] = (defaults) => {
    const activeRoute = route();
    const chosenModel = modelId();
    const chosenProvider = providerId();
    const chosenPermission = permission();
    const parts = defaults?.parts;
    const attachedSessions = defaults?.attachedSessions;
    return {
      presetId: defaults?.presetId ?? 'builder',
      route: activeRoute,
      harnessId: activeRoute === 'acp' ? harnessId() : null,
      ...(chosenModel !== null ? { modelId: chosenModel } : {}),
      ...(chosenModel !== null && chosenProvider !== null && activeRoute !== 'fake'
        ? { providerId: chosenProvider }
        : {}),
      effort: effort(),
      permission: chosenPermission,
      ...(parts && parts.length > 0 ? { parts } : {}),
      ...(attachedSessions && attachedSessions.length > 0 ? { attachedSessions } : {}),
    };
  };

  return {
    route,
    harnessId,
    modelId,
    providerId,
    effort,
    permission,
    setSelection,
    setEffort,
    setPermission,
    toSendSelection,
  };
}
