import { subscriptionProviderForHarness } from '@usagii/shared';
import { acpAuthenticate } from '../acp/handshake';
import { probeInstalledHarnesses } from '../acp/probe';
import { acpProgram } from '../bridges/launch';
import { harnessEnv } from '../profiles/harness-accounts';
import { ModelListRefresher } from '../providers/model-refresh';
import { ProviderOAuthService } from '../providers/oauth';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import { AppError } from './router';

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
  const oauth = new ProviderOAuthService({
    secrets: ctx.secrets,
    onChange: (account) => router.emit('providers.oauth.changed', { account }),
  });
  ctx.providers.setOAuth(oauth);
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
  router.handle('harnesses.authenticate', async ({ harnessId, methodId }) => {
    await ctx.registry.checked();
    const manifest = ctx.registry.getManifest(harnessId);
    const binaryPath =
      ctx.registry.resolvedBinary(harnessId) ?? manifest?.executableCandidates.win32[0] ?? null;
    if (!manifest || !binaryPath) throw new AppError('not_found');
    const [program, args] = acpProgram(harnessId, binaryPath, manifest.acpArgs);
    const ok = await acpAuthenticate(
      {
        binaryPath: program,
        args,
        env: { ...manifest.defaultEnv, ...harnessEnv(process.env, harnessId) },
      },
      methodId,
    );
    if (ok) {
      await probeInstalledHarnesses(ctx.registry).catch(() => undefined);
    }
    return { ok };
  });
  router.handle('providers.oauth.status', async () => ({
    accounts: await oauth.listStatuses(),
  }));
  router.handle('providers.oauth.start', async ({ providerId, mode }) => {
    try {
      return await oauth.startSignIn(providerId, mode);
    } catch (error) {
      const code = error instanceof Error ? error.message : 'oauth_failed';
      throw new AppError(code);
    }
  });
  router.handle('providers.oauth.cancel', async ({ providerId }) => ({
    account: await oauth.cancelSignIn(providerId),
  }));
  router.handle('providers.oauth.signOut', async ({ providerId }) => ({
    account: await oauth.signOut(providerId),
  }));
  router.handle('providers.oauth.models', async ({ providerId }) => ({
    models: await oauth.fetchModels(providerId),
  }));
  return {
    dispose: () => {
      oauth.dispose();
      refresher.dispose();
      return installer.dispose();
    },
  };
}
