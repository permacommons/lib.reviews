const MAX_HANDLE_LENGTH = 40;

// Common Latin letters that Unicode normalization does not reduce to ASCII
const LETTER_REPLACEMENTS: Record<string, string> = {
  ß: 'ss',
  æ: 'ae',
  Æ: 'AE',
  œ: 'oe',
  Œ: 'OE',
  ø: 'o',
  Ø: 'O',
  ł: 'l',
  Ł: 'L',
  đ: 'd',
  Đ: 'D',
  ı: 'i',
};

/** Prefix that distinguishes team handles; user handles can never start with it. */
export const TEAM_HANDLE_PREFIX = 'team-';

/**
 * Derive a fediverse username, which may only contain ASCII letters, digits,
 * underscores and hyphens.
 *
 * @param kind - Whether the handle is for a user or a team
 * @param name - Display name of the user, or slug of the team
 * @param id - UUID used to form a handle if nothing usable is left of the name
 * @returns Handle without the domain part
 */
export function deriveHandle(kind: 'user' | 'team', name: string, id: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[ßæÆœŒøØłŁđĐı]/g, letter => LETTER_REPLACEMENTS[letter] ?? '')
    // Names in other scripts become unrecognizable if only some characters are kept
    .replace(/^.*[^\p{ASCII}].*$/su, '')
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .slice(0, MAX_HANDLE_LENGTH)
    .replace(/^[_-]+|[_-]+$/g, '');

  if (kind === 'team') return TEAM_HANDLE_PREFIX + (base || id.slice(0, 8));
  if (!base) return `user-${id.slice(0, 8)}`;
  return base.replace(/^team-/i, prefix => `${prefix.slice(0, -1)}_`);
}
