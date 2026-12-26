/**
 * Read a cover off a React Flow node's `data`, defensively.
 *
 * `project-covers` is private (`20260916000020_covers_private.sql`), so a node no longer carries
 * an object *path* the client could turn into a URL — it carries the signed URL the snapshot
 * loader already minted (`GraphSnapshot.coverUrls`). All this does is get it out of an untyped
 * `data` bag.
 *
 * `graph-to-flow.ts` builds that bag on its own, so the field may be absent, and may be
 * spelled camelCase or snake_case. Both are accepted and anything else is simply "no cover" — a
 * canvas that renders is worth more than a type that is strict about a field it does not own.
 */
const stringOrNull = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

/** The node's signed cover-thumb URL, or `null` when it has none. */
export function readNodeCoverUrl(data: unknown): string | null {
  if (typeof data !== "object" || data === null) return null;
  const record = data as Record<string, unknown>;

  return stringOrNull(record.coverThumbUrl) ?? stringOrNull(record.cover_thumb_url);
}
