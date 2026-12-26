"use client";

/**
 * The Project Cloud (`docs/03-DESIGN-SYSTEM.md` §3).
 *
 * All of the arithmetic lives in `./cloud-style`; this file is the DOM for it. Layering,
 * from the back:
 *
 *   1. `.cloud__glow`   — the only element that animates. It wears the `pulse-*` class from
 *                         `globals.css` (box-shadow keyframes) and is the only place with
 *                         `will-change`, so the browser promotes one cheap layer per node
 *                         instead of promoting the text as well.
 *   2. `.cloud__ring`   — the border. Painted as a background so the `urgent`/HITL tone can
 *                         be the full heat gradient rather than a flat colour.
 *   3. `.cloud__body`   — the glass interior plus the density gradients, whose opacity rises
 *                         with `pending_count` (docs/03 §3).
 *
 * Nothing here uses JS animation, so `prefers-reduced-motion` is honoured by the single rule
 * already in `globals.css` plus the two in `canvas.css`.
 */
import { tr } from "@/i18n/canvas";
import { memo, useContext, useMemo } from "react";
import {
  Handle,
  NodeResizer,
  Position,
  useStore,
  type NodeProps,
  type OnResizeEnd,
} from "@xyflow/react";
import { formatNumber } from "@/lib/format";
import { readNodeCoverUrl } from "@/lib/media/node-cover";
import { CanvasClockContext } from "./clock";
import { aiRing, cloudStyle, formatCountdown } from "./cloud-style";
import {
  NODE_COVER_OPACITY_DEFAULT,
  NODE_DROP_HANDLE,
  PROJECT_NODE_MAX_SIZE,
  PROJECT_NODE_MIN_SIZE,
} from "./graph-to-flow";
import type { CloudNodeType } from "./graph-to-flow";
import { RimHandles } from "./RimHandles";
import {
  isOverviewZoom,
  overviewLineChars,
  overviewLines,
  overviewNamePx,
  quantiseZoom,
} from "./readable-zoom";

/** A cloud's size when React Flow has not handed one over (the auto size of a quiet project). */
const DEFAULT_CLOUD_WIDTH = 160;

export type CloudNodeProps = NodeProps<CloudNodeType> & {
  /**
   * Commit a corner drag. `CanvasView` paints it optimistically and debounces
   * `updateProjectNodeStyle({ node_size })`, exactly as it does for a region's bounds.
   */
  readonly onResize?: (projectId: string, size: number) => void;
};

function CloudNodeComponent({ id, data, selected, width, onResize }: CloudNodeProps) {
  const now = useContext(CanvasClockContext);
  const { name, summary, stats } = data;

  // Zoomed out past readable (`READABLE_ZOOM`) the card is a name and nothing else, set
  // larger so it measures 14 px on screen. The selector answers in 0.05 zoom steps (0 = full
  // card), so a node re-renders per step of a pinch and not per frame.
  const overviewStep = useStore((state) => {
    const zoom = state.transform[2];
    return isOverviewZoom(zoom) ? quantiseZoom(zoom) : 0;
  });
  const overview = overviewStep > 0;
  // The overview name as whole words on at most two lines, sized for this cloud at this
  // step: never broken inside a word, a word too long for the line shortened with "…".
  const nameLines = useMemo(
    () =>
      overview
        ? overviewLines(name, overviewLineChars(width ?? DEFAULT_CLOUD_WIDTH, overviewStep))
        : null,
    [overview, name, width, overviewStep],
  );

  // The cover (ADR-0008 §1). The bucket is private since
  // `20260916000020_covers_private.sql`, so this is a signed URL the snapshot loader minted, not
  // something derived here — nothing on the client can turn a storage path into a readable URL.
  // Still read defensively: `graph-to-flow.ts` belongs to another work package, so the field may
  // be absent, camelCase or snake_case.
  const coverUrl = useMemo(() => readNodeCoverUrl(data), [data]);

  const style = useMemo(() => cloudStyle(stats), [stats]);
  const ring = useMemo(() => aiRing(stats), [stats]);
  const countdown = useMemo(
    () => (now === null ? null : formatCountdown(stats.nearest_deadline, now)),
    [stats.nearest_deadline, now],
  );

  // One object, rebuilt only when the style does — no inline literal churn per render.
  //
  // The *size* is deliberately not here any more. `.cloud` fills its React Flow
  // wrapper (`width: 100%`, `canvas.css`) and the wrapper is sized from the node's declared
  // `width`/`height` (`graph-to-flow.ts`), which is the only arrangement in which a
  // `<NodeResizer>` drag repaints live: React Flow updates the declared size on every frame of
  // the drag, and an inline `${style.size}px` here would fight it all the way.
  const rootStyle = useMemo(
    () =>
      ({
        "--cloud-ring": style.colour,
        "--cloud-swatch": style.swatch,
        "--cloud-blend": style.blend,
        "--cloud-density": String(style.density),
        "--cloud-cover-opacity": String(data.coverOpacity ?? NODE_COVER_OPACITY_DEFAULT),
        ...(overviewStep > 0
          ? { "--cloud-overview-name": `${overviewNamePx(overviewStep)}px` }
          : {}),
      }) as React.CSSProperties,
    [style, data.coverOpacity, overviewStep],
  );

  const handleResizeEnd: OnResizeEnd = (_event, params) => {
    // Square by construction (`keepAspectRatio`), so either side is the size; the larger one is
    // taken so a sub-pixel rounding difference can never shrink a cloud by one pixel per drag.
    onResize?.(id, Math.round(Math.max(params.width, params.height)));
  };

  return (
    <div
      className={`cloud${selected === true ? " cloud--selected" : ""}${overview ? " cloud--overview" : ""}`}
      style={rootStyle}
      data-overview={overview ? "true" : undefined}
      data-tone={style.tone}
      data-testid="cloud-node"
    >
      {/* The manual size override. Handles only while the cloud is selected (the
          pattern `RegionNode` set), square (`keepAspectRatio`), and bounded by the very numbers
          the `check` constraints in `20260917000025_node_style.sql` enforce, so the browser can
          never offer a size Postgres will refuse. The ring/heat colour, the pulse and the badges
          are all relative layers, so they keep working at any size. */}
      <NodeResizer
        isVisible={selected === true && onResize !== undefined}
        color={style.swatch}
        keepAspectRatio
        minWidth={PROJECT_NODE_MIN_SIZE}
        minHeight={PROJECT_NODE_MIN_SIZE}
        maxWidth={PROJECT_NODE_MAX_SIZE}
        maxHeight={PROJECT_NODE_MAX_SIZE}
        onResizeEnd={handleResizeEnd}
      />

      <div
        aria-hidden
        className={`cloud__glow${style.pulseClass === null ? "" : ` ${style.pulseClass}`}`}
      />

      <div aria-hidden className="cloud__ring" />

      {ring.visible ? (
        // docs/03 §3 — the AI-working ring, a layer of its own so it can spin
        // independently of `.cloud__ring` (which paints the priority/HITL tone). Only this
        // element carries `will-change`, and only while it is actually animating.
        <div
          aria-hidden
          data-testid="cloud-ai-orbit"
          className={`cloud__ai-orbit${ring.spinning ? " cloud__ai-orbit--spinning" : ""}${
            ring.blocked ? " cloud__ai-orbit--blocked" : ""
          }`}
        >
          {ring.blocked ? (
            <span aria-hidden data-testid="cloud-ai-notch" className="cloud__ai-notch" />
          ) : null}
        </div>
      ) : null}

      <div className="cloud__body">
        {coverUrl === null ? null : (
          // Inside `.cloud__body`, not behind it: the body paints an opaque `--color-bg-elev`,
          // so a layer under it would never be seen. It sits below `.cloud__density` and the
          // label, at `--cloud-cover-opacity` (`projects.cover_opacity`, 0.35 by
          // default), so the heat gradient and the pulse still read first unless the owner
          // deliberately turns the cover up.
          // Not `next/image` — the Supabase host is not in `images.remotePatterns` and a 320 px
          // thumb needs no optimiser.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            aria-hidden
            alt=""
            src={coverUrl}
            loading="lazy"
            decoding="async"
            data-testid="cloud-cover"
            className="cloud__cover"
          />
        )}

        <div aria-hidden className="cloud__density" />

        <div className="cloud__badges" hidden={overview}>
          {stats.hitl_count > 0 ? (
            <span className="cloud__badge cloud__badge--hitl" data-testid="cloud-hitl">
              <span aria-hidden>⚠</span> HITL {formatNumber(stats.hitl_count)}
            </span>
          ) : null}

          {ring.visible ? (
            // The icon spins in lockstep with `.cloud__ai-orbit` (docs/03 §3).
            <span className="cloud__badge cloud__badge--ai" data-testid="cloud-ai">
              <span
                aria-hidden
                className={`cloud__ai-ring${ring.spinning ? " cloud__ai-ring--spinning" : ""}`}
              />{" "}
              {/* pt-PT "IA", not "AI". */}
              {tr("AI {count}", { count: formatNumber(ring.count) })}
            </span>
          ) : null}

          {countdown === null ? null : (
            <span
              className={`cloud__badge cloud__badge--deadline${
                countdown.overdue ? " cloud__badge--overdue" : ""
              }`}
              data-testid="cloud-deadline"
            >
              {countdown.label}
            </span>
          )}
        </div>

        <div className="cloud__label">
          {nameLines === null ? (
            <p className="cloud__name" title={name}>
              {name}
            </p>
          ) : (
            <p className="cloud__name" title={name} data-testid="cloud-overview-name">
              {/* The whole name for assistive tech; the lines are what fits on the tile. */}
              <span className="sr-only">{name}</span>
              {nameLines.map((line, index) => (
                <span key={index} aria-hidden className="cloud__name-line">
                  {line}
                </span>
              ))}
            </p>
          )}
          {overview || summary === null || summary.length === 0 ? null : (
            <p className="cloud__summary">{summary}</p>
          )}
          {/* At 10 px this line was unreadable on a 1440 px screen, and on a project
              with nothing open it said "0 abertas · 0 feitas", which is noise where the empty
              cloud already says it. Now 11 px mono (`canvas.css`) and only drawn when there is
              a count to read. */}
          {overview || (stats.pending_count === 0 && stats.done_count === 0) ? null : (
            <p className="cloud__counts" data-testid="cloud-counts">
              <span data-testid="cloud-pending">
                {tr("{pending_count} open", {
                  pending_count: formatNumber(stats.pending_count),
                })}
              </span>
              <span>{tr("{done_count} done", { done_count: formatNumber(stats.done_count) })}</span>
            </p>
          )}
        </div>
      </div>

      {/* The drop target *is the cloud*. A handle the size of the node puts its
          centre at the node's centre, and React Flow prefers the handle under the pointer over
          the closest one by distance, so a wire released anywhere on this cloud lands on this
          cloud and never on the neighbour whose rim dot happened to be nearer. It cannot start
          a drag (`isConnectableStart={false}`), which is what keeps it `pointer-events: none`
          until a connection is in flight — otherwise every click on a cloud would pull a wire
          instead of moving the node. Invisible, and never an edge anchor: `graph-to-flow.ts`
          names `in`/`out` on every edge it derives. */}
      <Handle
        id={NODE_DROP_HANDLE}
        type="target"
        position={Position.Left}
        isConnectableStart={false}
        className="cloud__drop"
      />

      {/* A grab point on each of the four sides. The canvas runs
          `connectionMode="loose"`, so a wire can start or end on any of them; the ids are what
          let React Flow tell them apart (without ids a drag started on one dot is reported as
          starting on another), and `EditableEdge` decides per frame which side the line meets. */}
      <RimHandles className="cloud__handle" />
    </div>
  );
}

/**
 * Memoised: React Flow re-renders every node component whenever the node array identity
 * changes, and `mergeNodes` deliberately keeps untouched nodes' `data` identity so this
 * comparison short-circuits for the 29 clouds a single task update did not touch.
 */
export const CloudNode = memo(CloudNodeComponent);
CloudNode.displayName = "CloudNode";
