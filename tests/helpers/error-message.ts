/** Message of a caught value, or its string form if it is not an error. */
export const getErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error ?? '');
