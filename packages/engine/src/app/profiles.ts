import { dirname } from 'node:path';
import type { ProfileList, ProjectRecord, SettingsGroup } from '@usagii/shared';
import { removeWslAccounts, stopAccountPrograms } from '../profiles/harness-accounts';
import type { ProfileCatalog } from '../profiles/profile-catalog';
import { ProfileSwitcher, type ProfileSwitcherDeps } from '../profiles/profile-switcher';
import { reloadSettingsGroup, type SharedSettings } from '../profiles/shared-settings';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import type { AppRouter } from './router';

/**
 * @primitive attachProfiles
 * @invariants Registers `profiles.*` over one `ProfileCatalog` and emits `profiles.changed` after every change.
 * Creating a profile never opens it; `profiles.switch` does, through one `ProfileSwitcher`. Deleting one first removes
 * its API keys and browser data, so a failure leaves a profile that can be deleted again and never a lost key.
 * Creating the first other profile starts sharing Default's settings.
 * @consumers `registerProfilesFeature`, `packages/engine/test/profile-catalog.test.ts`
 */
export function attachProfiles(
  router: AppRouter,
  catalog: ProfileCatalog,
  deps: Pick<ProfileSwitcherDeps, 'work' | 'restart'> & {
    /** Removes the API keys and browser data the desktop host keeps for a profile. */
    readonly forget: (id: string) => Promise<unknown>;
    readonly shared: Pick<SharedSettings, 'own' | 'open' | 'setOwn' | 'projects' | 'setProject'>;
    /** Names of the variables the open profile set for a project. */
    readonly envNames: (projectId: string) => Promise<readonly string[]>;
    /** The shared values of this group came back into the open profile. */
    readonly onSharedAgain: (group: SettingsGroup) => Promise<void>;
  },
): ProfileSwitcher {
  const list = (): ProfileList => ({
    profiles: catalog.list(),
    openId: catalog.openId,
    ...(switcher.waitingFor ? { waitingFor: switcher.waitingFor } : {}),
    ...(catalog.failedId ? { failedId: catalog.failedId } : {}),
    ...(deps.shared.own ? { ownSettings: [...deps.shared.own] } : {}),
    ...(deps.shared.projects
      ? {
          sharedProjects: [...deps.shared.projects.projects],
          sharedSessions: [...deps.shared.projects.withSessions],
        }
      : {}),
  });
  const changed = (): void => router.emit('profiles.changed', list());
  const switcher = new ProfileSwitcher({ ...deps, catalog, onChange: changed });

  router.handle('profiles.list', list);
  router.handle('profiles.create', async (look) => {
    const profile = catalog.create(look);
    // The first other profile: from now on there is someone to share Default's settings with.
    if (catalog.list().length === 2) await deps.shared.open('restart');
    changed();
    return { profile };
  });
  router.handle('profiles.update', ({ id, name, icon, color, image }) => {
    const profile = catalog.update(id, {
      ...(name === undefined ? {} : { name }),
      ...(icon === undefined ? {} : { icon }),
      ...(color === undefined ? {} : { color }),
      ...(image === undefined ? {} : { image }),
    });
    changed();
    return { profile };
  });
  router.handle('profiles.delete', async ({ id }) => {
    catalog.requireDeletable(id);
    if (switcher.waitingFor === id) switcher.cancel();
    await stopAccountPrograms(dirname(catalog.dbPath(id)));
    await removeWslAccounts(id, dirname(catalog.dbPath(id)));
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
  router.handle('profiles.setOwnSettings', async ({ group, own }) => {
    await deps.shared.setOwn(group, own);
    if (!own) await deps.onSharedAgain(group);
    changed();
    return {};
  });
  router.handle('profiles.shareProject', async ({ projectId, share }) => {
    const envNames = share === 'nothing' ? [] : await deps.envNames(projectId);
    await deps.shared.setProject(projectId, share, envNames);
    changed();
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
    shared: ctx.sharedSettings,
    envNames: async (projectId) => {
      const projects = await ctx.worker.projectOp<ProjectRecord[]>('listProjects', undefined);
      const project = projects.find((item) => item.projectId === projectId);
      return project ? ctx.projectOverrides.envNames(project.rootPath) : [];
    },
    onSharedAgain: (group) => reloadSettingsGroup(group, ctx),
  });
  void ctx.sharedSettings
    .receiveSessions()
    .then((any) => any && ctx.router.emit('profiles.sessionsArrived', {}))
    .catch(() => undefined);
  return { dispose: () => switcher.dispose() };
}
