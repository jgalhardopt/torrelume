import Link from "next/link";
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from "react";

import { FOCUS_RING } from "./classes";
import { cx } from "./cx";

/**
 * A filter or toggle chip. Selected is filled Teal with a check mark;
 * unselected is outlined and muted. Fill and the check say "selected" without relying on
 * colour. A real `<button aria-pressed>`, or, given `href`, a link with `aria-current="page"`
 * (a filter that lives in the URL, as Analítica's window does).
 *
 * 32 px on desktop (`control-sm`), 44 px under a finger; never wraps. The radius is the control
 * radius: a chip is a control. Status is a `StatusPill`, never a chip.
 *
 *   <Chip selected={filter === "mine"} onClick={() => setFilter("mine")}>Só meus</Chip>
 *   <Chip selected={days === 30} href="/analytics?days=30">30 d</Chip>
 */
interface ChipOwnProps {
  readonly selected: boolean;
  readonly children: ReactNode;
  /** A count shown after the label, as plain figures (not a badge). */
  readonly count?: number;
  readonly className?: string;
}

export type ChipButtonProps = ChipOwnProps &
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "className" | "aria-pressed"> & {
    readonly href?: undefined;
  };

export type ChipLinkProps = ChipOwnProps &
  Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "children" | "className" | "href"> & {
    readonly href: string;
    readonly scroll?: boolean;
  };

export type ChipProps = ChipButtonProps | ChipLinkProps;

const BASE = cx(
  "control-sm inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-control border px-3 text-data transition-colors disabled:pointer-events-none disabled:opacity-50",
  FOCUS_RING,
);
const ON = "border-teal bg-teal font-medium text-bg hover:bg-teal/90";
const OFF = "border-border text-text-muted hover:border-teal/60 hover:text-text";

function Content({
  selected,
  count,
  children,
}: Pick<ChipOwnProps, "selected" | "count" | "children">) {
  return (
    <>
      {selected ? (
        <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5 shrink-0">
          <path
            d="M3.5 8.5 6.5 11.5 12.5 5"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : null}
      <span>{children}</span>
      {count === undefined ? null : <span className="font-mono text-xs tabular-nums">{count}</span>}
    </>
  );
}

export function Chip(props: ChipProps) {
  if (props.href !== undefined) {
    const { selected, children, count, className, href, ...rest } = props;
    return (
      <Link
        {...rest}
        href={href}
        aria-current={selected ? "page" : undefined}
        data-selected={selected ? "true" : "false"}
        className={cx(BASE, selected ? ON : OFF, className)}
      >
        <Content selected={selected} count={count}>
          {children}
        </Content>
      </Link>
    );
  }

  const { selected, children, count, className, type, ...rest } = props;
  return (
    <button
      {...rest}
      type={type ?? "button"}
      aria-pressed={selected}
      data-selected={selected ? "true" : "false"}
      className={cx(BASE, selected ? ON : OFF, className)}
    >
      <Content selected={selected} count={count}>
        {children}
      </Content>
    </button>
  );
}
