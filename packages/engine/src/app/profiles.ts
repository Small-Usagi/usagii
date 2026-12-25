import type { ProfileList } from '@usagii/shared';
import type { ProfileCatalog } from '../profiles/profile-catalog';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import type { AppRouter } from './router';

/**
 * @primitive attachProfiles
 * @invariants Registers `profiles.*` over one `ProfileCatalog` and emits `profiles.changed` after every change.
 * Creating a profile never opens it.
 * @consumers `registerProfilesFeature`, `packages/engine/test/profile-catalog.test.ts`
 */
export function attachProfiles(router: AppRouter, catalog: ProfileCatalog): void {
  const list = (): ProfileList => ({ profiles: catalog.list(), openId: catalog.openId });
  const changed = (): void => router.emit('profiles.changed', list());

  router.handle('profiles.list', list);
  router.handle('profiles.create', (look) => {
    const profile = catalog.create(look);
    changed();
    return { profile };
  });
  router.handle('profiles.update', ({ id, name, icon, color }) => {
    const profile = catalog.update(id, {
      ...(name === undefined ? {} : { name }),
      ...(icon === undefined ? {} : { icon }),
      ...(color === undefined ? {} : { color }),
    });
    changed();
    return { profile };
  });
  router.handle('profiles.delete', async ({ id }) => {
    await catalog.delete(id);
    changed();
    return {};
  });
}

export function registerProfilesFeature(ctx: AppFeatureContext): AppFeatureHandle | undefined {
  attachProfiles(ctx.router, ctx.profiles);
  return undefined;
}
