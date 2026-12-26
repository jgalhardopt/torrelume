import { tr } from "@/i18n/work";
import { MetaText } from "@/components/ui";
import { ASSIGNEE_TYPE_LABEL } from "@/lib/format";
import type { TaskRow } from "@/lib/tasks/sort";

/**
 * Who does the task, as plain muted text, not a pill: "para builder-1",
 * "for the owner". The name wins when there is one; otherwise the kind (`ASSIGNEE_TYPE_LABEL`:
 * the owner, Agente, Pessoa, Convidado, Sem atribuição). An agent keeps its orange text (docs/03 §4:
 * orange is AI at work). The name is shown in `title` too, since the text truncates.
 */
export interface AssigneeChipProps {
  assigneeType: TaskRow["assignee_type"];
  name?: string | null;
  /** `xs` (12 px) in a dense row; the 13 px data size otherwise. */
  size?: "data" | "xs";
  className?: string;
}

export function AssigneeChip({ assigneeType, name, size = "data", className }: AssigneeChipProps) {
  const label =
    name !== null && name !== undefined && name.length > 0
      ? name
      : ASSIGNEE_TYPE_LABEL[assigneeType];

  return (
    <MetaText
      label={tr("for")}
      size={size}
      title={tr("Assignee: {label}", { label })}
      className={["min-w-0", className].filter(Boolean).join(" ")}
    >
      <span
        data-testid="task-assignee"
        className={assigneeType === "ai" ? "text-orange" : undefined}
      >
        {label}
      </span>
    </MetaText>
  );
}
