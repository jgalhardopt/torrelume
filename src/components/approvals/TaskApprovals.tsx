"use client";

/**
 * The pending decision of a task, decided where the task is open (the project's panel, the triage
 * drawer). It asks for the requests itself, so the lists do not carry approvals for every row, and
 * renders nothing when there is none.
 */
import { tr } from "@/i18n/work";
import { useEffect, useState } from "react";

import { listTaskApprovals, type ApprovalRequest } from "@/actions/approvals";
import { SectionLabel } from "@/components/ui";
import { safeAction } from "@/lib/safe-action";
import { ApprovalContext } from "./ApprovalContext";
import { ApprovalDecision } from "./ApprovalDecision";

export interface TaskApprovalsProps {
  readonly taskId: string;
  /** The request's context, where the surface does not already show the task's description. */
  readonly context?: string;
  readonly className?: string;
}

export function TaskApprovals({ taskId, context = "", className }: TaskApprovalsProps) {
  const [approvals, setApprovals] = useState<readonly ApprovalRequest[]>([]);

  useEffect(() => {
    let live = true;
    void safeAction(() => listTaskApprovals(taskId)).then((result) => {
      if (live && result.ok) setApprovals(result.approvals);
    });
    return () => {
      live = false;
    };
  }, [taskId]);

  if (approvals.length === 0) return null;

  return (
    <section className={className} data-testid="task-approvals" aria-label={tr("Decision needed")}>
      <SectionLabel as="h4">{tr("Decision needed")}</SectionLabel>
      <ul className="space-y-4">
        {approvals.map((approval) => (
          <li key={approval.id} className="space-y-2">
            <p className="text-text text-sm">{approval.question}</p>
            <ApprovalContext source={context} />
            <ApprovalDecision
              approval={approval}
              onDecided={(id) =>
                setApprovals((current) => current.filter((item) => item.id !== id))
              }
            />
          </li>
        ))}
      </ul>
    </section>
  );
}
