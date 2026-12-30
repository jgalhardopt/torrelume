import { tr } from "@/i18n/work";
import { cx } from "@/components/ui";
import { useViewer } from "@/components/people/viewer-context";
import {
  CREATOR_KIND_LABEL,
  taskCreator,
  type CreatorFacts,
  type TaskCreatorKind,
} from "@/lib/tasks/creator";

/**
 * "from the owner" / "from builder-1" / "from Atlas": who created the task (`origin` + `source`,
 * `src/lib/tasks/creator.ts`).
 *
 * Plain text, not a pill: the same shape as the kit's `MetaText`
 * (13 px, muted, one line, truncated), written out here so the row keeps its `data-testid`.
 * Every creator is muted. Agents and Atlas used to read in orange, but who
 * *created* a task is not an agent at work; orange stays for the AI-working state itself
 * (the ring, `AiStateChip`). The master list's creator column was already muted.
 *
 * The label comes from task data (an agent slug, an ingest key name) and is rendered as text only.
 */
const TONE: Record<TaskCreatorKind, string> = {
  owner: "text-text-muted",
  person: "text-text-muted",
  agent: "text-text-muted",
  atlas: "text-text-muted",
  guest: "text-text-muted",
  integration: "text-text-muted",
  system: "text-text-muted",
};

export interface CreatorChipProps {
  task: CreatorFacts;
  /** `xs` (12 px) in a dense row; the 13 px data size otherwise. */
  size?: "data" | "xs";
  className?: string;
}

export function CreatorChip({ task, size = "data", className }: CreatorChipProps) {
  const creator = taskCreator(task, useViewer().names);
  const sentence =
    creator.kind === "agent"
      ? tr("Created by agent {label}", { label: creator.label })
      : creator.kind === "integration"
        ? tr("Created by integration {label}", { label: creator.label })
        : tr("Created by {value}", {
            value:
              creator.kind === "owner" || creator.kind === "person" || creator.kind === "atlas"
                ? creator.label
                : CREATOR_KIND_LABEL[creator.kind],
          });

  return (
    <span
      data-testid="task-creator"
      data-creator={creator.kind}
      title={sentence}
      className={cx(
        "inline-flex max-w-[14rem] min-w-0 items-baseline gap-1 whitespace-nowrap",
        size === "xs" ? "text-xs" : "text-data",
        TONE[creator.kind],
        className,
      )}
    >
      <span aria-hidden="true" className="text-text-muted shrink-0">
        {tr("by")}
      </span>
      <span aria-hidden="true" className="min-w-0 truncate">
        {creator.label}
      </span>
      <span className="sr-only">{sentence}</span>
    </span>
  );
}
