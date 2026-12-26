/**
 * The canvas opens at a zoom where a project's name is readable.
 *
 * ADR-0022 D1: nothing under 12 px. Every text in a full card is 12 px or more in the node, so it
 * is 12 px or more on screen from `READABLE_ZOOM` upwards. Below it the cloud switches to
 * its overview form (the name alone, counter-scaled so it stays `OVERVIEW_NAME_PX` on screen).
 *
 * Everything here is pure, so the opening view and the "is the saved view usable?" test are
 * stated without a browser. The opening view itself is computed here too
 * (`openingCandidates`), from measured node boxes and the pane size, so the canvas never opens
 * on the empty middle of a graph whose projects sit in two groups.
 */
import { tr } from "@/i18n/canvas";
import { getViewportForBounds, type Viewport } from "@xyflow/react";

/** The smallest text inside a full card (summary, counts, badges): the kit minimum. */
export const MIN_CARD_TEXT_PX = 12;
/** The least any text may measure on screen (ADR-0022 D1). */
export const MIN_TEXT_PX = 12;
/**
 * 12 / 12 = 1: the full card is shown only where its smallest text is 12 px or more on screen
 * (it was 0.8, which made the summary and badges 9.6 px). Below it, the overview form.
 */
export const READABLE_ZOOM = MIN_TEXT_PX / MIN_CARD_TEXT_PX;
/** What a name measures on screen in the overview form, from `OVERVIEW_SMALL_BELOW` up. */
export const OVERVIEW_NAME_PX = 14;
/** Further out the name drops to the kit minimum, so a tile still holds whole words. */
export const OVERVIEW_FLOOR_NAME_PX = MIN_TEXT_PX;
export const OVERVIEW_SMALL_BELOW = 0.6;

/** True when the nodes are drawn too small for their full card to be read. */
export const isOverviewZoom = (zoom: number): boolean => zoom < READABLE_ZOOM;

/**
 * Zoom steps of 0.05, so a node re-renders per step of a pinch, not per frame. Rounded *down*:
 * the true zoom is never below its step, so anything sized for the step is at least that
 * size on screen. (A tiny epsilon keeps 0.3 from flooring to 0.25 through float noise.)
 */
export const quantiseZoom = (zoom: number): number =>
  Math.max(Math.floor(zoom * 20 + 1e-9) / 20, 0.05);

/** The overview name's size on screen at a quantised zoom: 14 px, or 12 px under 0.6. */
export const overviewNameScreenPx = (step: number): number =>
  step < OVERVIEW_SMALL_BELOW ? OVERVIEW_FLOOR_NAME_PX : OVERVIEW_NAME_PX;

/**
 * The overview name's size in node pixels: `overviewNameScreenPx` on screen at the quantised
 * zoom, so 12 px or more at the true zoom (which is never below its step).
 */
export const overviewNamePx = (zoom: number): number => {
  const step = quantiseZoom(zoom);
  return overviewNameScreenPx(step) / step;
};

/* ------------------------------------------------------- the overview name */

/**
 * The flow-space room a cloud's overview name has across: the node minus `.cloud__body`'s 2 px
 * inset and the overview form's 8 px side padding (`canvas.css`), on each side.
 */
export const OVERVIEW_TILE_INSET = 10;
/**
 * Space Grotesk at weight 600 averages about 0.53 em a character (measured: a nine-letter name is 57 px
 * at 12 px); 0.58 leaves room for capitals. Only used to pick how many characters a line takes:
 * the line itself is still clipped with an ellipsis by CSS if a name is wider than estimated.
 */
export const OVERVIEW_GLYPH_EM = 0.58;
/**
 * The narrowest name line that still reads: about nine characters at 12 px ("Andorinha",
 * "Mirasol", "Fennimoor"). "Ver tudo" never zooms out past the point where the narrowest cloud's
 * line is this wide (`minReadableZoom`): 0.45 for the usual 160 px cloud.
 */
export const OVERVIEW_LINE_MIN_PX = 60;
/** Fewer characters than this to a line and the tile shows no name (its title still has it). */
const OVERVIEW_MIN_CHARS = 5;

export const overviewLineFlowPx = (nodeWidth: number): number =>
  Math.max(nodeWidth - 2 * OVERVIEW_TILE_INSET, 1);

/** How many characters fit on one overview line of a `nodeWidth` cloud at quantised zoom `step`. */
export function overviewLineChars(nodeWidth: number, step: number): number {
  const lineScreenPx = overviewLineFlowPx(nodeWidth) * step;
  return Math.floor(lineScreenPx / (overviewNameScreenPx(step) * OVERVIEW_GLYPH_EM));
}

/**
 * The overview name as at most two lines of whole words. A name is never broken inside a
 * word ("Nettle brook Bakery" was `overflow-wrap: anywhere` at 0.2): words wrap at
 * spaces, a word longer than a whole line is shortened with "…", and a name that needs more
 * than two lines ends its second one with "…". Too little room for even a short word: no lines.
 */
export function overviewLines(name: string, maxChars: number, maxLines = 2): readonly string[] {
  const limit = Math.floor(maxChars);
  if (limit < OVERVIEW_MIN_CHARS) return [];
  // "…" is about two letters wide in Space Grotesk, so a shortened line keeps limit - 2 letters.
  const shorten = (word: string): string =>
    word.length <= limit ? word : `${word.slice(0, limit - 2)}…`;
  const words = name.split(/\s+/).filter((word) => word.length > 0);
  const lines: string[] = [];
  let line = "";
  let next = 0;
  while (next < words.length && lines.length < maxLines) {
    const word = words[next] ?? "";
    if (line === "") {
      line = shorten(word);
      next += 1;
    } else if (line.length + 1 + word.length <= limit) {
      line = `${line} ${word}`;
      next += 1;
    } else {
      lines.push(line);
      line = "";
    }
  }
  if (line !== "") lines.push(line);
  if (next < words.length && lines.length > 0) {
    // More name than room: the last line says so. Drop its last word rather than cut into it.
    const last = lines[lines.length - 1] ?? "";
    const space = last.lastIndexOf(" ");
    const marked = last.endsWith("…")
      ? last
      : last.length + 2 <= limit
        ? `${last}…`
        : space > 0
          ? `${last.slice(0, space)}…`
          : `${last.slice(0, limit - 2)}…`;
    lines[lines.length - 1] = marked;
  }
  return lines;
}

/**
 * The least zoom at which every cloud's overview tile still holds a readable name: its
 * name line is `OVERVIEW_LINE_MIN_PX` wide on screen in the narrowest cloud. Rounded up to the
 * 0.05 step the clouds draw at, never above `READABLE_ZOOM`, never below React Flow's floor.
 */
export function minReadableZoom(clouds: readonly Pick<Rect, "w">[]): number {
  if (clouds.length === 0) return FIT_ALL_MIN_ZOOM;
  const narrowest = Math.min(...clouds.map((cloud) => cloud.w));
  const raw = OVERVIEW_LINE_MIN_PX / overviewLineFlowPx(narrowest);
  const stepped = Math.ceil(raw * 20 - 1e-9) / 20;
  return clamp(stepped, FIT_ALL_MIN_ZOOM, READABLE_ZOOM);
}

export type Rect = {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
};
export type Size = { readonly width: number; readonly height: number };

/** The flow-space rectangle a viewport shows in a pane of `size`. */
export function visibleRect(viewport: Viewport, size: Size): Rect {
  return {
    x: -viewport.x / viewport.zoom,
    y: -viewport.y / viewport.zoom,
    w: size.width / viewport.zoom,
    h: size.height / viewport.zoom,
  };
}

const intersects = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/** At least one node is drawn in the view: the floor the opening view never goes below. */
export function viewportShowsNodes(
  viewport: Viewport,
  size: Size,
  nodes: readonly Rect[],
): boolean {
  if (nodes.length === 0) return true;
  const view = visibleRect(viewport, size);
  return nodes.some((node) => intersects(view, node));
}

/**
 * At least one node is wholly in view (or, when a node is bigger than the view at
 * this zoom, its middle is). Stricter than `viewportShowsNodes`: a view that only clips the side
 * of one card at the edge of the pane — what a saved view turns into once the window is a
 * different size — shows nothing worth restoring.
 */
export function viewportFramesNode(
  viewport: Viewport,
  size: Size,
  nodes: readonly Rect[],
): boolean {
  if (nodes.length === 0) return true;
  const view = visibleRect(viewport, size);
  const within = (start: number, length: number, viewStart: number, viewLength: number) =>
    length > viewLength
      ? start + length / 2 >= viewStart && start + length / 2 <= viewStart + viewLength
      : start >= viewStart && start + length <= viewStart + viewLength;
  return nodes.some(
    (node) => within(node.x, node.w, view.x, view.w) && within(node.y, node.h, view.y, view.h),
  );
}

/** Whether a saved viewport is restored: it frames a node and, on desktop, is readable. */
export function shouldRestoreViewport(
  viewport: Viewport,
  size: Size,
  nodes: readonly Rect[],
  options: { readonly requireReadable: boolean },
): boolean {
  if (options.requireReadable && isOverviewZoom(viewport.zoom)) return false;
  return viewportFramesNode(viewport, size, nodes);
}

export type FocusCandidate = Rect & { readonly weight: number };
export type Point = { readonly x: number; readonly y: number };

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), max);

/**
 * Where to open when the whole graph does not fit at `zoom`: the cluster around the node whose
 * `zoom`-sized window holds the most weight (a project is 1, one waiting on the owner is 4), so the
 * first screen is the busiest part of the map rather than the empty middle of it. The centre is
 * the middle of the box around that window's nodes, moved only as far as it takes to keep the
 * anchor node wholly in view. Ties keep the earlier node. `null` when there is nothing to centre on.
 */
export function busiestCentre(
  candidates: readonly FocusCandidate[],
  size: Size,
  zoom: number = READABLE_ZOOM,
): Point | null {
  const viewW = size.width / zoom;
  const viewH = size.height / zoom;
  let anchor: FocusCandidate | null = null;
  let members: FocusCandidate[] = [];
  let bestScore = -1;
  for (const candidate of candidates) {
    const window: Rect = {
      x: candidate.x + candidate.w / 2 - viewW / 2,
      y: candidate.y + candidate.h / 2 - viewH / 2,
      w: viewW,
      h: viewH,
    };
    const inside = candidates.filter((other) => intersects(window, other));
    const score = inside.reduce((sum, other) => sum + other.weight, 0);
    if (score > bestScore) {
      bestScore = score;
      anchor = candidate;
      members = inside;
    }
  }
  if (anchor === null) return null;

  const box = boundsOf(members) ?? anchor;
  // The anchor stays inside [centre - view/2, centre + view/2] (when it fits at all).
  const keep = (start: number, length: number, view: number, wanted: number): number =>
    length >= view
      ? start + length / 2
      : clamp(wanted, start + length - view / 2, start + view / 2);
  return {
    x: keep(anchor.x, anchor.w, viewW, box.x + box.w / 2),
    y: keep(anchor.y, anchor.h, viewH, box.y + box.h / 2),
  };
}

/* ------------------------------------------------------------ the opening view */

/** "Ver tudo": the whole graph however small (the cloud then draws its overview form). */
export const FIT_ALL_PADDING = 0.25;
export const FIT_ALL_MIN_ZOOM = 0.15;
export const FIT_ALL_MAX_ZOOM = 1;
/**
 * The phone opening: fitting the whole graph into ~400 px would shrink every card to a speck, so
 * it stops at 0.6 (overview form, names at 14 px with room for about ten characters a line) and
 * opens on the busiest part instead. It was 0.45, a hair above the readable floor, so
 * "Ver tudo" on a phone could only pan; from 0.6 it zooms out to the floor (0.45 for the usual
 * 160 px cloud) and says how many projects are still off screen.
 */
export const PHONE_OPENING_PADDING = 0.1;
export const PHONE_OPENING_MIN_ZOOM = 0.6;

/** The box around every rect, or `null` for none. */
export function boundsOf(rects: readonly Rect[]): Rect | null {
  if (rects.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const rect of rects) {
    minX = Math.min(minX, rect.x);
    minY = Math.min(minY, rect.y);
    maxX = Math.max(maxX, rect.x + rect.w);
    maxY = Math.max(maxY, rect.y + rect.h);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** The viewport that draws flow point `centre` in the middle of a pane of `size` at `zoom`. */
export function viewportCentredOn(centre: Point, size: Size, zoom: number): Viewport {
  return { x: size.width / 2 - centre.x * zoom, y: size.height / 2 - centre.y * zoom, zoom };
}

/**
 * The whole graph centred in the pane at the largest zoom in [`minZoom`, `maxZoom`] that keeps
 * `padding` clear — React Flow's own `fitView` arithmetic, so this and "Ver tudo" agree. `fits`
 * says whether all of it is really inside at that zoom (false when `minZoom` clamped it).
 */
function fitBounds(
  bounds: Rect,
  size: Size,
  padding: number,
  minZoom: number,
  maxZoom: number,
): { readonly viewport: Viewport; readonly fits: boolean } {
  const box = {
    x: bounds.x,
    y: bounds.y,
    width: Math.max(bounds.w, 1),
    height: Math.max(bounds.h, 1),
  };
  const ideal = getViewportForBounds(box, size.width, size.height, 0, Infinity, padding).zoom;
  const viewport = getViewportForBounds(box, size.width, size.height, minZoom, maxZoom, padding);
  return { viewport, fits: ideal >= viewport.zoom };
}

/**
 * The readable opening view: the whole graph when it fits at the opening zoom, otherwise the
 * busiest cluster at that zoom — never the middle of the graph's box, which is empty canvas as
 * soon as the projects sit in two groups. Desktop opens at `READABLE_ZOOM` exactly (full cards);
 * a phone fits between `PHONE_OPENING_MIN_ZOOM` and 1 (overview form). `null` with no nodes.
 */
export function openingViewport(
  candidates: readonly FocusCandidate[],
  size: Size,
  options: { readonly phone: boolean },
): Viewport | null {
  const bounds = boundsOf(candidates);
  if (bounds === null || size.width <= 0 || size.height <= 0) return null;
  const minZoom = options.phone ? PHONE_OPENING_MIN_ZOOM : READABLE_ZOOM;
  const maxZoom = options.phone ? 1 : READABLE_ZOOM;
  const padding = options.phone ? PHONE_OPENING_PADDING : FIT_ALL_PADDING;
  const fit = fitBounds(bounds, size, padding, minZoom, maxZoom);
  if (fit.fits) return fit.viewport;
  const centre = busiestCentre(candidates, size, fit.viewport.zoom);
  return centre === null ? fit.viewport : viewportCentredOn(centre, size, fit.viewport.zoom);
}

/** True when `node` is wholly inside what `viewport` shows of a pane of `size`. */
export function viewportContains(viewport: Viewport, size: Size, node: Rect): boolean {
  const view = visibleRect(viewport, size);
  return (
    node.x >= view.x - 0.5 &&
    node.y >= view.y - 0.5 &&
    node.x + node.w <= view.x + view.w + 0.5 &&
    node.y + node.h <= view.y + view.h + 0.5
  );
}

export type ReadableFit = {
  readonly viewport: Viewport;
  /** Projects not wholly on screen at that viewport (0 when everything fits). */
  readonly offscreen: number;
};

/**
 * "Ver tudo": every node in view, but never further out than `minZoom` (the zoom where a
 * tile still holds a readable name, `minReadableZoom`). When the whole graph needs less than
 * that, it stops at `minZoom` centred on the part of the graph that holds the most projects at
 * that zoom (`busiestCentre`, every project weighing the same) — the middle of the graph's box
 * is empty canvas when the projects sit in two groups or one sits far out — and says how many of
 * `projects` are left (partly) off screen, so the button never claims more than it shows.
 */
export function readableFitViewport(
  nodes: readonly Rect[],
  projects: readonly Rect[],
  size: Size,
  minZoom: number,
): ReadableFit | null {
  const bounds = boundsOf(nodes);
  if (bounds === null || size.width <= 0 || size.height <= 0) return null;
  const floor = Math.min(minZoom, FIT_ALL_MAX_ZOOM);
  const fit = fitBounds(bounds, size, FIT_ALL_PADDING, floor, FIT_ALL_MAX_ZOOM);
  if (fit.fits) return { viewport: fit.viewport, offscreen: 0 };
  const crowd = projects.length > 0 ? projects : nodes;
  const centre = busiestCentre(
    crowd.map((rect) => ({ ...rect, weight: 1 })),
    size,
    fit.viewport.zoom,
  );
  const viewport =
    centre === null ? fit.viewport : viewportCentredOn(centre, size, fit.viewport.zoom);
  const offscreen = projects.filter((project) => !viewportContains(viewport, size, project)).length;
  return { viewport, offscreen };
}

/**
 * What "Ver tudo" says when projects are left off screen. After a stop at the readable
 * floor a second press fits everything however small (`canWiden`); after that one, only panning
 * is left to suggest.
 */
export function offscreenNotice(count: number, canWiden = true): string {
  const head =
    count === 1 ? tr("1 project is off screen") : tr("{count} projects are off screen", { count });
  return canWiden
    ? tr("{head}: drag the canvas or press View all again.", { head })
    : count === 1
      ? tr("{head}: drag the canvas to see it.", { head })
      : tr("{head}: drag the canvas to see them.", { head });
}

/** "Ver tudo" as a viewport: the last resort when nothing else shows a node. */
export function fitAllViewport(candidates: readonly Rect[], size: Size): Viewport | null {
  const bounds = boundsOf(candidates);
  if (bounds === null || size.width <= 0 || size.height <= 0) return null;
  return fitBounds(bounds, size, FIT_ALL_PADDING, FIT_ALL_MIN_ZOOM, FIT_ALL_MAX_ZOOM).viewport;
}

export type OpeningSource = "stored" | "opening" | "fit";

/**
 * The views to try when the canvas opens, best first. Desktop: "Ver tudo" only, so the
 * whole map is on screen. Phone: the saved view (when `shouldRestoreViewport` accepts it), the
 * readable opening, then "Ver tudo". The canvas applies them in order and stops
 * at the first that shows a node (`viewportShowsNodes` on the view really applied), so it never
 * opens on empty canvas while there are nodes to show. Empty when there are no nodes.
 */
export function openingCandidates(input: {
  readonly stored: Viewport | null;
  readonly candidates: readonly FocusCandidate[];
  readonly size: Size;
  readonly phone: boolean;
}): readonly { readonly source: OpeningSource; readonly viewport: Viewport }[] {
  const { stored, candidates, size, phone } = input;
  if (candidates.length === 0) return [];
  const views: { source: OpeningSource; viewport: Viewport }[] = [];
  // On desktop the canvas opens showing the whole map,
  // whatever was saved. The readable opening
  // (zoom 1 on the busiest cluster) left most projects off screen on a laptop. The
  // cloud draws its overview form (names counter-scaled to stay legible) below READABLE_ZOOM, and
  // the user zooms in from there. The phone keeps the readable opening: a whole map in 400 px is
  // specks.
  // A map too wide even for React Flow's floor (0.15) is centred on its empty middle, so the
  // readable opening stays behind it as the fallback the canvas uses when "Ver tudo" shows no node.
  if (!phone) {
    const fit = fitAllViewport(candidates, size);
    if (fit !== null) views.push({ source: "fit", viewport: fit });
    const opening = openingViewport(candidates, size, { phone });
    if (opening !== null) views.push({ source: "opening", viewport: opening });
    return views;
  }
  if (
    stored !== null &&
    shouldRestoreViewport(stored, size, candidates, { requireReadable: !phone })
  ) {
    views.push({ source: "stored", viewport: stored });
  }
  const opening = openingViewport(candidates, size, { phone });
  if (opening !== null) views.push({ source: "opening", viewport: opening });
  const fit = fitAllViewport(candidates, size);
  if (fit !== null) views.push({ source: "fit", viewport: fit });
  return views;
}

/** The first of `openingCandidates` that shows a node (the pure form of the canvas's invariant). */
export function chooseOpeningViewport(
  input: Parameters<typeof openingCandidates>[0],
): { readonly source: OpeningSource; readonly viewport: Viewport } | null {
  const views = openingCandidates(input);
  return (
    views.find((view) => viewportShowsNodes(view.viewport, input.size, input.candidates)) ??
    views.at(-1) ??
    null
  );
}

/** Two viewports React Flow would draw the same (the d3 transform round-trips through floats). */
export const sameViewport = (a: Viewport, b: Viewport): boolean =>
  Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.zoom - b.zoom) < 0.001;
