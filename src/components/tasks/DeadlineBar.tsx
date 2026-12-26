import { tr } from "@/i18n/work";
import { formatDateShort, formatDeadline } from "@/lib/format";
import type { Enums } from "@/lib/db/types";

export interface DeadlineBarProps {
  /** ISO timestamp the task was created — the start of the elapsed/(deadline-created) ratio. */
  createdAt: string;
  deadlineAt: string | null;
  now?: Date;
  className?: string;
  /**
   * The task's status. Finished work (`done`, `cancelled`) has no deadline to race any
   * more: it never shows "atrasada" or the urgency colours. A done task with `completedAt` says
   * when it was finished ("concluída a 13 nov", muted, no bar); otherwise nothing is drawn, since
   * the status pill beside it already says "Concluída" / "Cancelada".
   */
  status?: Enums<"task_status">;
  /** `tasks.completed_at`, for "concluída a …". */
  completedAt?: string | null;
}

/** A task whose deadline no longer means anything. */
export function isSettledStatus(status: Enums<"task_status"> | undefined): boolean {
  return status === "done" || status === "cancelled";
}

/**
 * docs/03-DESIGN-SYSTEM.md §4 — track width 100%, fill = elapsed / (deadline − created) clamped,
 * colour Teal → Orange → Terracotta as it passes 60% / 85%; overdue label in Terracotta.
 *
 * The label comes from `formatDeadline` — minutes under an hour, hours under
 * 48 h, days from 48 h on ("faltam 3 d", "atrasada 54 d"; it used to read "atrasada 1305h"), in
 * the 12 px sans with tabular figures. No deadline renders nothing at all: docs/03 §4, "nothing
 * empty is rendered" (it used to draw an empty track labelled "sem prazo" on every row).
 *
 * The bar is a size container: in a slot narrower than 8rem (the compact task row's 80 px) the
 * track steps aside and the label keeps the room, instead of running into the status pill.
 * Give it a width (its parent's, or `className="w-40"`); it does not size itself from its content.
 */
export function DeadlineBar({
  createdAt,
  deadlineAt,
  now = new Date(),
  className,
  status,
  completedAt = null,
}: DeadlineBarProps) {
  if (isSettledStatus(status)) {
    if (deadlineAt === null || status !== "done" || completedAt === null) return null;
    return (
      <div
        className={["deadline-bar flex items-center", className].filter(Boolean).join(" ")}
        data-state="settled"
      >
        <span className="text-text-muted shrink-0 text-xs whitespace-nowrap tabular-nums">
          {tr("completed {completedAt}", { completedAt: formatDateShort(completedAt, now) })}
        </span>
      </div>
    );
  }

  const phrase = formatDeadline(deadlineAt, now);
  if (phrase === null || deadlineAt === null) return null;

  const created = new Date(createdAt).getTime();
  const deadline = new Date(deadlineAt).getTime();
  const nowMs = now.getTime();
  const total = deadline - created;
  const elapsed = nowMs - created;
  const ratio = total > 0 ? Math.min(1, Math.max(0, elapsed / total)) : 1;
  const overdue = phrase.overdue;

  const state = overdue ? "overdue" : ratio >= 0.85 ? "critical" : ratio >= 0.6 ? "warning" : "ok";
  const fillColorClass =
    overdue || ratio >= 0.85 ? "bg-terracotta" : ratio >= 0.6 ? "bg-orange" : "bg-teal";
  const labelColorClass = overdue ? "text-terracotta" : "text-text-muted";

  return (
    <div
      className={[
        "deadline-bar @container flex items-center gap-2",
        overdue ? "deadline-bar--overdue" : "",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      data-state={state}
    >
      <div
        role="progressbar"
        aria-label={tr("Deadline")}
        aria-valuenow={Math.round(ratio * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext={phrase.label}
        className="border-border bg-surface relative hidden h-1.5 w-full overflow-hidden rounded-full border @min-[8rem]:block"
      >
        <div
          className={[
            "h-full rounded-full transition-[width] motion-reduce:transition-none",
            fillColorClass,
          ].join(" ")}
          style={{ width: `${Math.round(ratio * 100)}%` }}
        />
      </div>
      <span
        className={["shrink-0 text-xs whitespace-nowrap tabular-nums", labelColorClass].join(" ")}
      >
        {phrase.label}
      </span>
    </div>
  );
}
