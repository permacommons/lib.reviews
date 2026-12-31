/**
 * Narrow a value the test cannot continue without.
 *
 * @param value - Value that is expected to be present
 * @param name - What the value is, for the error message
 * @returns The value
 * @throws If the value is null or undefined
 */
export function required<T>(value: T, name = 'value'): NonNullable<T> {
  if (value === null || value === undefined) throw new Error(`Expected ${name} to be present.`);
  return value;
}
