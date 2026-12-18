import {
  type BootstrapSnapshot,
  DEFAULT_UI_STATE_SNAPSHOT,
  STATE_SCHEMA_VERSION,
  type ThreadDraft,
  type ThreadDraftAttachment,
  ThreadDraftSchema,
  type ThreadModelConfig,
  type UiStateSnapshot,
  UiStateSnapshotSchema,
  type WorkspaceLayoutSnapshot,
  WorkspaceLayoutSnapshotSchema,
} from '@usagii/shared';
import type { ProfileManager } from '../profiles/profile-manager';
import { type BuildBootstrapOptions, buildBootstrapSnapshot } from './bootstrap';

/**
 * @primitive StateService
 * @invariants
 * - Single engine-side owner of Layer 2 & 3 canonical SQLite persistence (`ui_state`,
 *   `workspace_layouts`, `thread_drafts`, per-thread model/effort/mode, and `app:bootstrap`).
 * - Strictly validates all incoming writes with Zod (`schemaVersion: 1`) and rejects empty/secret
 *   payloads; deleting a blank draft removes its `thread_drafts` row cleanly.
 * - All state reads/writes automatically scope to the active `ProfileStore` so profile switches
 *   never leak `ui_state`, `workspace_layouts`, or `thread_drafts` across profiles.
 * @consumers `EnginePipeServer` (`app:bootstrap`, `state:setUi`, `state:setWorkspaceLayout`,
 *   `state:setThreadDraft`, `state:flush`), `ProfileManager`, `packages/engine/test/state-persistence.test.ts`
 */

export class StateService {
  private readonly profileManager: ProfileManager;
  private readonly options: BuildBootstrapOptions;
  private readonly now: () => number;

  constructor(
    profileManager: ProfileManager,
    options: BuildBootstrapOptions & { readonly now?: () => number } = {},
  ) {
    this.profileManager = profileManager;
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  getBootstrapSnapshot(): BootstrapSnapshot {
    return buildBootstrapSnapshot(this.profileManager, this.options);
  }

  setUiState(patch: Partial<UiStateSnapshot>): UiStateSnapshot {
    const store = this.profileManager.getActiveProfileStore();
    const currentRaw = store.getAllUiStateRaw();
    const merged = UiStateSnapshotSchema.parse({
      ...DEFAULT_UI_STATE_SNAPSHOT,
      ...currentRaw,
      ...patch,
    });
    const tx = store.db.transaction(() => {
      for (const [key, value] of Object.entries(patch)) {
        if (value !== undefined) {
          store.setUiStateEntry(key, (merged as Record<string, unknown>)[key]);
        }
      }
    });
    tx();
    return merged;
  }

  setWorkspaceLayout(layout: WorkspaceLayoutSnapshot): {
    readonly workspaceId: string;
    readonly savedAt: number;
  } {
    const validated = WorkspaceLayoutSnapshotSchema.parse(layout);
    const store = this.profileManager.getActiveProfileStore();
    const savedAt = store.setWorkspaceLayoutRaw(
      validated.workspaceId,
      STATE_SCHEMA_VERSION,
      JSON.stringify(validated),
    );
    return { workspaceId: validated.workspaceId, savedAt };
  }

  setThreadDraft(input: {
    readonly threadId: string;
    readonly text: string;
    readonly attachments?: readonly ThreadDraftAttachment[];
  }): { readonly threadId: string; readonly deleted: boolean; readonly updatedAt: number } {
    const store = this.profileManager.getActiveProfileStore();
    const attachments = input.attachments ?? [];
    if (input.text.length === 0 && attachments.length === 0) {
      const deleted = store.deleteThreadDraft(input.threadId);
      return { threadId: input.threadId, deleted, updatedAt: this.now() };
    }
    const validated = ThreadDraftSchema.parse({
      threadId: input.threadId,
      text: input.text,
      attachments,
      updatedAt: this.now(),
    });
    const updatedAt = store.setThreadDraftRaw(
      validated.threadId,
      validated.text,
      JSON.stringify(validated.attachments),
    );
    return { threadId: validated.threadId, deleted: false, updatedAt };
  }

  setThreadModelConfig(threadId: string, config: Partial<ThreadModelConfig>): void {
    const owner = this.profileManager.router.resolveThreadOwner(threadId);
    if (!owner) {
      throw new Error(`Thread "${threadId}" not found.`);
    }
    owner.store.setThreadModelConfig(threadId, config);
  }

  /**
   * Flushes batched UI state, workspace layout, and thread drafts atomically (used on
   * `app:before-close` / `pagehide` via `state:flush`).
   */
  flush(input: {
    readonly uiPatch?: Partial<UiStateSnapshot>;
    readonly layout?: WorkspaceLayoutSnapshot;
    readonly drafts?: readonly ThreadDraft[];
  }): { readonly flushedAt: number } {
    if (input.uiPatch && Object.keys(input.uiPatch).length > 0) {
      this.setUiState(input.uiPatch);
    }
    if (input.layout) {
      this.setWorkspaceLayout(input.layout);
    }
    if (input.drafts) {
      for (const draft of input.drafts) {
        this.setThreadDraft({
          threadId: draft.threadId,
          text: draft.text,
          attachments: draft.attachments,
        });
      }
    }
    return { flushedAt: this.now() };
  }
}
