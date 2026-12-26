import { Children, Fragment, type ReactNode } from "react";

import { cx } from "./cx";

/**
 * Who created it, who does it, what it covers: plain muted text, not a
 * pill. 13 px (the data size) by default, 12 px with `size="xs"`; one line, truncated, with the
 * full value in `title`. `mono` only when the value is an id, a hash or a key prefix.
 *
 *   <MetaText label="de">the owner</MetaText>
 *   <MetaText label="para">builder-1</MetaText>
 *   <MetaText mono title={key.key_prefix}>{key.key_prefix}…</MetaText>
 */
export interface MetaTextProps {
  /** A short lead word ("de", "para", "em"), drawn the same muted colour. */
  readonly label?: ReactNode;
  readonly children: ReactNode;
  readonly mono?: boolean;
  readonly size?: "data" | "xs";
  readonly title?: string;
  readonly className?: string;
}

export function MetaText({
  label,
  children,
  mono = false,
  size = "data",
  title,
  className,
}: MetaTextProps) {
  return (
    <span
      title={title}
      className={cx(
        "text-text-muted inline-flex max-w-full min-w-0 items-baseline gap-1 whitespace-nowrap",
        size === "xs" ? "text-xs" : "text-data",
        className,
      )}
    >
      {/* The space is for the accessible name and copy-paste ("de Atlas", not "deAtlas"); a
          whitespace-only text node makes no flex item, so the `gap` alone still spaces it. */}
      {label ? (
        <>
          <span className="shrink-0">{label}</span>{" "}
        </>
      ) : null}
      <span className={cx("min-w-0 truncate", mono && "font-mono")}>{children}</span>
    </span>
  );
}

/**
 * Several pieces of metadata in a row, spaced instead of joined with " · " (ADR-0022, words).
 * Wraps onto a second line rather than overflowing.
 *
 *   <MetaGroup>
 *     <MetaText label="de">the owner</MetaText>
 *     <time dateTime={iso}>{formatDateTimeShort(iso, now)}</time>
 *   </MetaGroup>
 */
export interface MetaGroupProps {
  readonly as?: "div" | "p" | "span";
  readonly className?: string;
  readonly children: ReactNode;
}

export function MetaGroup({ as: Tag = "div", className, children }: MetaGroupProps) {
  // The pieces are spaced by `gap`, which a screen reader does not hear: a space between each
  // two keeps the accessible name and a copy-paste in words ("de Atlas em Obra", not
  // "de AtlasemObra"). A whitespace-only text node makes no flex item, so the layout is unchanged.
  const pieces = Children.toArray(children);
  return (
    <Tag
      className={cx(
        "text-text-muted text-data flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1",
        className,
      )}
    >
      {pieces.map((piece, index) => (
        <Fragment key={index}>
          {index === 0 ? null : " "}
          {piece}
        </Fragment>
      ))}
    </Tag>
  );
}
