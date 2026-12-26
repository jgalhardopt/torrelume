import type { ReactNode } from "react";

/**
 * One cell of a settings table. Under 40rem a row restacks: each cell carries its own column head
 * as a small label, so the table never scrolls sideways (docs/03 §8, D8). The header row is
 * `sr-only` there.
 */
export function Cell({
  label,
  className,
  children,
}: {
  readonly label: string;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <td
      className={`py-2.5 pr-4 align-top max-sm:flex max-sm:items-baseline max-sm:gap-2 max-sm:py-0.5 ${className ?? ""}`}
    >
      <span className="label shrink-0 sm:hidden">{label}</span>
      <span className="min-w-0">{children}</span>
    </td>
  );
}
