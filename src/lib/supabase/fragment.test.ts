import { describe, expect, it } from "vitest";
import { parseAuthFragment } from "./fragment";

describe("parseAuthFragment", () => {
  it("extracts a session", () => {
    expect(parseAuthFragment("#access_token=a.b.c&refresh_token=r1&type=magiclink")).toEqual({
      kind: "session",
      accessToken: "a.b.c",
      refreshToken: "r1",
    });
  });
  it("reports provider errors", () => {
    expect(parseAuthFragment("#error=access_denied&error_description=Link+expired")).toEqual({
      kind: "error",
      message: "Link expired",
    });
  });
  it("returns none for empty or partial fragments", () => {
    expect(parseAuthFragment("")).toEqual({ kind: "none" });
    expect(parseAuthFragment("#access_token=only")).toEqual({ kind: "none" });
  });
});
