/**
 * A PostgREST answer for one fake query: ordered by id when asked, after `gt("id", …)`, and never
 * more than `max_rows` rows, silently — the cap a real server applies.
 */
export const FAKE_MAX_ROWS = 1000;

export interface PagedQuery {
  after: string | number | null;
  limit: number | null;
  byId: boolean;
}

export const newPagedQuery = (): PagedQuery => ({ after: null, limit: null, byId: false });

/** Record the paging calls of a chainable builder; every other method is ignored. */
export function trackPaging(query: PagedQuery, method: string, args: readonly unknown[]): void {
  if (method === "order" && args[0] === "id") query.byId = true;
  if (method === "limit") query.limit = Number(args[0]);
  if (method === "gt" && args[0] === "id") query.after = args[1] as string | number;
}

export function answerPage<T>(rows: readonly T[], query: PagedQuery): T[] {
  const idOf = (row: T) => (row as { id?: string | number }).id ?? "";
  const { after } = query;
  const sorted = query.byId
    ? [...rows].sort((a, b) => (idOf(a) < idOf(b) ? -1 : idOf(a) > idOf(b) ? 1 : 0))
    : [...rows];
  return sorted
    .filter((row) => after === null || idOf(row) > after)
    .slice(0, Math.min(query.limit ?? FAKE_MAX_ROWS, FAKE_MAX_ROWS));
}
