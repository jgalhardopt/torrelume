import { describe, expect, it, vi } from "vitest";

import { answerPage, newPagedQuery, trackPaging } from "@/test/paged-table";

import { MAX_PAGES, PAGE_SIZE, readAll } from "./read-all";

type Row = { id: number };
type Answer = { data: Row[] | null; error: { message: string } | null };

interface FakeQuery extends PromiseLike<Answer> {
  order(column: "id", options: { ascending: boolean }): FakeQuery;
  limit(count: number): FakeQuery;
  gt(column: "id", value: string | number): FakeQuery;
}

/** One table behind the 1000-row cap; `failOn` breaks that page. */
function table(rows: () => readonly Row[], failOn?: number, maxRows = PAGE_SIZE) {
  let pages = 0;
  const query = vi.fn((): FakeQuery => {
    const paging = newPagedQuery();
    const chain =
      (method: string) =>
      (...args: unknown[]) => {
        trackPaging(paging, method, args);
        return builder;
      };
    const builder = {
      order: chain("order"),
      limit: chain("limit"),
      gt: chain("gt"),
      then: (resolve: (answer: Answer) => unknown) => {
        pages += 1;
        const answer: Answer =
          pages === failOn
            ? { data: null, error: { message: "boom" } }
            : { data: answerPage(rows(), paging).slice(0, maxRows), error: null };
        return Promise.resolve(answer).then(resolve);
      },
    } as FakeQuery;
    return builder;
  });
  return query;
}

const many = (count: number): Row[] =>
  Array.from({ length: count }, (_, index) => ({ id: index + 1 }));

describe("readAll", () => {
  it("asks once for a table that fits in one page", async () => {
    const query = table(() => many(3));
    expect(await readAll(query)).toEqual({ data: many(3), error: null });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("reads past the 1000-row cap, every row once", async () => {
    const query = table(() => many(2 * PAGE_SIZE + 7));
    const { data } = await readAll(query);
    expect(data).toEqual(many(2 * PAGE_SIZE + 7));
    expect(query).toHaveBeenCalledTimes(3);
  });

  it("reads everything from a server with a smaller cap", async () => {
    const query = table(() => many(1230), undefined, 500);
    expect((await readAll(query)).data).toHaveLength(1230);
    expect(query).toHaveBeenCalledTimes(3);
  });

  it("does not lose a row when an earlier one is deleted between two pages", async () => {
    let rows = many(PAGE_SIZE + 5);
    const query = table(() => {
      const now = rows;
      rows = rows.filter((row) => row.id !== 1);
      return now;
    });
    const { data } = await readAll(query);
    expect(data?.at(-5)?.id).toBe(PAGE_SIZE + 1);
    expect(data).toHaveLength(PAGE_SIZE + 5);
  });

  it("fails whole when any page fails", async () => {
    const result = await readAll(table(() => many(1500), 2));
    expect(result).toEqual({ data: null, error: { message: "boom" } });
  });

  it("stops at the guard instead of looping for ever", async () => {
    const full = many(PAGE_SIZE);
    const query = vi.fn((): FakeQuery => {
      const builder = {
        order: () => builder,
        limit: () => builder,
        gt: () => builder,
        then: (resolve: (answer: Answer) => unknown) =>
          Promise.resolve({ data: full, error: null }).then(resolve),
      } as FakeQuery;
      return builder;
    });
    const result = await readAll(query);
    expect(result.data).toBeNull();
    expect(query).toHaveBeenCalledTimes(MAX_PAGES);
  });
});
