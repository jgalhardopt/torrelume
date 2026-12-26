import { tr } from "@/i18n/common";
import { cx } from "./cx";

/**
 * The loading state of a data region: the shape of what is coming, no
 * spinner (docs/03 §7). Three shapes:
 *
 *   <Skeleton />                                   one line of text
 *   <Skeleton lines={3} />                         a paragraph (the last line shorter)
 *   <Skeleton variant="block" height="6rem" />     a card, a chart, an image
 *   <Skeleton variant="table-rows" rows={6} columns={4} />   a table or a list
 *
 * The wrapper is a polite `role="status"` with a hidden "A carregar…" (or `label`); the shapes
 * are hidden from assistive technology. The pulse stops under `prefers-reduced-motion`.
 * Widths are a fixed pattern, never random, so the server and the browser draw the same thing.
 */
export interface SkeletonProps {
  readonly variant?: "line" | "block" | "table-rows";
  /** `line`: how many lines (default 1). */
  readonly lines?: number;
  /** `table-rows`: how many rows (default 5) and columns (default 4). */
  readonly rows?: number;
  readonly columns?: number;
  /** `block`: any CSS length (default "6rem"). */
  readonly height?: string;
  /** What is loading, for screen readers. */
  readonly label?: string;
  readonly className?: string;
}

const SHAPE = "bg-border animate-pulse motion-reduce:animate-none";
const LINE_WIDTHS = ["100%", "92%", "96%", "88%"] as const;
const CELL_WIDTHS = ["w-16", "w-20", "w-12", "w-24"] as const;

export function Skeleton({
  variant = "line",
  lines = 1,
  rows = 5,
  columns = 4,
  height = "6rem",
  label = tr("Loading…"),
  className,
}: SkeletonProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      data-state="loading"
      data-variant={variant}
      className={cx("w-full", className)}
    >
      <span className="sr-only">{label}</span>
      {variant === "block" ? (
        <div aria-hidden="true" className={cx(SHAPE, "rounded-panel w-full")} style={{ height }} />
      ) : variant === "table-rows" ? (
        <div aria-hidden="true" className="flex flex-col">
          {Array.from({ length: Math.max(1, rows) }, (_, row) => (
            <div
              key={row}
              data-skeleton-row=""
              className="border-border/60 flex items-center gap-4 border-t py-3 first:border-t-0"
            >
              <div
                className={cx(SHAPE, "h-3 min-w-0 flex-1 rounded-full")}
                style={{ maxWidth: LINE_WIDTHS[row % LINE_WIDTHS.length] }}
              />
              {Array.from({ length: Math.max(0, columns - 1) }, (_, column) => (
                <div
                  key={column}
                  className={cx(
                    SHAPE,
                    "h-3 shrink-0 rounded-full",
                    CELL_WIDTHS[(row + column) % CELL_WIDTHS.length],
                  )}
                />
              ))}
            </div>
          ))}
        </div>
      ) : (
        <div aria-hidden="true" className="flex flex-col gap-2.5 py-0.5">
          {Array.from({ length: Math.max(1, lines) }, (_, index) => (
            <div
              key={index}
              className={cx(SHAPE, "h-3 rounded-full")}
              style={{
                width:
                  lines > 1 && index === lines - 1
                    ? "60%"
                    : LINE_WIDTHS[index % LINE_WIDTHS.length],
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
