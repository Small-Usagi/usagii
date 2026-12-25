/// <reference lib="dom" />
import { resolveElementInfo } from 'element-source';

/**
 * Component and source lookup for one annotated element. Bundled separately from the overlay because
 * framework data lives on expando properties only the page's own world can read. It leaves no global
 * of its own; its reply is page-controlled and must be validated by the engine.
 */
export interface ResolvedSource {
  readonly componentName: string | null;
  readonly componentStack: readonly string[];
  readonly sourceFile: string | null;
  readonly line: number | null;
  readonly column: number | null;
}

export async function resolveAnnotatedElement(
  element: Element,
  timeoutMs: number,
): Promise<ResolvedSource | null> {
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs));
  const lookup = resolveElementInfo(element).then((info): ResolvedSource => {
    const names = info.stack.map((frame) => frame.componentName).filter((name) => name !== null);
    return {
      componentName: info.componentName,
      componentStack: [...new Set(names)].slice(0, 5),
      sourceFile: info.source?.filePath ?? null,
      line: info.source?.lineNumber ?? null,
      column: info.source?.columnNumber ?? null,
    };
  });
  return Promise.race([lookup.catch(() => null), timeout]);
}
