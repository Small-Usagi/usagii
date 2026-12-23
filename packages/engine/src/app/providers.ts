import type { AppFeatureContext, AppFeatureHandle } from './features';

/** Model providers and harnesses. */
export function registerProvidersFeature(ctx: AppFeatureContext): AppFeatureHandle | undefined {
  const { router, harnessInstaller: installer } = ctx;
  installer.onChange = (install) => router.emit('harnesses.installChanged', install);
  ctx.harnessModels.onChange = (harnessId) => router.emit('harnesses.modelsChanged', { harnessId });
  router.handle('harnesses.installs', () => ({ installs: installer.list() }));
  router.handle('harnesses.install', ({ harnessId }) => {
    installer.install(harnessId);
    return {};
  });
  router.handle('harnesses.cancelInstall', ({ harnessId }) => {
    installer.cancel(harnessId);
    return {};
  });
  router.handle('harnesses.uninstall', async ({ harnessId }) => {
    await installer.uninstall(harnessId);
    return {};
  });
  return { dispose: () => installer.dispose() };
}
