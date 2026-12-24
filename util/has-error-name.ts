/**
 * Check whether a caught value is an error-like object with one of the given
 * names.
 *
 * @param error Value received by a `catch` clause or rejection handler
 * @param names Error names to look for
 * @returns True when the value's `name` matches one of the names
 */
export default function hasErrorName(error: unknown, ...names: string[]): boolean {
  if (typeof error !== 'object' || error === null || !('name' in error)) return false;
  return typeof error.name === 'string' && names.includes(error.name);
}
