import { describe, expect, it } from "vitest";
import type { Tables } from "@/lib/db/types";
import { applyNoteChange } from "./note-change";

type Note = Tables<"project_notes">;

const note = (id: string, overrides: Partial<Note> = {}): Note => ({
  id,
  project_id: "p1",
  author_kind: "admin",
  author_label: "admin",
  author_token_hash: null,
  author_profile_id: null,
  is_money: false,
  body_md: id,
  category: "note",
  created_at: "2026-11-14T10:00:00.000Z",
  updated_at: "2026-11-14T10:00:00.000Z",
  share_link_id: null,
  source: "typed",
  tags: [],
  ...overrides,
});

describe("applyNoteChange", () => {
  it("inserts a new note in newest-first order", () => {
    const list = [note("a", { created_at: "2026-11-14T09:00:00.000Z" })];
    const next = applyNoteChange(list, {
      kind: "upsert",
      note: note("b", { created_at: "2026-11-14T11:00:00.000Z" }),
    });
    expect(next.map((row) => row.id)).toEqual(["b", "a"]);
  });

  // Delivery order is commit order; `updated_at` is a transaction's start,
  // so the version committed last may carry the older stamp, and stamps tie within a millisecond.
  it("applies versions in delivery order, whatever their stamps", () => {
    const fresh = [note("a", { body_md: "v1", updated_at: "2026-11-14T10:00:05.000Z" })];
    const committedLast = applyNoteChange(fresh, {
      kind: "upsert",
      note: note("a", { body_md: "v2", updated_at: "2026-11-14T10:00:01.000Z" }),
    });
    expect(committedLast[0]?.body_md).toBe("v2");

    const sameMs = applyNoteChange(
      [note("a", { body_md: "v1", updated_at: "2026-11-14T10:00:00.123456+00:00" })],
      {
        kind: "upsert",
        note: note("a", { body_md: "v2", updated_at: "2026-11-14T10:00:00.123789+00:00" }),
      },
    );
    expect(sameMs[0]?.body_md).toBe("v2");
  });

  it("applying a version the list holds leaves it as it was", () => {
    const fresh = [note("a", { body_md: "v2" }), note("b", { created_at: "2026-11-14T09:00:00Z" })];
    expect(applyNoteChange(fresh, { kind: "upsert", note: fresh[0]! })).toEqual(fresh);
  });

  it("applies a newer version", () => {
    const fresh = [note("a", { body_md: "v1" })];
    const next = applyNoteChange(fresh, {
      kind: "upsert",
      note: note("a", { body_md: "v2", updated_at: "2026-11-14T10:01:00.000Z" }),
    });
    expect(next[0]?.body_md).toBe("v2");
  });

  // A long body stays out of an update that did not touch it: the key is missing, not empty.
  it("keeps the text of a note whose update came without it", () => {
    const { body_md: _body, ...bare } = note("a", { category: "decision", tags: ["infra"] });
    const change = { kind: "upsert", note: bare as Note } as const;
    expect(applyNoteChange([note("a", { body_md: "long text" })], change)[0]).toMatchObject({
      body_md: "long text",
      category: "decision",
      tags: ["infra"],
    });
    expect(applyNoteChange([], change)[0]?.body_md).toBe("");
  });

  it("deletes, and a delete of a note already gone is a no-op", () => {
    const list = [note("a"), note("b")];
    expect(applyNoteChange(list, { kind: "delete", id: "a" }).map((row) => row.id)).toEqual(["b"]);
    expect(applyNoteChange(list, { kind: "delete", id: "zz" })).toBe(list);
  });
});
