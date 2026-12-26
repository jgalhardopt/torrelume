/**
 * pt-PT copy for task fields — docs/03-DESIGN-SYSTEM.md §6 ("UI strings in Portuguese (pt-PT)
 * with technical vocabulary"). The HITL badge keeps the app's own word "HITL" (docs/03 §4); its
 * agent-side variant reads "Agente bloqueado" (ADR-0022, pt-PT words).
 */
import { tr } from "@/i18n/work";
import type { TaskRow } from "./sort";

export const PRIORITY_LABEL: Record<TaskRow["priority"], string> = {
  urgent: tr("Urgent"),
  high: tr("High"),
  medium: tr("Medium"),
  low: tr("Low"),
};

export const STATUS_LABEL: Record<TaskRow["status"], string> = {
  inbox: tr("To triage"),
  todo: tr("To do"),
  in_progress: tr("In progress"),
  blocked: tr("Blocked"),
  review: tr("In review"),
  done: tr("Done"),
  cancelled: tr("Canceled"),
};

// `ASSIGNEE_LABEL` ("Admin", "AI", "Humano") is gone: who a task is assigned
// to is written with `ASSIGNEE_TYPE_LABEL` from `@/lib/format` (owner, Agente, Pessoa…). It is
// not re-exported from here because `@/lib/format/labels` imports this file (a cycle).
