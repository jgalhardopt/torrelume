import { describe, expect, it } from "vitest";
import { markdownToText } from "./plain";

describe("markdownToText", () => {
  it.each([
    ["## Title\n\n- **bold** and *soft*\n- [x] `code`", "Title bold and soft code"],
    ["See [the plan](https://example.com/a) and ![a map](m.png)", "See the plan and a map"],
    ["> quoted\n\n1. first\n2) second", "quoted first second"],
    ["| Voice | Clear |\n| --- | :-: |\n| Calm | 10 |", "Voice, Clear Calm, 10"],
    ["```ts\nconst a = 1;\n```", "const a = 1;"],
  ])("%j", (source, text) => {
    expect(markdownToText(source)).toBe(text);
  });

  it("leaves characters that are not marks alone", () => {
    const text = "2 * 3 * 4, snake_case_name, a - b, file[0], x | y";
    expect(markdownToText(text)).toBe("2 * 3 * 4, snake_case_name, a - b, file[0], x, y");
  });
});
