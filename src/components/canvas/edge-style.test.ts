import { describe, expect, it } from "vitest";
import {
  EDGE_DEFAULTS,
  EDGE_SWATCH,
  edgeLabelText,
  edgeStyleSchema,
  readEdgeStyle,
  resolveEdgeStyle,
} from "./edge-style";

/**
 * The property that matters most here is the *boring* one: with an empty `style` — which
 * is what every row in the database has until somebody edits it — the resolver reproduces the
 * docs/03 §3 numbers `toFlowEdges`/`toBoardEdges` used to hard-code, exactly. Everything
 * else is an override on top of that.
 */
describe("resolveEdgeStyle — defaults are docs/03 §3, unchanged", () => {
  it("paints depends_on dashed teal-dim at 0.55", () => {
    expect(resolveEdgeStyle("depends_on")).toEqual({
      stroke: "#059e8c",
      width: 1.5,
      dasharray: "6 5",
      opacity: 0.55,
      showLabel: true,
    });
  });

  it("paints blocks solid terracotta and relates_to faint white", () => {
    expect(resolveEdgeStyle("blocks")).toMatchObject({
      stroke: "#e2725b",
      dasharray: undefined,
      opacity: 0.6,
    });
    expect(resolveEdgeStyle("relates_to")).toMatchObject({
      stroke: "#ffffff",
      dasharray: undefined,
      opacity: 0.18,
    });
  });

  it("paints a board spoke as a straight teal 2px 10-6 line at 0.7", () => {
    expect(resolveEdgeStyle("board")).toEqual({
      stroke: EDGE_SWATCH.teal,
      width: 2,
      dasharray: "10 6",
      opacity: 0.7,
      showLabel: true,
    });
  });

  it("keeps an unedited edge on the board's own colour rather than the teal default", () => {
    expect(resolveEdgeStyle("board", {}, { fallbackStroke: "#ff8c42" }).stroke).toBe("#ff8c42");
  });
});

describe("resolveEdgeStyle — the override", () => {
  it("lets a chosen colour overrule both the kind default and the board colour", () => {
    expect(resolveEdgeStyle("relates_to", { colour: "orange" }).stroke).toBe(EDGE_SWATCH.orange);
    expect(
      resolveEdgeStyle("board", { colour: "terracotta" }, { fallbackStroke: "#ff8c42" }).stroke,
    ).toBe(EDGE_SWATCH.terracotta);
  });

  it("maps the three dash tokens, with solid meaning no dasharray at all", () => {
    expect(resolveEdgeStyle("depends_on", { dash: "solid" }).dasharray).toBeUndefined();
    expect(resolveEdgeStyle("blocks", { dash: "dashed" }).dasharray).toBe("6 5");
    expect(resolveEdgeStyle("blocks", { dash: "dotted" }).dasharray).toBe("1 5");
  });

  it("lifts a widened line clear of its resting alpha, so it is not a fat ghost", () => {
    // `relates_to` rests at 0.18 — deliberately faint at width 1, legible at width 3.
    expect(resolveEdgeStyle("relates_to", { width: 1 }).opacity).toBe(0.18);
    expect(resolveEdgeStyle("relates_to", { width: 3 })).toMatchObject({ width: 3, opacity: 0.5 });
    // Never *lowers* a kind that is already louder than the floor.
    expect(resolveEdgeStyle("board", { width: 3 }).opacity).toBe(0.7);
  });

  it("reports the label toggle, defaulting to shown", () => {
    expect(resolveEdgeStyle("blocks", {}).showLabel).toBe(true);
    expect(resolveEdgeStyle("blocks", { show_label: true }).showLabel).toBe(true);
    expect(resolveEdgeStyle("blocks", { show_label: false }).showLabel).toBe(false);
  });

  it("has a default for every family, so no kind can render unpainted", () => {
    for (const family of ["depends_on", "relates_to", "blocks", "board"] as const) {
      expect(EDGE_DEFAULTS[family].stroke).toMatch(/^#[0-9a-f]{6}$/);
    }
  });
});

describe("readEdgeStyle — the lenient read", () => {
  it("keeps every recognised key", () => {
    expect(readEdgeStyle({ dash: "dotted", colour: "muted", width: 2, show_label: false })).toEqual(
      { dash: "dotted", colour: "muted", width: 2, show_label: false },
    );
  });

  it("ignores anything it does not recognise instead of blanking the line", () => {
    expect(readEdgeStyle({ dash: "wavy", colour: "hotpink", width: 9, extra: 1 })).toEqual({});
  });

  it("survives a column that is null, a scalar or an array", () => {
    expect(readEdgeStyle(null)).toEqual({});
    expect(readEdgeStyle("{}")).toEqual({});
    expect(readEdgeStyle([1, 2])).toEqual({});
  });
});

describe("edgeStyleSchema — the strict write", () => {
  it("accepts an empty object and a full one", () => {
    expect(edgeStyleSchema.safeParse({}).success).toBe(true);
    expect(
      edgeStyleSchema.safeParse({ dash: "solid", colour: "teal", width: 3, show_label: true })
        .success,
    ).toBe(true);
  });

  it("refuses an unknown key, an off-palette colour and an out-of-range width", () => {
    expect(edgeStyleSchema.safeParse({ glow: true }).success).toBe(false);
    expect(edgeStyleSchema.safeParse({ colour: "hotpink" }).success).toBe(false);
    expect(edgeStyleSchema.safeParse({ width: 4 }).success).toBe(false);
  });
});

describe("edgeLabelText", () => {
  it("treats null, empty and whitespace as the same 'no text'", () => {
    expect(edgeLabelText(null, {})).toBeNull();
    expect(edgeLabelText("", {})).toBeNull();
    expect(edgeLabelText("   ", {})).toBeNull();
  });

  it("hides a real label when the toggle is off, without losing it", () => {
    expect(edgeLabelText("fornece", {})).toBe("fornece");
    expect(edgeLabelText("fornece", { show_label: false })).toBeNull();
  });
});
