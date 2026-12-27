import type { IconUpstream } from './upstreams';

/** One bundled mark; the entries are in `manifest.ts`. */
export interface IconManifestEntry {
  /** `BUILTIN_PROVIDERS` provider id or `BUILTIN_HARNESS_MANIFESTS` harness id. */
  readonly id: string;
  readonly kind: 'provider' | 'harness';
  /** Monochrome `currentColor` SVG file name in this directory. */
  readonly file: string;
  /** Optional full-colour SVG file name in this directory (same upstream as `file`). */
  readonly colorFile?: string;
  /** Display name. */
  readonly label: string;
  /** Monochrome `#rrggbb` brand tint. */
  readonly tint: string;
  /** Trademark owner listed in `PROVENANCE.md`'s trademark notice. */
  readonly owner: string;
  readonly upstream: IconUpstream;
  /** Harness only: short ids (composer shorthands) that resolve to this entry. */
  readonly aliases?: readonly string[];
}
