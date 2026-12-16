/**
 * @primitive Safe line-buffered OpenUI Lang statement merger & validator (engine service).
 * @invariants
 * - Uses `@openuidev/lang-core`'s `mergeStatements` + `createStreamingParser` to merge incremental
 *   `editMode` patches onto an existing OpenUI Lang program.
 * - While streaming (`isFinal === false`), buffers incomplete trailing lines (merging only
 *   newline-terminated statements) so partial tokens never corrupt or flicker the live widget.
 * - Verifies the merged program retains a valid `root` statement and parses cleanly before
 *   returning `ok: true`; malformed, truncated (`meta.incomplete` on the final parse) or root-less
 *   patches fail closed with `ok: false` and return the existing source verbatim.
 * @consumers `GenerativeUiStreamTransformer`, `DurableChatService`, `packages/engine/test/`
 */

import {
  createStreamingParser,
  type LibraryJSONSchema,
  mergeStatements,
} from '@openuidev/lang-core';
import { type JsonPatchOp, UiSpecPatchSchema } from '@usagii/shared';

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
    if (input.isFinal && parsed.meta?.incomplete) {
      // A truncated final patch (an unclosed call or string) still yields a root, so check it apart.
      return {
        ok: false,
        mergedSource: existing,
        changed: false,
        error: 'The OpenUI edit ended mid-statement; kept the previous version.',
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

/** GenUI state fields that every snapshot replaces whole, so only the latest value needs keeping. */
const GENUI_SNAPSHOT_PATHS: ReadonlySet<string> = new Set([
  '/state/openuiSource',
  '/state/editError',
]);

/**
 * Appends a block's incoming patch ops to the list persisted for the turn. Whole-value snapshot
 * fields (the OpenUI source and an edit's error state) keep only their latest value, so a long
 * stream persists one op per field and stays within the history reader's patch-list limits. The
 * earlier op's verb is kept: `add` already sets the key, so the replay result is the same.
 */
export function appendGenUiPatchOps(
  accumulated: JsonPatchOp[],
  incoming: readonly JsonPatchOp[],
): void {
  for (const op of incoming) {
    if (GENUI_SNAPSHOT_PATHS.has(op.path) && (op.op === 'add' || op.op === 'replace')) {
      const prevIdx = accumulated.findLastIndex((prev) => prev.path === op.path);
      const prevOp = prevIdx >= 0 ? accumulated[prevIdx] : undefined;
      if (prevOp && (prevOp.op === 'add' || prevOp.op === 'replace')) {
        accumulated[prevIdx] = { op: prevOp.op, path: op.path, value: op.value };
        continue;
      }
    }
    accumulated.push(op);
  }
}

/**
 * Splits a block's persisted patch list into rows that each pass the `ui_spec_patch` limits
 * (op count and serialised size), keeping op order. History applies the rows in sequence, so the
 * result is the same as one row; a list that already fits stays one row. An op too large on its own
 * keeps a row of its own (the reader then skips it, as it would have skipped the whole list).
 */
export function splitGenUiPatchOpsForPersistence(
  ops: readonly JsonPatchOp[],
  frame: { readonly turnId: string; readonly blockId: string; readonly sourceTier: string },
): JsonPatchOp[][] {
  const fits = (patches: readonly JsonPatchOp[]) =>
    UiSpecPatchSchema.safeParse({ type: 'ui_spec_patch', ...frame, patches, isComplete: true })
      .success;
  if (fits(ops)) return [[...ops]];
  const rows: JsonPatchOp[][] = [];
  let row: JsonPatchOp[] = [];
  for (const op of ops) {
    if (row.length > 0 && !fits([...row, op])) {
      rows.push(row);
      row = [];
    }
    row.push(op);
  }
  if (row.length > 0 || rows.length === 0) rows.push(row);
  return rows;
}
