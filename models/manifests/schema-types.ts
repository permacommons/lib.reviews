import dal from 'rev-dal';
import type { MultilingualString } from 'rev-dal/lib/ml-string';
import type { ObjectType, StringType } from 'rev-dal/lib/type';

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

/**
 * Schema for multilingual rich text, typed by its `text` and `html` properties,
 * each of which maps language codes to strings.
 *
 * @returns The rich text field
 */
export function richTextSchema(): ObjectType<MultilingualString> {
  return dal.mlString.getRichTextSchema() as ObjectType<unknown> as ObjectType<MultilingualString>;
}
