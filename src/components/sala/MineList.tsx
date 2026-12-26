"use client";

/**
 * The rows of "Para mim": the owner's open tasks, overdue first, each with its deadline and
 * the round tick that completes it (round = complete, trailing the row).
 *
 * The tick is the list's: `CompleteToggle` on `setTaskStatus(id, "done")`, a Teal "Tarefa
 * concluída." toast with "Anular". Like the project panel this block owns the write so
 * the tick paints at once (`useOptimistic`); the action's own revalidation hands back the page
 * without the row, and Realtime (`SalaLive`) covers a tick made anywhere else.
 */
import { tr } from "@/i18n/pages";
import Link from "next/link";
import { useMemo, useOptimistic, useState, useTransition } from "react";

import { setTaskStatus } from "@/actions/tasks";
import { useToast } from "@/components/shell/Toaster";
import { CompleteToggle } from "@/components/tasks/CompleteToggle";
import { BUTTON_QUIET, MetaText, cx } from "@/components/ui";
import { formatDateTime, formatDeadline } from "@/lib/format";
import { MINE_VISIBLE, taskHref, type DeadlineBucket, type MineItem } from "@/lib/sala/model";
import { safeAction } from "@/lib/safe-action";
import { undoStatus } from "@/lib/tasks/undo-status";

import { ROW_LINK } from "./Block";

/** Overdue is urgency, due today is "soon", anything later stays quiet. */
const DEADLINE_TONE: Readonly<Record<DeadlineBucket, string>> = {
  overdue: "text-terracotta",
  today: "text-orange",
  later: "text-text-muted",
  none: "text-text-muted",
};

function markDone(items: readonly MineItem[], taskId: string): readonly MineItem[] {
  return items.map((item) =>
    item.task.id === taskId ? { ...item, task: { ...item.task, status: "done" } } : item,
  );
}

function MineRow({
  item,
  now,
  onComplete,
}: {
  readonly item: MineItem;
  readonly now: Date;
  readonly onComplete: (item: MineItem) => void;
}) {
  const { task } = item;
  const done = task.status === "done";
  const deadline = formatDeadline(task.deadline_at, now);

  return (
    <li
      data-testid="sala-mine-row"
      data-bucket={item.bucket}
      data-done={done ? "true" : undefined}
      className="flex items-center gap-1 pr-3"
    >
      <Link
        href={taskHref(task)}
        className={cx(ROW_LINK, "flex min-h-11 min-w-0 flex-1 items-center gap-3 py-2 pl-4")}
      >
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span
            className={cx(
              "text-data line-clamp-2",
              done ? "text-text-muted line-through" : "text-text",
            )}
          >
            {task.title}
          </span>{" "}
          {/* One link, so its name is its text: "Pagar a luz em Obra atrasada 3 h". */}
          {item.projectName === null ? null : (
            <MetaText size="xs">
              {tr("in {projectName}", { projectName: item.projectName })}
            </MetaText>
          )}
        </span>{" "}
        {deadline === null ? null : (
          <time
            dateTime={task.deadline_at ?? undefined}
            title={formatDateTime(task.deadline_at)}
            className={cx("shrink-0 text-xs whitespace-nowrap", DEADLINE_TONE[item.bucket])}
          >
            {deadline.label}
          </time>
        )}
      </Link>
      {/* As in the list: the label around the painted circle is the hit area, 32 px
          with a mouse and 44 px under a finger (`touch-hit`). */}
      <label className="touch-hit inline-flex size-8 shrink-0 cursor-pointer items-center justify-center">
        <CompleteToggle task={task} testId="sala-complete" onToggle={() => onComplete(item)} />
      </label>
    </li>
  );
}

export function MineList({
  items,
  now,
}: {
  readonly items: readonly MineItem[];
  readonly now: string;
}) {
  const toast = useToast();
  const [, startTransition] = useTransition();
  const [expanded, setExpanded] = useState(false);
  const [rows, paintDone] = useOptimistic(items, markDone);
  const nowDate = useMemo(() => new Date(now), [now]);

  function complete(item: MineItem): void {
    // A second click while the first write is in flight changes nothing.
    if (item.task.status === "done") return;
    const { id } = item.task;
    const previous = item.task.status;

    startTransition(async () => {
      paintDone(id);
      const result = await safeAction(() => setTaskStatus(id, "done"));
      if (!result.ok) {
        toast.error(result.error.message);
        return;
      }
      toast.success(tr("Task completed."), {
        label: tr("Undo"),
        onClick: () => {
          void safeAction(() => setTaskStatus(id, undoStatus(previous))).then((undo) => {
            if (!undo.ok) toast.error(undo.error.message);
          });
        },
      });
    });
  }

  const hidden = rows.length - MINE_VISIBLE;
  const visible = expanded || hidden <= 0 ? rows : rows.slice(0, MINE_VISIBLE);

  return (
    <>
      <ul className="divide-border divide-y" data-testid="sala-mine-list">
        {visible.map((item) => (
          <MineRow key={item.task.id} item={item} now={nowDate} onComplete={complete} />
        ))}
      </ul>
      {hidden > 0 ? (
        <div className="border-border border-t px-2 py-1.5">
          <button
            type="button"
            data-testid="sala-mine-more"
            aria-expanded={expanded}
            className={cx(BUTTON_QUIET, "w-full")}
            onClick={() => setExpanded((open) => !open)}
          >
            {expanded ? tr("Show less") : tr("Show {hidden} more", { hidden })}
          </button>
        </div>
      ) : null}
    </>
  );
}
