import { readFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import {
  collectFiles,
  formatViolation,
  lineNumberAt,
  stripCommentsPreserveLines,
  type TokenViolation,
  toPosixRelative,
} from './check-ui-tokens';

/**
 * Feature boundary: `packages/ui/src/features/<A>/**` may import another feature only through its barrel,
 * `features/<B>` or `features/<B>/index`. Everything outside `features/` is not this check's business.
 */
const UI_SRC = 'packages/ui/src/';
const FEATURES = `${UI_SRC}features/`;
const SPECIFIER_RE = /\bfrom\s*['"]([^'"]+)['"]|\bimport\s*(?:\(\s*)?['"`]([^'"`]+)['"`]/g;

export function checkFeatureBoundaries(file: string, content: string): TokenViolation[] {
  if (!file.startsWith(FEATURES)) return [];
  const [owner, ...inside] = file.slice(FEATURES.length).split('/');
  if (inside.length === 0) return [];
  const source = stripCommentsPreserveLines(content, false);
  const violations: TokenViolation[] = [];
  for (const match of source.matchAll(SPECIFIER_RE)) {
    const specifier = match[1] ?? match[2] ?? '';
    const target = specifier.startsWith('@usagii/ui/')
      ? posix.join(UI_SRC, specifier.slice('@usagii/ui/'.length))
      : specifier.startsWith('.')
        ? posix.join(posix.dirname(file), specifier)
        : '';
    if (!target.startsWith(FEATURES)) continue;
    const [feature, ...rest] = target.slice(FEATURES.length).split('/').filter(Boolean);
    if (feature === undefined || feature === owner) continue;
    if (rest.length === 0 || (rest.length === 1 && /^index(?:\.[jt]sx?)?$/.test(rest[0] ?? ''))) {
      continue;
    }
    violations.push({
      file,
      line: lineNumberAt(source, match.index),
      rule: 'no-cross-feature-deep-import',
      message: `"${specifier}" reaches into features/${feature}; import from its index.ts, or move the shared part to primitives/, registries/ or lib/.`,
    });
  }
  return violations;
}

export function runBoundaryChecks(rootDir: string): TokenViolation[] {
  return collectFiles(join(rootDir, FEATURES), ['.ts', '.tsx']).flatMap((path) =>
    checkFeatureBoundaries(toPosixRelative(rootDir, path), readFileSync(path, 'utf8')),
  );
}

if (import.meta.main) {
  const violations = runBoundaryChecks(resolve(process.cwd()));
  for (const violation of violations) console.error(formatViolation(violation));
  process.exit(violations.length > 0 ? 1 : 0);
}
