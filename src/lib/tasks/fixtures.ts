/**
 * Sample `tasks` rows for the /dev/components gallery and for component/unit tests.
 * Deadlines are offset from the current time at import so the gallery always shows a live
 * mix of overdue/today/soon/later/none states.
 */
import type { TaskRow } from "./sort";

const NOW = Date.now();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let idCounter = 0;
function nextId(): string {
  idCounter += 1;
  return `00000000-0000-4000-8000-${idCounter.toString().padStart(12, "0")}`;
}

interface TaskFixtureInput {
  title: string;
  status: TaskRow["status"];
  priority: TaskRow["priority"];
  is_ai_blocker?: boolean;
  assignee_type?: TaskRow["assignee_type"];
  assignee_id?: string | null;
  deadline_at?: string | null;
  created_at?: string;
  project_id?: string | null;
  description_md?: string;
}

function makeTask(input: TaskFixtureInput): TaskRow {
  return {
    id: nextId(),
    project_id: input.project_id ?? null,
    parent_task_id: null,
    title: input.title,
    description_md: input.description_md ?? "",
    status: input.status,
    priority: input.priority,
    is_ai_blocker: input.is_ai_blocker ?? false,
    assignee_type: input.assignee_type ?? "unassigned",
    assignee_id: input.assignee_id ?? null,
    repo_id: null,
    created_by: null,
    edited_by: null,
    origin: "seed",
    source: "fixtures",
    external_ref: null,
    idempotency_key: null,
    deadline_at: input.deadline_at ?? null,
    started_at: null,
    completed_at: input.status === "done" ? new Date(NOW - DAY).toISOString() : null,
    sort_order: 0,
    metadata: {},
    result_md: null,
    archived_at: null,
    deleted_at: null,
    created_at: input.created_at ?? new Date(NOW - 5 * DAY).toISOString(),
    updated_at: new Date(NOW - HOUR).toISOString(),
  };
}

/**
 * Covers: every task_status, every task_priority, HITL true/false, every deadline state
 * (overdue/today/soon/later/none), and every assignee kind used by AssigneeChip
 * (human, ai, none/unassigned) — plus guest/admin extras for completeness.
 */
export const taskFixtures: TaskRow[] = [
  makeTask({
    title: "Aprovar orçamento do trimestre",
    status: "blocked",
    priority: "urgent",
    is_ai_blocker: true,
    assignee_type: "human",
    deadline_at: new Date(NOW - 6 * HOUR).toISOString(), // overdue
    created_at: new Date(NOW - 10 * DAY).toISOString(),
  }),
  makeTask({
    title: "Rever contrato do fornecedor",
    status: "review",
    priority: "urgent",
    is_ai_blocker: true,
    assignee_type: "ai",
    deadline_at: new Date(NOW + 3 * HOUR).toISOString(), // today
    created_at: new Date(NOW - 9 * DAY).toISOString(),
  }),
  makeTask({
    title: "Escrever briefing de lançamento",
    status: "in_progress",
    priority: "urgent",
    assignee_type: "ai",
    deadline_at: new Date(NOW + 2 * DAY).toISOString(), // soon
    created_at: new Date(NOW - 8 * DAY).toISOString(),
  }),
  makeTask({
    title: "Preparar demo para investidores",
    status: "todo",
    priority: "high",
    assignee_type: "human",
    deadline_at: new Date(NOW + 10 * DAY).toISOString(), // later
    created_at: new Date(NOW - 7 * DAY).toISOString(),
  }),
  makeTask({
    title: "Responder a pedido de suporte",
    status: "todo",
    priority: "high",
    assignee_type: "guest",
    deadline_at: new Date(NOW - 30 * HOUR).toISOString(), // overdue
    created_at: new Date(NOW - 6 * DAY).toISOString(),
  }),
  makeTask({
    title: "Configurar alerta de monitorização",
    status: "in_progress",
    priority: "medium",
    assignee_type: "ai",
    deadline_at: null, // none
    created_at: new Date(NOW - 5 * DAY).toISOString(),
  }),
  makeTask({
    title: "Atualizar documentação da API",
    status: "todo",
    priority: "medium",
    assignee_type: "unassigned",
    deadline_at: new Date(NOW + 20 * HOUR).toISOString(), // today/soon boundary
    created_at: new Date(NOW - 4 * DAY).toISOString(),
  }),
  makeTask({
    title: "Arquivar tarefas antigas",
    status: "cancelled",
    priority: "low",
    assignee_type: "admin",
    deadline_at: null,
    created_at: new Date(NOW - 20 * DAY).toISOString(),
  }),
  makeTask({
    title: "Rever paleta de cores do dashboard",
    status: "done",
    priority: "low",
    assignee_type: "human",
    deadline_at: new Date(NOW - 3 * DAY).toISOString(), // completed, deadline in the past
    created_at: new Date(NOW - 15 * DAY).toISOString(),
  }),
  makeTask({
    title: "Triar novos pedidos",
    status: "inbox",
    priority: "low",
    assignee_type: "unassigned",
    deadline_at: null,
    created_at: new Date(NOW - 1 * DAY).toISOString(),
  }),
];
