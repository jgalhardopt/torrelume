import { tr } from "@/i18n/work";
import type { CSSProperties } from "react";
import { PRIORITY_LABEL } from "@/lib/tasks/labels";
import type { TaskRow } from "@/lib/tasks/sort";

/**
 * docs/03-DESIGN-SYSTEM.md §2 — priority → pulse period / glow colour. The "urgent / HITL" row
 * shares one pulse class; callers that need the HITL-forces-urgent rule pass `priority="urgent"`
 * explicitly (see TaskItem) rather than this component reaching into `is_ai_blocker` itself.
 */
const PULSE_CLASS: Record<TaskRow["priority"], string> = {
  urgent: "pulse-urgent",
  high: "pulse-high",
  medium: "pulse-medium",
  low: "pulse-low",
};

const FILL_CLASS: Record<TaskRow["priority"], string> = {
  urgent: "",
  high: "bg-terracotta/60",
  medium: "bg-teal-dim",
  low: "bg-teal/40",
};

const FILL_STYLE: Partial<Record<TaskRow["priority"], CSSProperties>> = {
  urgent: { background: "var(--gradient-heat)" },
};

export interface PriorityDotProps {
  priority: TaskRow["priority"];
  className?: string;
}

export function PriorityDot({ priority, className }: PriorityDotProps) {
  return (
    <span
      role="img"
      aria-label={tr("Priority: {value}", { value: PRIORITY_LABEL[priority] })}
      data-priority={priority}
      className={[
        "inline-block size-2.5 shrink-0 rounded-full",
        PULSE_CLASS[priority],
        FILL_CLASS[priority],
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      style={FILL_STYLE[priority]}
    />
  );
}
