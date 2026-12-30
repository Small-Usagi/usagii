/** The engine's code for a failed call, or `unknown`. */
export const codeOf = (err: unknown): string =>
  typeof err === 'object' && err !== null && 'code' in err
    ? String((err as { readonly code: unknown }).code)
    : 'unknown';
