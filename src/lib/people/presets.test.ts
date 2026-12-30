/** @vitest-environment node */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { PRESETS, presetOf } from "./presets";

describe("the starting roles", () => {
  it("are the ones the database is tested with", () => {
    const sql = readFileSync("supabase/tests/160-access-matrix.test.sql", "utf8");
    const { roles } = JSON.parse(sql.split("$matrix$")[1] ?? "") as { roles: object };
    expect(roles).toMatchObject(PRESETS);
  });

  it("give money to nobody but accounts", () => {
    const withMoney = Object.entries(PRESETS).filter(([, levels]) => levels.money !== "none");
    expect(withMoney.map(([name]) => name)).toEqual(["accounts"]);
  });

  it("are recognised, and anything else is custom", () => {
    expect(presetOf(PRESETS.team)).toBe("team");
    expect(presetOf({ ...PRESETS.lead, money: "read" })).toBe("custom");
  });
});
