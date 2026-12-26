import { describe, expect, it } from "vitest";

import { formatNoteTimestamp, parseTagsInput } from "./format";
import { normaliseTags } from "./tags";

const NOW = new Date("2026-09-16T12:00:00.000Z");
describe("formatNoteTimestamp", () => {
  it("reads the last minute as 'agora mesmo'", () => {
    expect(formatNoteTimestamp("2026-09-16T11:59:30.000Z", NOW).relative).toBe("agora mesmo");
  });

  it("counts minutes, then hours, then days", () => {
    expect(formatNoteTimestamp("2026-09-16T11:55:00.000Z", NOW).relative).toBe("há 5 min");
    expect(formatNoteTimestamp("2026-09-16T09:00:00.000Z", NOW).relative).toBe("há 3 h");
    expect(formatNoteTimestamp("2026-09-14T12:00:00.000Z", NOW).relative).toBe("há 2 d");
  });

  it("falls back to the absolute stamp past a week", () => {
    const iso = "2026-09-01T08:30:00.000Z";
    const stamp = formatNoteTimestamp(iso, NOW);
    // In the instance's zone (Lisbon in the tests, an hour ahead of UTC in September).
    expect(stamp.relative).toBe("01/09/26, 09:30");
    expect(stamp.absolute).toBe("01/09/26, 09:30");
  });

  it("always carries the absolute stamp beside the relative one", () => {
    const iso = "2026-09-16T11:55:00.000Z";
    expect(formatNoteTimestamp(iso, NOW).absolute).toBe("16/09/26, 12:55");
  });

  it("treats a future timestamp (clock skew) as 'agora mesmo' rather than a negative count", () => {
    expect(formatNoteTimestamp("2026-09-16T12:05:00.000Z", NOW).relative).toBe("agora mesmo");
  });

  it("accepts a numeric `now` and returns an unparseable value unchanged", () => {
    expect(formatNoteTimestamp("2026-09-16T11:55:00.000Z", NOW.getTime()).relative).toBe(
      "há 5 min",
    );
    expect(formatNoteTimestamp("not a date", NOW)).toEqual({
      relative: "not a date",
      absolute: "not a date",
    });
  });
});

describe("parseTagsInput", () => {
  it("splits on commas, spaces and hashes", () => {
    expect(parseTagsInput("a, b #c")).toEqual(["a", "b", "c"]);
  });

  it("lowercases, trims and de-duplicates", () => {
    expect(parseTagsInput("  Infra , infra,  INFRA  cliente ")).toEqual(["infra", "cliente"]);
  });

  it("returns nothing for an empty or absent field", () => {
    expect(parseTagsInput("")).toEqual([]);
    expect(parseTagsInput("   ")).toEqual([]);
    expect(parseTagsInput(null)).toEqual([]);
    expect(parseTagsInput(undefined)).toEqual([]);
  });
});

describe("normaliseTags", () => {
  it("caps the list at ten and each tag at thirty-two characters", () => {
    const many = Array.from({ length: 15 }, (_, index) => `tag-${index}`);
    expect(normaliseTags(many)).toHaveLength(10);
    expect(normaliseTags(["x".repeat(50)])[0]).toHaveLength(32);
  });

  it("drops empties, non-strings and bare hashes", () => {
    expect(normaliseTags(["", "  ", "#", 7 as never, "ok"])).toEqual(["ok"]);
  });

  it("collapses inner whitespace instead of splitting (a tag may be two words)", () => {
    expect(normaliseTags(["casa   da praia"])).toEqual(["casa da praia"]);
  });

  it("returns an empty array for null and undefined", () => {
    expect(normaliseTags(null)).toEqual([]);
    expect(normaliseTags(undefined)).toEqual([]);
  });
});
