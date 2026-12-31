/**
 * Read a nested value.
 *
 * @param source - Object to read from
 * @param path - Property names separated by dots, such as `label.en`
 * @returns The value, or undefined if any part of the path is missing
 */
export function readPath(source: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (value, key) => (value as Record<string, unknown> | null | undefined)?.[key],
      source
    );
}
