import { describe, expect, it } from "vitest";
import {
  PHONE_OPENING_MIN_ZOOM,
  READABLE_ZOOM,
  boundsOf,
  busiestCentre,
  chooseOpeningViewport,
  fitAllViewport,
  isOverviewZoom,
  minReadableZoom,
  offscreenNotice,
  openingCandidates,
  openingViewport,
  overviewLineChars,
  overviewLines,
  overviewNamePx,
  quantiseZoom,
  readableFitViewport,
  shouldRestoreViewport,
  viewportCentredOn,
  viewportContains,
  viewportFramesNode,
  viewportShowsNodes,
  visibleRect,
  type Rect,
} from "./readable-zoom";

const size = { width: 1000, height: 600 };
const node = (x: number, y: number, weight = 1) => ({ x, y, w: 200, h: 200, weight });

describe("readable zoom", () => {
  it("is the zoom at which the smallest card text (12 px) is 12 px on screen", () => {
    expect(READABLE_ZOOM).toBe(1);
    expect(isOverviewZoom(0.99)).toBe(true);
    expect(isOverviewZoom(1)).toBe(false);
  });

  it("keeps the overview name at 12 px or more at every real zoom", () => {
    for (let z = 0.15; z < READABLE_ZOOM; z += 0.0037) {
      expect(overviewNamePx(z) * z).toBeGreaterThanOrEqual(12);
    }
    expect(quantiseZoom(0.31)).toBeCloseTo(0.3, 10);
  });
});

describe("viewportShowsNodes", () => {
  const nodes = [{ x: 0, y: 0, w: 200, h: 200 }];
  it("accepts a viewport that covers a node", () => {
    expect(viewportShowsNodes({ x: 0, y: 0, zoom: 1 }, size, nodes)).toBe(true);
  });
  it("rejects a viewport that shows empty canvas only", () => {
    expect(viewportShowsNodes({ x: -5000, y: -5000, zoom: 1 }, size, nodes)).toBe(false);
  });
  it("accepts when there are no nodes to miss", () => {
    expect(viewportShowsNodes({ x: -5000, y: 0, zoom: 1 }, size, [])).toBe(true);
  });
});

describe("viewportFramesNode", () => {
  const nodes = [{ x: 0, y: 0, w: 200, h: 200 }];
  it("needs a whole node in view, not the clipped side of one", () => {
    expect(viewportFramesNode({ x: 0, y: 0, zoom: 1 }, size, nodes)).toBe(true);
    // Half the card past the left edge: React Flow draws it, but nothing is framed.
    expect(viewportShowsNodes({ x: -100, y: 0, zoom: 1 }, size, nodes)).toBe(true);
    expect(viewportFramesNode({ x: -100, y: 0, zoom: 1 }, size, nodes)).toBe(false);
  });
  it("accepts a node bigger than the view when its middle is in view", () => {
    // Zoom 4 on a 300 x 200 pane: the 200 px card is 800 px wide on screen.
    const small = { width: 300, height: 200 };
    expect(viewportFramesNode({ x: -250, y: -300, zoom: 4 }, small, nodes)).toBe(true);
    expect(viewportFramesNode({ x: 0, y: 0, zoom: 4 }, small, nodes)).toBe(false);
  });
});

describe("shouldRestoreViewport", () => {
  const nodes = [{ x: 0, y: 0, w: 200, h: 200 }];
  const overview = { x: 0, y: 0, zoom: 0.3 };
  it("drops a zoomed-out view on desktop, keeps it on a phone", () => {
    expect(shouldRestoreViewport(overview, size, nodes, { requireReadable: true })).toBe(false);
    expect(shouldRestoreViewport(overview, size, nodes, { requireReadable: false })).toBe(true);
  });
  it("drops a view with no nodes either way", () => {
    const lost = { x: -9000, y: 0, zoom: 1 };
    expect(shouldRestoreViewport(lost, size, nodes, { requireReadable: false })).toBe(false);
  });
});

describe("busiestCentre", () => {
  it("is null with nothing to centre on", () => {
    expect(busiestCentre([], size)).toBeNull();
  });
  it("centres on the crowded corner, not the middle", () => {
    const crowd = [node(0, 0), node(220, 0), node(0, 220), node(220, 220)];
    const lone = [node(9000, 9000)];
    // The middle of the crowd's box (0…420 on both axes), not the empty middle of the graph.
    expect(busiestCentre([...lone, ...crowd], size)).toEqual({ x: 210, y: 210 });
  });
  it("keeps the anchor wholly in view when the cluster's box is wider than the pane", () => {
    const anchor = { x: 0, y: 0, w: 200, h: 200, weight: 4 };
    const wideBoard = { x: 580, y: 0, w: 1000, h: 200, weight: 1 };
    const centre = busiestCentre([anchor, wideBoard], size);
    expect(centre).toEqual({ x: 500, y: 100 });
    const view = visibleRect(viewportCentredOn(centre!, size, 1), size);
    expect(fullyInside(view, anchor)).toBe(true);
  });
  it("weights projects waiting on Alex higher", () => {
    const pair = [node(0, 0), node(220, 0)];
    const hitl = [node(9000, 9000, 4)];
    expect(busiestCentre([...pair, ...hitl], size)).toEqual({ x: 9100, y: 9100 });
  });
});

/* ------------------------------------------------------------------ The opening */

const fullyInside = (view: Rect, box: Rect): boolean =>
  box.x >= view.x &&
  box.y >= view.y &&
  box.x + box.w <= view.x + view.w &&
  box.y + box.h <= view.y + view.h;

/**
 * The shape that opened on empty canvas: the projects in a group on the west, one far to the
 * east. The middle of the box around all of them is nowhere near a card.
 */
const card = (x: number, y: number, weight = 1) => ({ x, y, w: 200, h: 200, weight });
const west = [card(0, 0), card(420, 0, 4), card(0, 380), card(420, 380), card(210, 760)];
const east = [card(4200, 380)];
const graph = [...west, ...east];

const PANES = {
  desktop1440: { width: 1440, height: 844 },
  desktop1024: { width: 1024, height: 712 },
  tablet768: { width: 768, height: 968 },
  phone390: { width: 390, height: 731 },
} as const;

describe("openingViewport", () => {
  it("the old opening — the middle of the graph's box at zoom 1 — shows no card", () => {
    // What `fitView` with `minZoom: 1` did after `onInit` had picked the busy part.
    const box = boundsOf(graph)!;
    const middle = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
    for (const pane of [PANES.desktop1440, PANES.desktop1024, PANES.tablet768]) {
      expect(viewportShowsNodes(viewportCentredOn(middle, pane, 1), pane, graph)).toBe(false);
    }
  });

  it.each(Object.entries(PANES))(
    "%s: puts the busiest cluster's centre in the middle of the pane, with a whole card in view",
    (name, pane) => {
      const phone = name.startsWith("phone");
      const viewport = openingViewport(graph, pane, { phone })!;
      expect(viewport).not.toBeNull();
      expect(viewport.zoom).toBe(phone ? PHONE_OPENING_MIN_ZOOM : READABLE_ZOOM);

      const centre = busiestCentre(graph, pane, viewport.zoom)!;
      // Flow → screen: screen = flow × zoom + translate. The cluster centre lands mid-pane.
      expect(centre.x * viewport.zoom + viewport.x).toBeCloseTo(pane.width / 2, 6);
      expect(centre.y * viewport.zoom + viewport.y).toBeCloseTo(pane.height / 2, 6);

      const view = visibleRect(viewport, pane);
      expect(graph.some((box) => fullyInside(view, box))).toBe(true);
      // ...and it is the western group, never the empty middle or the lone eastern card alone.
      expect(west.some((box) => fullyInside(view, box))).toBe(true);
    },
  );

  it("shows the whole graph, centred, when it fits at the readable zoom", () => {
    const pane = PANES.desktop1440;
    const small = [card(0, 0), card(420, 0), card(210, 380)];
    const viewport = openingViewport(small, pane, { phone: false })!;
    expect(viewport.zoom).toBe(READABLE_ZOOM);
    const view = visibleRect(viewport, pane);
    expect(small.every((box) => fullyInside(view, box))).toBe(true);
    const box = boundsOf(small)!;
    expect((box.x + box.w / 2) * viewport.zoom + viewport.x).toBeCloseTo(pane.width / 2, 6);
  });

  it("is null with no nodes or no pane", () => {
    expect(openingViewport([], PANES.desktop1440, { phone: false })).toBeNull();
    expect(openingViewport(graph, { width: 0, height: 0 }, { phone: false })).toBeNull();
  });
});

describe("chooseOpeningViewport", () => {
  const pane = PANES.desktop1440;

  it("desktop opens on the whole map, whatever view was saved", () => {
    const fitAll = fitAllViewport(graph, pane)!;
    expect(fitAll.zoom).toBeLessThan(READABLE_ZOOM);
    const saved = [
      null,
      viewportCentredOn({ x: 4300, y: 480 }, pane, 1.2),
      { x: 9000, y: 9000, zoom: 1 },
      { x: -150, y: 0, zoom: 1 },
    ];
    for (const stored of saved) {
      const chosen = chooseOpeningViewport({ stored, candidates: graph, size: pane, phone: false });
      expect(chosen).toEqual({ source: "fit", viewport: fitAll });
      for (const node of graph) expect(viewportContains(chosen!.viewport, pane, node)).toBe(true);
    }
  });

  it("phone: ignores a saved view that shows nothing and opens readable", () => {
    const phonePane = PANES.phone390;
    const lost = { x: 9000, y: 9000, zoom: 1 };
    const chosen = chooseOpeningViewport({
      stored: lost,
      candidates: graph,
      size: phonePane,
      phone: true,
    });
    expect(chosen?.source).toBe("opening");
  });

  it("keeps the phone's zoomed-out saved view when it shows a card", () => {
    const phonePane = PANES.phone390;
    const mine = viewportCentredOn({ x: 300, y: 300 }, phonePane, 0.3);
    const chosen = chooseOpeningViewport({
      stored: mine,
      candidates: graph,
      size: phonePane,
      phone: true,
    });
    expect(chosen?.source).toBe("stored");
  });

  it("desktop tries 'Ver tudo' first, the phone ends with it; nothing without nodes", () => {
    const views = openingCandidates({ stored: null, candidates: graph, size: pane, phone: false });
    expect(views.map((view) => view.source)).toEqual(["fit", "opening"]);
    const phoneViews = openingCandidates({
      stored: null,
      candidates: graph,
      size: PANES.phone390,
      phone: true,
    });
    expect(phoneViews.map((view) => view.source)).toEqual(["opening", "fit"]);
    expect(openingCandidates({ stored: null, candidates: [], size: pane, phone: false })).toEqual(
      [],
    );
  });

  it("never opens on empty canvas while there are nodes (any layout, pane or saved view)", () => {
    let seed = 7;
    const random = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let run = 0; run < 300; run += 1) {
      const count = 1 + Math.floor(random() * 12);
      const nodes = Array.from({ length: count }, () =>
        card(random() * 9000 - 4500, random() * 6000 - 3000, random() < 0.2 ? 4 : 1),
      );
      const width = 320 + Math.floor(random() * 1600);
      const pane = { width, height: 480 + Math.floor(random() * 700) };
      const stored =
        random() < 0.5
          ? null
          : { x: random() * 8000 - 4000, y: random() * 8000 - 4000, zoom: 0.15 + random() * 2 };
      const chosen = chooseOpeningViewport({
        stored,
        candidates: nodes,
        size: pane,
        phone: width < 640,
      });
      expect(chosen).not.toBeNull();
      expect(viewportShowsNodes(chosen!.viewport, pane, nodes)).toBe(true);
    }
  });
});

/* ----------------------------------------------------------- overview names */

describe("overviewLines", () => {
  it("wraps at spaces and never breaks a word", () => {
    expect(overviewLines("Garden Tools Fleet", 8)).toEqual(["Garden", "Tools…"]);
    expect(overviewLines("Garden Tools Fleet", 6)).toEqual(["Garden", "Tool…"]);
    expect(overviewLines("Studio Desk", 8)).toEqual(["Studio", "Desk"]);
    expect(overviewLines("Quinta da Andorinha", 10)).toEqual(["Quinta da", "Andorinha"]);
    expect(overviewLines("Paper Lantern", 20)).toEqual(["Paper Lantern"]);
  });

  it("shortens a word longer than a line with an ellipsis instead of splitting it", () => {
    expect(overviewLines("Nettlebrook Bakery", 8)).toEqual(["Nettle…", "Bakery"]);
    const lines = overviewLines("Supercalifragilistic", 9);
    expect(lines).toEqual(["Superca…"]);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(9);
  });

  it("clamps to two lines and marks the cut", () => {
    const lines = overviewLines("torrelume Central Intelligence Hub", 12);
    expect(lines).toHaveLength(2);
    expect(lines.at(-1)?.endsWith("…")).toBe(true);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(12);
  });

  it("draws no name when a line cannot hold five characters", () => {
    expect(overviewLines("Paper Lantern", 4)).toEqual([]);
    expect(overviewLines("Paper Lantern", 5)).toEqual(["Paper", "Lan…"]);
  });

  it("every line fits the characters it was given, for any name and width", () => {
    const names = ["E2E Share UI Project 1794653504122", "Example Studio Site", "a b c d e f g"];
    for (const name of names) {
      for (let chars = 5; chars < 30; chars += 1) {
        const lines = overviewLines(name, chars);
        expect(lines.length).toBeLessThanOrEqual(2);
        // The ellipsis counts as two letters.
        for (const line of lines) {
          expect(line.length + (line.endsWith("…") ? 1 : 0)).toBeLessThanOrEqual(chars);
        }
        // Whole words: every line, without its ellipsis, is a run of whole words of the name
        // (or the start of one long word).
        for (const line of lines) {
          const words = line.replace(/ ?…$/, "").split(" ");
          for (const word of words.slice(0, -1)) expect(name.split(" ")).toContain(word);
        }
      }
    }
  });
});

describe("overview name size", () => {
  it("is 14 px on screen from 0.6 in and 12 px further out, never less", () => {
    expect(overviewNamePx(0.8) * 0.8).toBeCloseTo(14, 5);
    expect(overviewNamePx(0.45) * 0.45).toBeCloseTo(12, 5);
    for (let z = 0.15; z < READABLE_ZOOM; z += 0.0013) {
      expect(overviewNamePx(z) * z).toBeGreaterThanOrEqual(12);
    }
  });

  it("gives a 160 px cloud nine characters a line at the readable floor", () => {
    const floor = minReadableZoom([{ w: 160 }]);
    expect(overviewLineChars(160, floor)).toBeGreaterThanOrEqual(9);
    expect(overviewLines("Quinta da Andorinha", overviewLineChars(160, floor))).toEqual([
      "Quinta da",
      "Andorinha",
    ]);
  });
});

describe("minReadableZoom", () => {
  it("is set by the narrowest cloud, on a 0.05 step, within React Flow's range", () => {
    expect(minReadableZoom([{ w: 160 }, { w: 320 }])).toBeCloseTo(0.45, 10);
    expect(minReadableZoom([{ w: 320 }])).toBeCloseTo(0.2, 10);
    expect(minReadableZoom([{ w: 120 }])).toBeCloseTo(0.6, 10);
    expect(minReadableZoom([])).toBe(0.15);
    expect(minReadableZoom([{ w: 20 }])).toBe(READABLE_ZOOM);
  });
});

describe("readableFitViewport", () => {
  const pane = { width: 1440, height: 844 };
  const clouds = (n: number, gap: number) =>
    Array.from({ length: n }, (_, i) => ({
      x: (i % 5) * gap,
      y: Math.floor(i / 5) * gap,
      w: 160,
      h: 160,
    }));

  it("fits a graph that fits above the floor, with nothing off screen", () => {
    const nodes = clouds(6, 260);
    const fit = readableFitViewport(nodes, nodes, pane, minReadableZoom(nodes));
    expect(fit?.offscreen).toBe(0);
    expect(fit?.viewport.zoom).toBeGreaterThanOrEqual(0.45);
  });

  it("stops at the floor and counts the projects left off screen", () => {
    const nodes = clouds(19, 900);
    const floor = minReadableZoom(nodes);
    const fit = readableFitViewport(nodes, nodes, pane, floor);
    expect(fit?.viewport.zoom).toBeCloseTo(floor, 10);
    expect(fit?.offscreen).toBeGreaterThan(0);
    expect(fit?.offscreen).toBeLessThan(19);
    // The count is the truth about that viewport.
    const shown = nodes.filter((node) => viewportShowsNodes(fit!.viewport, pane, [node]));
    expect(shown.length).toBeGreaterThanOrEqual(19 - fit!.offscreen);
  });

  it("at the floor, centres on the crowd, not on the empty middle an outlier makes", () => {
    // 18 projects in a block near the origin and one parked far to the right.
    const crowd = clouds(18, 260);
    const nodes = [...crowd, { x: 6000, y: 0, w: 160, h: 160 }];
    const fit = readableFitViewport(nodes, nodes, pane, minReadableZoom(nodes))!;
    expect(fit.offscreen).toBeLessThanOrEqual(2);
    const shown = crowd.filter((node) => viewportShowsNodes(fit.viewport, pane, [node]));
    expect(shown.length).toBeGreaterThanOrEqual(17);
  });

  it("on a phone zooms out from the opening, not only pans", () => {
    const nodes = clouds(19, 400);
    const fit = readableFitViewport(
      nodes,
      nodes,
      { width: 390, height: 700 },
      minReadableZoom(nodes),
    );
    expect(fit!.viewport.zoom).toBeLessThan(PHONE_OPENING_MIN_ZOOM);
    expect(fit!.viewport.zoom).toBeLessThanOrEqual(PHONE_OPENING_MIN_ZOOM * 0.75 + 1e-9);
  });

  it("is null with nothing to show", () => {
    expect(readableFitViewport([], [], pane, 0.4)).toBeNull();
  });

  it("names the count in pt-PT, and the second press while there is one", () => {
    expect(offscreenNotice(1)).toBe(
      "1 projeto fica fora do ecrã: arrasta o canvas ou carrega outra vez em Ver tudo.",
    );
    expect(offscreenNotice(4)).toBe(
      "4 projetos ficam fora do ecrã: arrasta o canvas ou carrega outra vez em Ver tudo.",
    );
    expect(offscreenNotice(1, false)).toBe(
      "1 projeto fica fora do ecrã: arrasta o canvas para o ver.",
    );
    expect(offscreenNotice(4, false)).toBe(
      "4 projetos ficam fora do ecrã: arrasta o canvas para os ver.",
    );
  });

  it("a second press fits everything down to React Flow's floor", () => {
    const nodes = clouds(19, 900);
    const wide = readableFitViewport(nodes, nodes, pane, 0.15)!;
    expect(wide.viewport.zoom).toBeLessThan(minReadableZoom(nodes));
    expect(wide.offscreen).toBe(0);
  });
});
