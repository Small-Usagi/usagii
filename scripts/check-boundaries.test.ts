import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { checkFeatureBoundaries, runBoundaryChecks } from './check-boundaries';

const FILE = 'packages/ui/src/features/chat/blocks/Card.tsx';

describe('feature boundaries', () => {
  test.each([
    "import { X } from '../../diff/DiffHunkActions';",
    "import type { X } from '../../diff/DiffHunkActions';",
    "import {\n  X,\n} from '../../diff/DiffHunkActions';",
    "export { X } from '../../diff/DiffHunkActions';",
    "import '../../diff/side-effect';",
    "const load = () => import('../../diff/DiffHunkActions');",
    "import { X } from '@usagii/ui/features/diff/DiffHunkActions';",
    "import { X } from '../../diff/parts/index';",
  ])('rejects %j', (source) => {
    const violations = checkFeatureBoundaries(FILE, source);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.rule).toBe('no-cross-feature-deep-import');
  });

  test.each([
    "import { X } from '../../diff';",
    "import { X } from '../../diff/index';",
    "import { X } from '../ChatInlineBlocks';",
    "import { X } from '../../../primitives/display';",
    "import { X } from '../../../registries';",
    "import { X } from '../../../lib/cn';",
    "import { X } from '../../../components/primitives';",
    "import { X } from 'solid-js';",
    "// import { X } from '../../diff/DiffHunkActions';",
  ])('allows %j', (source) => {
    expect(checkFeatureBoundaries(FILE, source)).toEqual([]);
  });

  test('files outside features/ are not checked', () => {
    const source = "import { X } from './features/diff/DiffHunkActions';";
    expect(checkFeatureBoundaries('packages/ui/src/AppShell.tsx', source)).toEqual([]);
  });

  test('reports the line of the import', () => {
    const source = "import { a } from 'a';\n\nimport { X } from '../../diff/Deep';";
    expect(checkFeatureBoundaries(FILE, source)[0]?.line).toBe(3);
  });

  test('the repository passes', () => {
    expect(runBoundaryChecks(resolve(import.meta.dir, '..'))).toEqual([]);
  });
});
