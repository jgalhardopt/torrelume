/**
 * The global search query helper.
 *
 * `ILIKE` treats `%` and `_` as wildcards, so raw user input could turn "50%" into "anything ending
 * in 50" or "a_b" into a one-character wildcard. The pattern is built from an escaped term instead,
 * and short/blank queries are rejected so a one-letter search never triggers five table scans.
 */

export const SEARCH_MIN_LENGTH = 2;
export const SEARCH_MAX_LENGTH = 80;

/** Trims and length-checks a raw query; `null` when it is too short or empty. */
export function normaliseSearchQuery(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length < SEARCH_MIN_LENGTH) return null;
  return trimmed.slice(0, SEARCH_MAX_LENGTH);
}

/** Escapes the `LIKE` metacharacters. Postgres uses `\` as the default escape character. */
function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** The `%term%` pattern for `.ilike(...)`, or `null` when the query is unusable. */
export function buildLikePattern(raw: string | null | undefined): string | null {
  const query = normaliseSearchQuery(raw);
  return query === null ? null : `%${escapeLike(query)}%`;
}
