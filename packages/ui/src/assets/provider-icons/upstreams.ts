/** Where a group of SVG files was taken from, and under which license. */
export interface IconUpstream {
  readonly kind: 'lobe-icons' | 'orca' | 'acp-registry' | 'vendor';
  /** Human name used in `PROVENANCE.md`. */
  readonly name: string;
  /** Short owner name used in the license sentence of the trademark notice. */
  readonly shortName: string;
  readonly repo: string;
  /** Upstream commit the files were taken from, or `null` when it was not recorded at import time. */
  readonly commit: string | null;
  /** Branch the commit was the head of at fetch time, when recorded. */
  readonly ref?: string;
  /** Date the upstream was fetched (`YYYY-MM-DD`), when recorded. */
  readonly fetchedAt?: string;
  /** Path of the source file(s) inside the upstream repo. */
  readonly path: string;
  /**
   * SPDX license identifier. Full texts live in `./LICENSE` and `./LICENSE-APACHE-2.0`. `null`: the vendor's own mark from
   * its website, published without a license and shown only to name its product.
   */
  readonly license: 'MIT' | 'Apache-2.0' | null;
  readonly copyright?: string;
}

export const LOBE_ICONS: IconUpstream = {
  kind: 'lobe-icons',
  name: 'LobeHub lobe-icons',
  shortName: 'LobeHub',
  repo: 'https://github.com/lobehub/lobe-icons',
  commit: '05260484d9f4de68f90cc87a634ae68fa4043efd',
  ref: 'master',
  fetchedAt: '2026-11-28',
  path: 'packages/static-svg/icons/<name>.svg',
  license: 'MIT',
  copyright: '(c) 2023 LobeHub',
};

export const ORCA: IconUpstream = {
  kind: 'orca',
  name: 'Stably AI Orca',
  shortName: 'Orca',
  repo: 'https://github.com/stablyai/orca',
  commit: null,
  path: 'src/renderer/src/components/agent/icons/agent-icon-glyphs.tsx',
  license: 'MIT',
};

export const ACP_REGISTRY: IconUpstream = {
  kind: 'acp-registry',
  name: 'the ACP registry',
  shortName: 'ACP registry',
  repo: 'https://github.com/agentclientprotocol/registry',
  commit: 'd934b25683b08405aff636439f5fd4826ba41e9d',
  path: '<name>/icon.svg',
  license: 'Apache-2.0',
};

export const JOUZU: IconUpstream = {
  kind: 'vendor',
  name: 'Jouzu',
  shortName: 'Jouzu',
  repo: 'https://github.com/shisa-ai/jouzu',
  commit: 'cbdf9196486acdc1afe210dd4e149504fb86d099',
  path: 'apps/launcher/src/assets/jouzu.svg',
  license: 'Apache-2.0',
};

/** Its repository's license (FSL-1.1-MIT) covers the code; the mark is used only to name the product. */
export const CRUSH: IconUpstream = {
  kind: 'vendor',
  name: 'Crush',
  shortName: 'Crush',
  repo: 'https://github.com/charmbracelet/crush',
  commit: null,
  fetchedAt: '2026-12-28',
  path: 'internal/oauth/callback/heartbit.svg',
  license: null,
};

export const TYPO: IconUpstream = {
  kind: 'vendor',
  name: 'Typo',
  shortName: 'Typo',
  repo: 'https://github.com/TheFreeIntelligenceCompany/typo',
  commit: '84951843c10d5310e97f7dc3bd82ad748c48480e',
  fetchedAt: '2026-12-30',
  path: 'docs/brand/mark-a-slip.svg',
  license: 'MIT',
  copyright: '(c) 2026 dennisonbertram',
};

export const FX_SITE: IconUpstream = {
  kind: 'vendor',
  name: 'fx',
  shortName: 'fx',
  repo: 'https://fx.sh/',
  commit: null,
  fetchedAt: '2026-12-26',
  path: 'icon.svg',
  license: null,
};

export const PERCH_SITE: IconUpstream = {
  kind: 'vendor',
  name: 'Perch AI',
  shortName: 'Perch AI',
  repo: 'https://www.perchai.app/',
  commit: null,
  fetchedAt: '2026-12-25',
  path: 'home page mark',
  license: null,
};

export const BLACKBOX_SITE: IconUpstream = {
  kind: 'vendor',
  name: 'Blackbox AI',
  shortName: 'Blackbox AI',
  repo: 'https://docs.blackbox.ai/',
  commit: null,
  fetchedAt: '2026-12-25',
  path: 'favicon.svg',
  license: null,
};
