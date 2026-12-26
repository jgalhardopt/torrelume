import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { loadManual } from "@/lib/manual";
import type { ManualMap as ManualMapBlock } from "@/lib/manual/types";

import { ManualMap } from "./ManualMap";

const map = (await loadManual()).sections
  .find((section) => section.id === "map")!
  .blocks.find((block): block is ManualMapBlock => block.kind === "map")!;

describe("ManualMap", () => {
  it("draws every box and every numbered arrow, named by its title", () => {
    const { container } = render(<ManualMap block={map} id="t" />);
    const svg = screen.getByRole("img", { name: map.title });
    expect(svg.querySelectorAll(".manual-map__node")).toHaveLength(map.nodes.length);
    expect(svg.querySelectorAll(".manual-map__edge path")).toHaveLength(map.edges.length);
    expect(container.querySelectorAll(".manual-map__edge--dashed")).toHaveLength(
      map.edges.filter((edge) => edge.optional).length,
    );
  });

  it("says every connection in words under the drawing, in the same order", () => {
    render(<ManualMap block={map} id="t" />);
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(map.edges.length);
    const first = map.edges[0]!;
    const from = map.nodes.find((node) => node.id === first.from)!.label;
    expect(within(items[0]!).getByText((text) => text.includes(from))).toBeInTheDocument();
    map.edges.forEach((edge, index) => {
      const mark = within(items[index]!).queryByText("(opcional)");
      if (edge.optional) expect(mark).toBeInTheDocument();
      else expect(mark).not.toBeInTheDocument();
    });
  });

  it("keeps marker ids unique per block, so the manual and the help dialog can share a page", () => {
    const { container } = render(
      <>
        <ManualMap block={map} id="a" />
        <ManualMap block={map} id="b" />
      </>,
    );
    const ids = [...container.querySelectorAll("marker")].map((marker) => marker.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
