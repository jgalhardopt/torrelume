import { describe, expect, it } from "vitest";
import { canvasInteraction } from "./canvas-mode";

describe("canvasInteraction", () => {
  it("is read-only on a phone: no drag, no wires, no delete key, no editors", () => {
    expect(canvasInteraction(true)).toEqual({
      editable: false,
      nodesDraggable: false,
      nodesConnectable: false,
      deleteKeyCode: null,
    });
  });

  it("keeps every edit on desktop", () => {
    const desktop = canvasInteraction(false);
    expect(desktop.editable).toBe(true);
    expect(desktop.nodesDraggable).toBe(true);
    expect(desktop.nodesConnectable).toBe(true);
    expect(desktop.deleteKeyCode).toEqual(["Delete", "Backspace"]);
  });
});
