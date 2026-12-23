import type { AppFeatureContext, AppFeatureHandle } from './features';
import { packageInstallCommand } from './package-install';

/** Model providers and harnesses. */
export function registerProvidersFeature(ctx: AppFeatureContext): AppFeatureHandle | undefined {
  ctx.router.handle('providers.installCommand', async ({ packages }) => ({
    command: await packageInstallCommand(packages),
  }));
  return undefined;
}
