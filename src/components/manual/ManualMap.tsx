/**
 * The manual's "map" block: boxes grouped in zones with numbered arrows between them, in SVG (it
 * scales with the screen and prints). An arrow's number points to the list below, which says the
 * connection in words: the version for a phone and for screen readers.
 *
 * Colors come from the theme's tokens (`--color-teal`, …) through the classes of `manual.css`. The
 * marker ids carry the block's `id`, because the manual and the help dialog can share a page.
 */
import type { ReactNode } from "react";

import { tr } from "@/i18n/manual";
import type { ManualMap as ManualMapBlock, ManualTone } from "@/lib/manual/types";
import { edgePoints, pathData, pointAt, type Point } from "@/lib/manual/map-geometry";

import { renderInline } from "./inline";

const TONES: readonly ManualTone[] = ["teal", "orange", "terracotta", "muted"];

export function ManualMap({ block, id }: { block: ManualMapBlock; id: string }): ReactNode {
  const nodes = new Map(block.nodes.map((node) => [node.id, node]));
  const titleId = `${id}-map-title`;
  const marker = (tone: ManualTone) => `${id}-map-arrow-${tone}`;

  return (
    <figure className="manual-map">
      <figcaption className="manual-flow__title" id={titleId}>
        {block.title}
      </figcaption>
      <div className="manual-map__scroll">
        <svg
          className="manual-map__svg"
          viewBox={`0 0 ${block.width} ${block.height}`}
          role="img"
          aria-labelledby={titleId}
        >
          <defs>
            {TONES.map((tone) => (
              <marker
                key={tone}
                id={marker(tone)}
                className={`manual-map__arrow manual-map__arrow--${tone}`}
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M0 0 L10 5 L0 10 z" />
              </marker>
            ))}
          </defs>

          {block.zones.map((zone, index) => (
            <g
              key={`${id}-zone${index}`}
              className={`manual-map__zone manual-map__zone--${zone.tone}`}
            >
              <rect x={zone.x} y={zone.y} width={zone.w} height={zone.h} rx="14" />
              <text x={zone.x + 12} y={zone.y + 20} className="manual-map__zone-label">
                {zone.label}
              </text>
            </g>
          ))}

          {block.edges.map((edge, index) => {
            const from = nodes.get(edge.from);
            const to = nodes.get(edge.to);
            if (!from || !to) return null;
            const points = edgePoints(from, to, edge.via as readonly Point[] | undefined);
            const [mx, my] = pointAt(points, edge.labelAt ?? 0.5);
            return (
              <g
                key={`${id}-edge${index}`}
                className={`manual-map__edge manual-map__edge--${edge.tone}${edge.optional ? " manual-map__edge--dashed" : ""}`}
              >
                <path
                  d={pathData(points)}
                  markerEnd={`url(#${marker(edge.tone)})`}
                  markerStart={edge.both ? `url(#${marker(edge.tone)})` : undefined}
                />
                <circle cx={mx} cy={my} r="10" className="manual-map__badge" />
                <text x={mx} y={my} className="manual-map__badge-text">
                  {index + 1}
                </text>
              </g>
            );
          })}

          {block.nodes.map((node) => (
            <g
              key={`${id}-node-${node.id}`}
              className={`manual-map__node manual-map__node--${node.tone}`}
            >
              <rect x={node.x} y={node.y} width={node.w} height={node.h} rx="10" />
              <text x={node.x + 12} y={node.y + 22} className="manual-map__node-label">
                {node.label}
              </text>
              {(node.sub ?? []).map((line, lineIndex) => (
                <text
                  key={`${id}-node-${node.id}-sub${lineIndex}`}
                  x={node.x + 12}
                  y={node.y + 40 + lineIndex * 15}
                  className="manual-map__node-sub"
                >
                  {line}
                </text>
              ))}
            </g>
          ))}
        </svg>
      </div>

      <ol className="manual-map__list">
        {block.edges.map((edge, index) => (
          <li key={`${id}-edge-text${index}`} className="manual-map__item">
            <span
              className={`manual-map__number manual-map__number--${edge.tone}`}
              aria-hidden="true"
            >
              {index + 1}
            </span>
            <span className="manual-map__item-text">
              <strong>
                {nodes.get(edge.from)?.label} {edge.both ? "↔" : "→"} {nodes.get(edge.to)?.label}
              </strong>
              {edge.optional ? (
                <span className="manual-map__later"> ({tr("optional")})</span>
              ) : null}
              {": "}
              {renderInline(edge.text, `${id}-edge-text${index}`)}
            </span>
          </li>
        ))}
      </ol>
      {block.note ? (
        <p className="manual-flow__note">{renderInline(block.note, `${id}-map-note`)}</p>
      ) : null}
    </figure>
  );
}
