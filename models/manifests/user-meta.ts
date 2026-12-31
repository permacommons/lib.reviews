import dal from 'rev-dal';
import type { ManifestBundle } from 'rev-dal/lib/create-model';
import { ValidationError } from 'rev-dal/lib/errors';
import { referenceModel } from 'rev-dal/lib/model-handle';
import type { ModelManifest } from 'rev-dal/lib/model-manifest';
import languages from '../../locales/languages.ts';
import { richTextSchema } from './schema-types.ts';

const { types } = dal;
const { isValid: isValidLanguage } = languages as { isValid: (code: string) => boolean };

const userMetaManifest = {
  tableName: 'user_metas',
  hasRevisions: true as const,
  schema: {
    id: types.string().uuid(4),
    bio: richTextSchema().default(() => ({ text: {}, html: {} })),
    originalLanguage: types
      .string()
      .max(4)
      .required(true)
      .validator((lang: string | null | undefined) => {
        if (lang === null || lang === undefined) return true;
        if (!isValidLanguage(lang))
          throw new ValidationError(`Invalid language code: ${lang}`, 'originalLanguage');
        return true;
      }),
  },
  camelToSnake: {
    originalLanguage: 'original_language',
  },
} as const satisfies ModelManifest;

type UserMetaTypes = ManifestBundle<typeof userMetaManifest>;

export type UserMetaInstance = UserMetaTypes['Instance'];
export type UserMetaModel = UserMetaTypes['Model'];

/**
 * Create a lazy reference to the UserMeta model for use in other models.
 * Resolves after bootstrap without causing circular import issues.
 *
 * @returns Typed UserMeta model constructor
 */
export function referenceUserMeta(): UserMetaModel {
  return referenceModel(userMetaManifest) as UserMetaModel;
}

export default userMetaManifest;
