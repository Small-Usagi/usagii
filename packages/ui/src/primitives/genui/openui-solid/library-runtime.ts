import type { EvalContext, EvaluationContext } from '@openuidev/lang-core';
import type { SolidLibrary } from './types';

/** The parts of a library's JSON schema that every evaluation of a program needs. */
export type LibraryRuntime = {
  readonly functions: EvalContext['ctx']['functions'];
  readonly actions: EvaluationContext['actions'];
};

/**
 * The library's JSON schema is built once per library: building it walks every component's zod schema,
 * which made each state change (each slider move) re-run that walk before re-evaluating the program.
 */
const LIBRARY_RUNTIME = new WeakMap<SolidLibrary, LibraryRuntime>();

export function libraryRuntime(library: SolidLibrary): LibraryRuntime {
  const cached = LIBRARY_RUNTIME.get(library);
  if (cached) return cached;
  const schema = library.toJSONSchema();
  let functions: EvalContext['ctx']['functions'];
  if (library.functions) {
    const schemaFns = schema.functions ?? {};
    const result: NonNullable<EvalContext['ctx']['functions']> = {};
    for (const [name, def] of Object.entries(library.functions)) {
      const fnSchema = schemaFns[name];
      if (fnSchema) result[name] = { ...fnSchema, fn: def.fn };
    }
    functions = Object.keys(result).length > 0 ? result : undefined;
  }
  const runtime: LibraryRuntime = { functions, actions: schema.actions };
  LIBRARY_RUNTIME.set(library, runtime);
  return runtime;
}
