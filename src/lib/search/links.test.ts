import { describe, expect, it } from "vitest";

import { searchTaskHref } from "./links";

describe("searchTaskHref", () => {
  it("deep-links a project task to the slide-over's project+task params", () => {
    expect(searchTaskHref({ id: "t1", title: "Medir a sala", project_id: "p1" })).toBe(
      "/?project=p1&task=t1",
    );
  });

  it("falls back to the list search for an inbox task", () => {
    expect(searchTaskHref({ id: "t1", title: "Ideia solta", project_id: null })).toBe(
      "/?view=list&q=Ideia%20solta",
    );
  });

  it("escapes a title that would break the fallback URL", () => {
    expect(searchTaskHref({ id: "t1", title: "a&b=c", project_id: null })).toBe(
      "/?view=list&q=a%26b%3Dc",
    );
  });
});
