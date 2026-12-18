export {
  createFakeAppearanceIpc,
  createStaticMediaPort,
  mountLayoutShell,
} from './appearance-ipc';
export {
  DEFAULT_OPENCODE_HARNESS,
  type FakeChatSessionOptions,
  makeBaseChatSession,
  makeFakeChatSession,
  makeHydratedTurn,
} from './chat-session';
export {
  composerText,
  createStatefulChatIpc,
  flush,
  resetChatWorkspaceStorage,
  type SendInput,
  type StoredThread,
  type StoredTurn,
  selectPassage,
  typeComposer,
} from './chat-workspace-harness';
export {
  flushMacrotasks,
  flushMicrotasks,
  tick,
  waitForCondition,
} from './timing';
