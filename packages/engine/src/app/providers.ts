import { subscriptionProviderForHarness } from '@usagii/shared';
import { ModelListRefresher } from '../providers/model-refresh';
import type { AppFeatureContext, AppFeatureHandle } from './features';

/** Model providers and harnesses. */
export function registerProvidersFeature(ctx: AppFeatureContext): AppFeatureHandle | undefined {
  const { router, harnessInstaller: installer } = ctx;
  installer.onChange = (install) => router.emit('harnesses.installChanged', install);
  // Installing Copilot means wanting to use it, so its plan switches on; switched off later, it stays off.
  installer.onFirstInstall = async (harnessId) => {
    const providerId = subscriptionProviderForHarness(harnessId);
    if (!providerId) return;
    await ctx.worker
      .providerOp('setProviderEnabled', { providerId, enabled: true })
      .catch((error: unknown) => {
        console.error(`usagii-engine: turning on ${providerId} failed: ${String(error)}`);
      });
  };
  ctx.harnessModels.onChange = (harnessId) => router.emit('harnesses.modelsChanged', { harnessId });
  const refresher = new ModelListRefresher({
    lists: ctx.providers.lists,
    facts: ctx.modelFacts,
    onChange: () => router.emit('providers.modelsChanged', {}),
  });
  ctx.keyStore.onSet = (providerId) => refresher.keyArrived(providerId);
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
  return {
    dispose: () => {
      refresher.dispose();
      return installer.dispose();
    },
  };
}
