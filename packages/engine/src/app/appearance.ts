import { interfaceFontSchema } from '@usagii/shared';
import type { AppFeatureContext, AppFeatureHandle } from './features';

/** Appearance extras: the fonts of this computer, from the desktop host. */
export function registerAppearanceFeature(ctx: AppFeatureContext): AppFeatureHandle | undefined {
  ctx.router.handle('appearance.deviceFonts', async () => {
    const raw = await ctx.host.request<unknown>('fonts.list', {}, { timeoutMs: 10_000 });
    const names = Array.isArray(raw) ? raw.filter((name) => typeof name === 'string') : [];
    // Only names the setting accepts, so every listed font can be chosen.
    const fonts = [...new Set(names)]
      .filter((name) => interfaceFontSchema.safeParse(`device:${name}`).success)
      .sort((a, b) => a.localeCompare(b))
      .slice(0, 4096);
    return { fonts };
  });
  return undefined;
}
