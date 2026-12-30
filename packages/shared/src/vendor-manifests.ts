import { CRUSH_MANIFEST } from './crush-manifest';
import { JOUZU_MANIFEST } from './jouzu-manifest';
import { STEP_CODE_MANIFEST } from './step-code-manifest';
import { TYPO_MANIFEST } from './typo-manifest';

/** The manifests with a file of their own; they come last in `BUILTIN_HARNESS_MANIFESTS`. */
export const VENDOR_MANIFESTS = [JOUZU_MANIFEST, CRUSH_MANIFEST, STEP_CODE_MANIFEST, TYPO_MANIFEST];
