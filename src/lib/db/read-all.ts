/**
 * Read every row of a query, past the cap on one answer.
 *
 * PostgREST returns at most `max_rows` rows (1000 on Supabase and in our compose file) and says
 * nothing about the rest, so an unpaged read of a growing table quietly loses rows.
 *
 * Pages follow the primary key ("after this id") instead of an offset: a row added or deleted
 * between two pages cannot shift the others across a page boundary and hide one of them. The caller
 * sorts afterwards if it needs another order.
 */
export const PAGE_SIZE = 1000;

/** A guard against a runaway loop, far above anything one person keeps. */
export const MAX_PAGES = 100;

/**
 * Whether a page of this length may have more behind it. A full one, and a round one: an operator
 * can set `max_rows` below our page size, and then every page comes back "short" (500 of 1000).
 * Caps are round numbers and row counts seldom are, so the doubt costs one small request.
 */
const mayBeCut = (length: number): boolean => length >= PAGE_SIZE || length % 100 === 0;

type RowId = string | number;

interface PageResult<T> {
  readonly data: T[] | null;
  readonly error: { readonly message: string } | null;
}

export type ReadAllResult<T> =
  | { readonly data: T[]; readonly error: null }
  | { readonly data: null; readonly error: { readonly message: string } };

/** The part of a query builder a page needs; the caller has selected and filtered already. */
interface Pageable<T, Q> extends PromiseLike<PageResult<T>> {
  order(column: "id", options: { ascending: boolean }): Q;
  limit(count: number): Q;
  gt(column: "id", value: RowId): Q;
}

/**
 * `query` builds the filtered query, `id` among its columns, once per page (a builder can only be
 * awaited once). An error on any page fails the whole read: part of a list is a wrong list.
 */
export async function readAll<T extends { id: RowId }, Q extends Pageable<T, Q>>(
  query: () => Pageable<T, Q>,
): Promise<ReadAllResult<T>> {
  const rows: T[] = [];
  let after: RowId | null = null;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const base = query().order("id", { ascending: true }).limit(PAGE_SIZE);
    const answer: PageResult<T> = await (after === null ? base : base.gt("id", after));
    if (answer.error !== null) return { data: null, error: answer.error };
    const batch: T[] = answer.data ?? [];
    for (const row of batch) rows.push(row);
    const last: T | undefined = batch[batch.length - 1];
    if (last === undefined || !mayBeCut(batch.length)) return { data: rows, error: null };
    after = last.id;
  }
  return { data: null, error: { message: `more than ${MAX_PAGES * PAGE_SIZE} rows` } };
}
