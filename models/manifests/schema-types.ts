import type { StringType } from 'rev-dal/lib/type';

/**
 * Declare that an optional string field always holds a value in practice, such
 * as the elements of a string array. Runtime validation is unchanged.
 *
 * @param field - Field whose declared type should exclude null and undefined
 * @returns The same field, typed as always present
 */
export function neverNull(field: StringType<boolean>): StringType<true> {
  return field as StringType<true>;
}
