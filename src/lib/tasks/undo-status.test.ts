import { describe, expect, it } from "vitest";

import { undoStatus } from "./undo-status";

describe("undoStatus", () => {
  it("puts the task back where it was", () => {
    expect(undoStatus("in_progress")).toBe("in_progress");
    expect(undoStatus("blocked")).toBe("blocked");
    expect(undoStatus("review")).toBe("review");
  });

  it("falls back to To do when the old status cannot be written", () => {
    expect(undoStatus("inbox")).toBe("todo");
    expect(undoStatus("done")).toBe("todo");
    expect(undoStatus(undefined)).toBe("todo");
  });
});
