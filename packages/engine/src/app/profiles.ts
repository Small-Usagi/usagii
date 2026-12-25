import { dirname } from 'node:path';
import type { ProfileList } from '@usagii/shared';
import { stopAccountPrograms } from '../profiles/harness-accounts';
import type { ProfileCatalog } from '../profiles/profile-catalog';
import { ProfileSwitcher, type ProfileSwitcherDeps } from '../profiles/profile-switcher';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import type { AppRouter } from './router';

/**
 * @primitive attachProfiles
 * @invariants Registers `profiles.*` over one `ProfileCatalog` and emits `profiles.changed` after every change.
 * Creating a profile never opens it; `profiles.switch` does, through one `ProfileSwitcher`. Deleting one first removes
 * its API keys and browser data, so a failure leaves a profile that can be deleted again and never a lost key.
 * @consumers `registerProfilesFeature`, `packages/engine/test/profile-catalog.test.ts`
 */
export function attachProfiles(
  router: AppRouter,
  catalog: ProfileCatalog,
  deps: Pick<ProfileSwitcherDeps, 'work' | 'restart'> & {
    /** Removes the API keys and browser data the desktop host keeps for a profile. */
    readonly forget: (id: string) => Promise<unknown>;
  },
): ProfileSwitcher {
  const list = (): ProfileList => ({
    profiles: catalog.list(),
    openId: catalog.openId,
    ...(switcher.waitingFor ? { waitingFor: switcher.waitingFor } : {}),
    ...(catalog.failedId ? { failedId: catalog.failedId } : {}),
  });
  const changed = (): void => router.emit('profiles.changed', list());
  const switcher = new ProfileSwitcher({ ...deps, catalog, onChange: changed });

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
    catalog.requireDeletable(id);
    if (switcher.waitingFor === id) switcher.cancel();
    await stopAccountPrograms(dirname(catalog.dbPath(id)));
    await deps.forget(id);
    await catalog.delete(id);
    changed();
    return {};
  });
  router.handle('profiles.switch', ({ id, when }) => switcher.switchTo(id, when));
  router.handle('profiles.cancelSwitch', () => {
    switcher.cancel();
    return {};
  });
  router.handle('profiles.dismissFailed', () => {
    catalog.dismissFailed();
    changed();
    return {};
  });
  return switcher;
}

export function registerProfilesFeature(ctx: AppFeatureContext): AppFeatureHandle | undefined {
  const switcher = attachProfiles(ctx.router, ctx.profiles, {
    work: ctx.profileWork,
    restart: () => ctx.host.request('engine.switch'),
    forget: (id) => ctx.host.request('profile.forget', { id }),
  });
  return { dispose: () => switcher.dispose() };
}
