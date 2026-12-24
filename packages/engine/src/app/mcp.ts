import { findServers } from '../mcp/found';
import type { McpService } from '../mcp/service';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import { AppError, type AppRouter } from './router';

/**
 * @primitive attachMcp
 * @invariants
 * - `mcp.found` answers with names of variables only; `mcp.import` reads the values itself, so they never pass
 *   through the UI.
 * - Importing skips servers whose name is taken instead of failing halfway.
 * @consumers `registerMcpFeature`, `packages/engine/test/app-mcp.test.ts`
 */
export function attachMcp(
  router: AppRouter,
  mcp: McpService,
  find: typeof findServers = findServers,
): void {
  const done = async (work: Promise<unknown>) => {
    await work;
    return {};
  };
  router.handle('mcp.list', async () => ({ servers: await mcp.list() }));
  router.handle('mcp.add', async (input) => ({ id: await mcp.add(input) }));
  router.handle('mcp.edit', (input) => done(mcp.edit(input)));
  router.handle('mcp.setVariable', (input) => done(mcp.setVariable(input)));
  router.handle('mcp.removeVariable', ({ id, name }) => done(mcp.removeVariable(id, name)));
  router.handle('mcp.connect', ({ id }) => done(mcp.reconnect(id)));
  router.handle('mcp.remove', ({ id }) => done(mcp.remove(id)));
  router.handle('mcp.signIn', ({ id, account }) => mcp.signIn(id, account));
  router.handle('mcp.signOut', ({ id, account }) => done(mcp.signOut(id, account)));
  router.handle('mcp.found', async () => ({
    groups: (await find()).map(({ from, servers }) => ({
      from,
      servers: servers.map(({ name, address, variables }) => ({
        name,
        address,
        variables: variables.map((variable) => variable.name),
      })),
    })),
  }));
  router.handle('mcp.import', async ({ servers }) => {
    const found = await find();
    for (const wanted of servers) {
      const server = found
        .find((group) => group.from === wanted.from)
        ?.servers.find((entry) => entry.name === wanted.name);
      if (!server) continue;
      await mcp
        .add({
          name: server.name,
          address: server.address,
          runsIn: 'windows',
          variables: server.variables.filter(
            ({ name, value }) => value !== '' && /^[^\s:=]{1,128}$/.test(name),
          ),
        })
        .catch((error: unknown) => {
          if (!(error instanceof AppError && error.code === 'name_taken')) throw error;
        });
    }
    return {};
  });
}

/** The user's own MCP servers. */
export function registerMcpFeature(ctx: AppFeatureContext): AppFeatureHandle | undefined {
  attachMcp(ctx.router, ctx.mcp);
  return { dispose: () => ctx.mcp.dispose() };
}
