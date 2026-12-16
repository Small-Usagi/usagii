/**
 * @primitive Safe line-buffered OpenUI Lang statement merger & validator (engine service).
 * @invariants
 * - Uses `@openuidev/lang-core`'s `mergeStatements` + `createStreamingParser` to merge incremental
 *   `editMode` patches onto an existing OpenUI Lang program.
 * - While streaming (`isFinal === false`), buffers incomplete trailing lines (merging only
 *   newline-terminated statements) so partial tokens never corrupt or flicker the live widget.
 * - Verifies the merged program retains a valid `root` statement and parses cleanly before
 *   returning `ok: true`; malformed or root-less patches fail closed with `ok: false` and preserve
 *   the last valid source verbatim.
 * @consumers `GenerativeUiStreamTransformer`, `DurableChatService`, `packages/engine/test/`
 */
import {
  createStreamingParser,
  type LibraryJSONSchema,
  mergeStatements,
} from '@openuidev/lang-core';

export interface MergeOpenUiPatchInput {
  readonly existingSource: string;
  readonly patchSource: string;
  readonly schema: LibraryJSONSchema;
  readonly isFinal: boolean;
}

export interface MergeOpenUiPatchResult {
  readonly ok: boolean;
  readonly mergedSource: string;
  readonly changed: boolean;
  readonly error?: string;
}

const ROOT_STATEMENT_RE = /^\s*root\s*=/m;

/**
 * Strips any incomplete trailing line (text after the last `\n`) when streaming so mid-token
 * statements are never passed to `mergeStatements`.
 */
export function extractCompletePatchLines(patchSource: string, isFinal: boolean): string {
  if (isFinal) return patchSource.trim();
  const lastNewline = patchSource.lastIndexOf('\n');
  if (lastNewline === -1) return '';
  return patchSource.slice(0, lastNewline).trim();
}

/**
 * Safely merges an incremental OpenUI Lang patch onto `existingSource` with validation and rollback.
 * When `ok === false`, `mergedSource` is guaranteed to equal `existingSource`.
 */
export function mergeOpenUiPatchSafe(input: MergeOpenUiPatchInput): MergeOpenUiPatchResult {
  const existing = input.existingSource.trim();
  const effectivePatch = extractCompletePatchLines(input.patchSource, input.isFinal);

  if (effectivePatch.length === 0) {
    if (input.isFinal) {
      return {
        ok: false,
        mergedSource: existing,
        changed: false,
        error: 'Empty OpenUI edit patch; keeping previous block intact.',
      };
    }
    return { ok: true, mergedSource: existing, changed: false };
  }

  let merged: string;
  try {
    merged = mergeStatements(existing, effectivePatch).trim();
  } catch (err) {
    return {
      ok: false,
      mergedSource: existing,
      changed: false,
      error: err instanceof Error ? err.message : 'Failed to merge OpenUI statements.',
    };
  }

  if (merged.length === 0 || !ROOT_STATEMENT_RE.test(merged)) {
    return {
      ok: false,
      mergedSource: existing,
      changed: false,
      error: 'Merged OpenUI program is missing a valid root statement.',
    };
  }

  try {
    const parser = createStreamingParser(structuredClone(input.schema));
    const parsed = parser.set(merged, input.isFinal);
    const hasRoot = Boolean(parsed?.root || parsed?.rootExpression);
    if (!hasRoot) {
      return {
        ok: false,
        mergedSource: existing,
        changed: false,
        error: 'Merged OpenUI program did not parse a valid root element.',
      };
    }
    if (input.isFinal && parsed.meta?.errors && parsed.meta.errors.length > 0) {
      const fatal = parsed.meta.errors.find(
        (e) =>
          e.code === 'no-root' || e.code === 'unknown-component' || e.code === 'missing-required',
      );
      if (fatal) {
        return {
          ok: false,
          mergedSource: existing,
          changed: false,
          error: fatal.message || 'Merged OpenUI program has validation errors.',
        };
      }
    }
  } catch (err) {
    return {
      ok: false,
      mergedSource: existing,
      changed: false,
      error: err instanceof Error ? err.message : 'Merged OpenUI program failed validation.',
    };
  }

  return {
    ok: true,
    mergedSource: merged,
    changed: merged !== existing,
  };
}
