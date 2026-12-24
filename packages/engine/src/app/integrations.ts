import { githubLogins } from '../mcp/github-cli';
import type { McpService } from '../mcp/service';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import { AppError, type AppRouter } from './router';

/**
 * @primitive attachIntegrations
 * @invariants GitHub lets no other app sign in to its server without being registered there, so it is connected with
 * the login the GitHub CLI already has (`cli_missing` / `cli_signed_out` when there is none). Every other service signs
 * in on its own page in the user's browser.
 * @consumers `registerIntegrationsFeature`, `packages/engine/test/app-mcp.test.ts`
 */
export function attachIntegrations(
  router: AppRouter,
  mcp: Pick<McpService, 'connectIntegration' | 'setMain' | 'removeAccount' | 'list'>,
  logins: typeof githubLogins = githubLogins,
): void {
  router.handle('integrations.cli', () => logins());
  router.handle('integrations.connect', async ({ vendor, host, cli }) => {
    if (vendor !== 'github') {
      if (host !== undefined && vendor !== 'gitlab') throw new AppError('no_own_server');
      return await mcp.connectIntegration({ vendor, host });
    }
    const has = await logins();
    if (!has.installed) throw new AppError('cli_missing');
    const used = (await mcp.list()).find((server) => server.vendor === 'github')?.accounts ?? [];
    const login = cli ?? has.logins.find((name) => !used.some((account) => account.login === name));
    if (!login || !has.logins.includes(login)) throw new AppError('cli_signed_out');
    return await mcp.connectIntegration({ vendor, cli: login });
  });
  router.handle('integrations.setMain', async ({ id, account }) => {
    await mcp.setMain(id, account);
    return {};
  });
  router.handle('integrations.removeAccount', async ({ id, account }) => {
    await mcp.removeAccount(id, account);
    return {};
  });
}

/** Services connected with one sign-in. */
export function registerIntegrationsFeature(ctx: AppFeatureContext): AppFeatureHandle | undefined {
  attachIntegrations(ctx.router, ctx.mcp);
  return undefined;
}
