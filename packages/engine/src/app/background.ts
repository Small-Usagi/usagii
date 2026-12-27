import type { AppFeatureContext, AppFeatureHandle } from './features';

/** The commands an agent left running, for the pill in the chat's title bar. */
export function registerBackgroundFeature(ctx: AppFeatureContext): AppFeatureHandle {
  const { backgroundCommands } = ctx.chat;
  ctx.router.handle('background.list', ({ threadId }) => ({
    commands: backgroundCommands.list(threadId),
  }));
  ctx.router.handle('background.stop', async ({ threadId, id }) => ({
    stopped: await backgroundCommands.stop(threadId, id),
  }));
  const dispose = backgroundCommands.subscribe((threadId, commands) => {
    ctx.router.emit('background.changed', { threadId, commands });
  });
  return { dispose };
}
