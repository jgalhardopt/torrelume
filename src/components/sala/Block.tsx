import { tr } from "@/i18n/pages";
import type { ReactNode } from "react";

import { ErrorState, SectionLabel, cx } from "@/components/ui";

import { RetryButton } from "./RetryButton";

/**
 * One block of the Sala de controlo: a section label (and, beside it, a count or a
 * link), then the block's one panel. The panel is the only container level: rows, tables and
 * the four states sit straight inside it (ADR-0022 D6).
 */
export const BLOCK_BODY = "panel rounded-panel overflow-hidden";

/** A whole-row link inside a panel: Teal ring drawn inside, so the panel's edge never clips it. */
export const ROW_LINK = cx(
  "outline-none transition-colors hover:bg-surface",
  "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal",
);

export interface BlockProps {
  /** Short id: the heading is `sala-<id>-label`, the section `data-testid="sala-<id>"`. */
  readonly id: string;
  readonly title: string;
  /** A count or a link, at the end of the label row. */
  readonly aside?: ReactNode;
  readonly children: ReactNode;
}

export function Block({ id, title, aside, children }: BlockProps) {
  const labelId = `sala-${id}-label`;
  return (
    <section
      aria-labelledby={labelId}
      data-testid={`sala-${id}`}
      className="flex min-w-0 flex-col gap-2"
    >
      <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <SectionLabel id={labelId}>{title}</SectionLabel>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** A block whose read failed: what failed and a retry. Never shown as an empty block. */
export function BlockError({ what, testId }: { readonly what: string; readonly testId: string }) {
  return (
    <ErrorState
      data-testid={testId}
      className={cx("py-6")}
      title={tr("Could not read {what}.", { what })}
      description={tr("Try again. If it continues, check the Supabase status in Sentinel.")}
      action={<RetryButton />}
    />
  );
}
