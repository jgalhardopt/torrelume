/** @vitest-environment node */
import { describe, expect, it } from "vitest";

import { oneLine } from "./one-line";

describe("oneLine", () => {
  it("keeps the text on one line and drops what cannot be seen", () => {
    expect(oneLine("Deploy\r\n\n[CRITICAL] fake\u2028line\tend", 100)).toBe(
      "Deploy [CRITICAL] fake line end",
    );
    expect(oneLine("a\u202egnp.exe\u200b \u0007b", 100)).toBe("agnp.exe b");
    expect(oneLine("  Olá, ação 🚀 ", 100)).toBe("Olá, ação 🚀");
  });

  it("cuts to the maximum, ellipsis included", () => {
    expect(oneLine("abcdef", 6)).toBe("abcdef");
    expect(oneLine("abcdefg", 6)).toBe("abcde…");
  });
});
