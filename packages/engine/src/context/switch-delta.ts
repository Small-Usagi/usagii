import { diffSinceSwitch, type SwitchGitInput } from '../checkpoints/switch-git';
import { redactSensitiveText } from '../preview/trace-redaction';

const GIT_SHA_RE = /^[0-9a-fA-F]{7,64}$/;
/** Untracked paths listed in a warm delta (names only); more are summarised as a count. */
const WARM_DELTA_MAX_UNTRACKED = 50;
/** Byte cap for the round-trip diff; larger diffs are cut at a line boundary and marked. */
const WARM_DELTA_DIFF_MAX_BYTES = 48 * 1024;

/** Returns `sha` when it is a plausible git object name, else `null` (never stores junk). */
export function normalizeSha(sha: string | null | undefined): string | null {
  const trimmed = sha?.trim() ?? '';
  return GIT_SHA_RE.test(trimmed) ? trimmed : null;
}

/**
 * Changes since the switch base (committed + uncommitted tracked edits), plus the names of
 * untracked files. Returns `null` when git cannot produce it, so the caller falls back to a full
 * snapshot instead of an empty delta. `withNextBase` also returns the base for the switch now being
 * made, so switching back reads the working files once.
 */
export async function renderSwitchDelta(
  input: SwitchGitInput & { readonly preSwitchSha: string; readonly withNextBase: boolean },
): Promise<{ readonly text: string; readonly nextBase: string | null } | null> {
  const base = normalizeSha(input.preSwitchSha);
  if (!base) return null;
  const delta = await diffSinceSwitch({ ...input, base, maxBytes: WARM_DELTA_DIFF_MAX_BYTES });
  if (!delta) return null;
  const parts: string[] = [];
  const diff = delta.text.trim();
  if (diff) parts.push(diff);
  if (delta.truncated) {
    parts.push(
      `[diff truncated at ${WARM_DELTA_DIFF_MAX_BYTES / 1024} KB; run \`git diff ${base}\` for the rest]`,
    );
  }
  if (delta.untracked.length > 0) {
    const shown = delta.untracked.slice(0, WARM_DELTA_MAX_UNTRACKED);
    const more = delta.untracked.length - shown.length;
    parts.push(
      `Untracked files (may predate the switch):\n${shown.map((n) => `- ${n}`).join('\n')}${more > 0 ? `\n- ... and ${more} more` : ''}`,
    );
  }
  return { text: redactSensitiveText(parts.join('\n\n')), nextBase: delta.nextBase };
}
