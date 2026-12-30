import { beforeEach, describe, expect, it, vi } from "vitest";

const getAdminUser = vi.fn();
const createClient = vi.fn();
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser, getPerson: getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("next/cache", () => ({ revalidatePath }));

const {
  acceptTaskText,
  bulkDeleteTasks,
  bulkRestoreTasks,
  bulkUpdateTasks,
  createSubtask,
  createTask,
  createTasks,
  deleteTask,
  restoreTask,
  setTaskStatus,
  updateProjectNotes,
  updateTask,
} = await import("./tasks");

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.com" };
const PROJECT = "11111111-1111-4111-8111-111111111111";
const TASK = "22222222-2222-4222-8222-222222222222";
const PARENT = "44444444-4444-4444-8444-444444444444";
const AGENT = "33333333-3333-4333-8333-333333333333";

type TableResult = { data: unknown; error: { message: string } | null };

/**
 * A chainable stand-in for `supabase.from(...)`, keyed by table: each table gets its own
 * terminal result and its own record of the statement that was built, because every action
 * here touches at least two tables (the row it writes plus `task_events`).
 */
function mockSupabase(results: Record<string, TableResult>) {
  const calls: Record<string, Record<string, unknown>> = {};
  const tables: string[] = [];

  const from = vi.fn((table: string) => {
    tables.push(table);
    const record = (calls[table] ??= {});
    const result: TableResult = results[table] ?? { data: null, error: null };

    const builder: Record<string, unknown> = {
      insert: (values: unknown) => ((record.insert = values), builder),
      update: (values: unknown) => ((record.update = values), builder),
      delete: () => ((record.delete = true), builder),
      eq: (column: string, value: unknown) => ((record.eq = [column, value]), builder),
      is: (column: string, value: unknown) => ((record.is = [column, value]), builder),
      not: (column: string, operator: string, value: unknown) => (
        (record.not = [column, operator, value]),
        builder
      ),
      // `createTasks` resolves every assignee in the batch with one `in (…)`.
      in: (column: string, values: unknown) => ((record.in = [column, values]), builder),
      // `restoreTask` reads the latest `deleted` event for the subtree it must restore.
      order: (column: string, options: unknown) => ((record.order = [column, options]), builder),
      limit: (count: number) => ((record.limit = count), builder),
      select: (columns?: string) => ((record.select = columns), builder),
      maybeSingle: () => Promise.resolve(result),
      then: (resolve: (value: TableResult) => unknown) => Promise.resolve(result).then(resolve),
    };

    return builder;
  });

  createClient.mockResolvedValue({ from });
  return { calls, from, tables };
}

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue(ADMIN);
});

describe("createTask", () => {
  it("inserts a todo task in a project and writes a 'created' event", async () => {
    const { calls } = mockSupabase({
      tasks: { data: { id: TASK }, error: null },
      task_events: { data: null, error: null },
    });

    await expect(
      createTask({ project_id: PROJECT, title: "  Rever contrato  ", priority: "high" }),
    ).resolves.toEqual({ ok: true, id: TASK });

    expect(calls.tasks?.insert).toMatchObject({
      project_id: PROJECT,
      parent_task_id: null,
      title: "Rever contrato",
      status: "todo",
      priority: "high",
      is_ai_blocker: false,
      origin: "ui",
      assignee_type: "unassigned",
      assignee_id: null,
    });
    expect(calls.task_events?.insert).toMatchObject({
      task_id: TASK,
      type: "created",
      actor: "admin",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("files a task without a project into the inbox status", async () => {
    const { calls } = mockSupabase({ tasks: { data: { id: TASK }, error: null } });

    await createTask({ title: "Triar pedido" });

    expect(calls.tasks?.insert).toMatchObject({ project_id: null, status: "inbox" });
  });

  it("refuses a subtask whose parent belongs to another project", async () => {
    const OTHER = "55555555-5555-4555-8555-555555555555";
    const { calls } = mockSupabase({
      tasks: { data: { id: PARENT, project_id: OTHER }, error: null },
    });

    const result = await createTask({ project_id: PROJECT, parent_task_id: PARENT, title: "Sub" });

    expect(result).toEqual({
      ok: false,
      error: {
        code: "validation_failed",
        message: "A subtarefa tem de pertencer ao mesmo projeto da tarefa principal.",
      },
    });
    expect(calls.tasks?.insert).toBeUndefined();
  });

  it("reports a missing parent as not_found", async () => {
    mockSupabase({ tasks: { data: null, error: null } });

    const result = await createTask({ project_id: PROJECT, parent_task_id: PARENT, title: "Sub" });

    expect(result).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("derives assignee_type from the agent kind instead of trusting the client", async () => {
    const { calls } = mockSupabase({
      agents: { data: [{ id: AGENT, kind: "ai" }], error: null },
      tasks: { data: { id: TASK }, error: null },
    });

    await createTask({ project_id: PROJECT, title: "Delegar", assignee_id: AGENT });

    expect(calls.tasks?.insert).toMatchObject({ assignee_type: "ai", assignee_id: AGENT });
  });

  it("reports an unknown agent as not_found", async () => {
    mockSupabase({ agents: { data: null, error: null } });

    const result = await createTask({ title: "Delegar", assignee_id: AGENT });

    expect(result).toEqual({
      ok: false,
      error: { code: "not_found", message: "Executor não encontrado." },
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("rejects an empty title and an out-of-range one", async () => {
    mockSupabase({ tasks: { data: { id: TASK }, error: null } });

    const empty = await createTask({ title: "   " });
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error.code).toBe("validation_failed");

    const long = await createTask({ title: "x".repeat(201) });
    expect(long.ok).toBe(false);

    const badDeadline = await createTask({ title: "ok", deadline_at: "2026-09-16 10:00" });
    expect(badDeadline.ok).toBe(false);

    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses an unauthenticated caller before touching the database", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await createTask({ title: "Rever contrato" });

    expect(result).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    expect(createClient).not.toHaveBeenCalled();
  });
});

describe("updateTask", () => {
  it("writes only the given columns and an 'update' event listing them", async () => {
    const { calls } = mockSupabase({
      tasks: { data: [{ id: TASK }], error: null },
      task_events: { data: null, error: null },
    });

    await expect(updateTask(TASK, { title: "Novo título", is_ai_blocker: true })).resolves.toEqual({
      ok: true,
    });

    expect(calls.tasks?.update).toEqual({ title: "Novo título", is_ai_blocker: true });
    expect(calls.tasks?.eq).toEqual(["id", TASK]);
    expect(calls.task_events?.insert).toMatchObject({ type: "update", actor: "admin" });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("clears the deadline when it is explicitly null", async () => {
    const { calls } = mockSupabase({ tasks: { data: [{ id: TASK }], error: null } });

    await updateTask(TASK, { deadline_at: null });

    expect(calls.tasks?.update).toEqual({ deadline_at: null });
  });

  it("rejects an empty patch and a malformed id", async () => {
    mockSupabase({ tasks: { data: [{ id: TASK }], error: null } });

    const empty = await updateTask(TASK, {});
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error.code).toBe("validation_failed");

    const badId = await updateTask("nope", { title: "x" });
    expect(badId.ok).toBe(false);

    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("reports a row RLS hid as not_found and a driver failure as internal_error", async () => {
    mockSupabase({ tasks: { data: [], error: null } });
    const hidden = await updateTask(TASK, { title: "x" });
    expect(hidden).toEqual({
      ok: false,
      error: { code: "not_found", message: "Tarefa não encontrada." },
    });

    mockSupabase({ tasks: { data: null, error: { message: "connection reset" } } });
    const broken = await updateTask(TASK, { title: "x" });
    expect(broken).toEqual({
      ok: false,
      error: {
        code: "internal_error",
        message: "A base de dados não aceitou a operação. Tenta novamente daqui a pouco.",
      },
    });
  });

  it("refuses an unauthenticated caller", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await updateTask(TASK, { title: "x" });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("unauthorized");
    expect(createClient).not.toHaveBeenCalled();
  });
});

describe("setTaskStatus", () => {
  it("updates the status and writes a 'status' event", async () => {
    const { calls } = mockSupabase({
      tasks: { data: [{ id: TASK }], error: null },
      task_events: { data: null, error: null },
    });

    await expect(setTaskStatus(TASK, "in_progress")).resolves.toEqual({ ok: true });

    expect(calls.tasks?.update).toEqual({ status: "in_progress" });
    expect(calls.task_events?.insert).toMatchObject({ type: "status", actor: "admin" });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("refuses 'inbox', which torrelume assigns itself", async () => {
    mockSupabase({ tasks: { data: [{ id: TASK }], error: null } });

    const result = await setTaskStatus(TASK, "inbox" as "todo");

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("validation_failed");
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses an unauthenticated caller", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await setTaskStatus(TASK, "done");

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("unauthorized");
  });
});

describe("deleteTask", () => {
  it("soft-deletes by id, records a 'deleted' event and revalidates", async () => {
    const { calls, from } = mockSupabase({
      tasks: { data: [{ id: TASK }], error: null },
      task_events: { data: null, error: null },
    });

    await expect(deleteTask(TASK)).resolves.toEqual({ ok: true });

    expect(from).toHaveBeenCalledWith("tasks");
    // An update to `deleted_at`, not a destructive delete.
    expect(calls.tasks?.update).toMatchObject({ deleted_at: expect.any(String) });
    expect(calls.tasks?.is).toEqual(["deleted_at", null]);
    expect(calls.task_events?.insert).toMatchObject({ task_id: TASK, type: "deleted" });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("rejects a malformed id and reports an unknown/already-gone task", async () => {
    mockSupabase({ tasks: { data: [], error: null } });

    const badId = await deleteTask("42");
    expect(badId.ok).toBe(false);
    if (!badId.ok) expect(badId.error.code).toBe("validation_failed");

    const gone = await deleteTask(TASK);
    expect(gone.ok).toBe(false);
    if (!gone.ok) expect(gone.error.code).toBe("not_found");
  });

  it("soft-deletes the whole subtree and records it on the event", async () => {
    const CHILD = "66666666-6666-4666-8666-666666666666";
    const { calls } = mockSupabase({
      // The mock resolves the same terminal per table: the descendant scan reads these rows
      // (a child of TASK), which also satisfies the parent delete's `select("id")`.
      tasks: { data: [{ id: CHILD, parent_task_id: TASK }], error: null },
      task_events: { data: null, error: null },
    });

    await expect(deleteTask(TASK)).resolves.toEqual({ ok: true });

    // One statement for the task and all below it, so the database takes all of them or none.
    expect(calls.tasks?.in).toEqual(["id", [TASK, CHILD]]);
    expect(calls.tasks?.update).toMatchObject({ deleted_at: expect.any(String) });
    expect(calls.task_events?.insert).toMatchObject({
      task_id: TASK,
      type: "deleted",
      payload: { via: "ui", children: [CHILD] },
    });
  });

  it("refuses an unauthenticated caller", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await deleteTask(TASK);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("unauthorized");
    expect(createClient).not.toHaveBeenCalled();
  });
});

describe("restoreTask", () => {
  it("clears deleted_at and records a 'restored' event", async () => {
    const { calls } = mockSupabase({
      tasks: { data: [{ id: TASK }], error: null },
      task_events: { data: null, error: null },
    });

    await expect(restoreTask(TASK)).resolves.toEqual({ ok: true });

    expect(calls.tasks?.update).toEqual({ deleted_at: null });
    expect(calls.task_events?.insert).toMatchObject({ task_id: TASK, type: "restored" });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("reports a task that is not deleted as not_found", async () => {
    mockSupabase({ tasks: { data: [], error: null } });

    const result = await restoreTask(TASK);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("not_found");
  });

  it("restores the subtree the parent's delete took down", async () => {
    const CHILD = "66666666-6666-4666-8666-666666666666";
    const { calls } = mockSupabase({
      tasks: { data: [{ id: TASK }], error: null },
      // The latest `deleted` event carries the subtree ids.
      task_events: { data: { payload: { children: [CHILD] } }, error: null },
    });

    await expect(restoreTask(TASK)).resolves.toEqual({ ok: true });

    expect(calls.task_events?.select).toBe("payload");
    expect(calls.task_events?.order).toEqual(["created_at", { ascending: false }]);
    expect(calls.task_events?.limit).toBe(1);
    expect(calls.tasks?.in).toEqual(["id", [TASK, CHILD]]);
    expect(calls.task_events?.insert).toMatchObject({ task_id: TASK, type: "restored" });
  });
});

describe("createSubtask", () => {
  it("inherits the parent's project and links the parent", async () => {
    const { calls } = mockSupabase({
      tasks: { data: { id: PARENT, project_id: PROJECT }, error: null },
      task_events: { data: null, error: null },
    });

    const result = await createSubtask(PARENT, { title: "Passo 1" });

    expect(result.ok).toBe(true);
    expect(calls.tasks?.insert).toMatchObject({
      project_id: PROJECT,
      parent_task_id: PARENT,
      title: "Passo 1",
      status: "todo",
    });
  });

  it("reports a missing parent as not_found", async () => {
    mockSupabase({ tasks: { data: null, error: null } });

    const result = await createSubtask(PARENT, { title: "Passo 1" });

    expect(result).toEqual({
      ok: false,
      error: { code: "not_found", message: "Tarefa-mãe não encontrada." },
    });
  });

  it("rejects an invalid parent id and an empty title", async () => {
    mockSupabase({ tasks: { data: { id: PARENT, project_id: PROJECT }, error: null } });

    const badParent = await createSubtask("nope", { title: "Passo 1" });
    expect(badParent.ok).toBe(false);
    if (!badParent.ok) expect(badParent.error.code).toBe("validation_failed");

    const badTitle = await createSubtask(PARENT, { title: "" });
    expect(badTitle.ok).toBe(false);
  });

  it("refuses an unauthenticated caller", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await createSubtask(PARENT, { title: "Passo 1" });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("unauthorized");
    expect(createClient).not.toHaveBeenCalled();
  });
});

describe("updateProjectNotes", () => {
  it("writes context and goals markdown", async () => {
    const { calls, from } = mockSupabase({ projects: { data: [{ id: PROJECT }], error: null } });

    await expect(
      updateProjectNotes(PROJECT, { context_md: "# Contexto", goals_md: "- Meta" }),
    ).resolves.toEqual({ ok: true });

    expect(from).toHaveBeenCalledWith("projects");
    expect(calls.projects?.update).toEqual({ context_md: "# Contexto", goals_md: "- Meta" });
    expect(calls.projects?.eq).toEqual(["id", PROJECT]);
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("rejects an empty patch, a bad id and oversized markdown", async () => {
    mockSupabase({ projects: { data: [{ id: PROJECT }], error: null } });

    const empty = await updateProjectNotes(PROJECT, {});
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error.code).toBe("validation_failed");

    const badId = await updateProjectNotes("nope", { context_md: "x" });
    expect(badId.ok).toBe(false);

    const huge = await updateProjectNotes(PROJECT, { goals_md: "x".repeat(20_001) });
    expect(huge.ok).toBe(false);

    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("reports a project RLS hid as not_found", async () => {
    mockSupabase({ projects: { data: [], error: null } });

    const result = await updateProjectNotes(PROJECT, { context_md: "x" });

    expect(result).toEqual({
      ok: false,
      error: { code: "not_found", message: "Projeto não encontrado." },
    });
  });

  it("refuses an unauthenticated caller", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await updateProjectNotes(PROJECT, { context_md: "x" });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("unauthorized");
    expect(createClient).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------------------- */
/* Batch create                                                               */
/* -------------------------------------------------------------------------- */

describe("createTasks", () => {
  it("inserts every task in one statement and one 'created' event each", async () => {
    const { calls, tables } = mockSupabase({
      tasks: { data: [{ id: TASK }, { id: PARENT }], error: null },
      task_events: { data: null, error: null },
    });

    const result = await createTasks(PROJECT, [
      { title: "  Rever contrato  ", priority: "urgent" },
      { title: "Marcar reunião", is_ai_blocker: true },
    ]);

    expect(result).toEqual({ ok: true, ids: [TASK, PARENT] });
    // One `tasks` statement, one `task_events` statement — not two of each.
    expect(tables.filter((table) => table === "tasks")).toHaveLength(1);
    expect(tables.filter((table) => table === "task_events")).toHaveLength(1);

    const inserted = calls.tasks?.insert as Record<string, unknown>[];
    expect(inserted).toHaveLength(2);
    expect(inserted[0]).toMatchObject({
      project_id: PROJECT,
      parent_task_id: null,
      title: "Rever contrato",
      status: "todo",
      priority: "urgent",
      origin: "ui",
      assignee_type: "unassigned",
      sort_order: 0,
    });
    // The order the lines were written in survives as `sort_order`.
    expect(inserted[1]).toMatchObject({
      title: "Marcar reunião",
      is_ai_blocker: true,
      sort_order: 1,
    });

    const events = calls.task_events?.insert as Record<string, unknown>[];
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ task_id: TASK, type: "created", actor: "admin" });
    expect(events[1]).toMatchObject({ task_id: PARENT, type: "created" });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("resolves every assignee kind with a single agents query", async () => {
    const { calls } = mockSupabase({
      agents: { data: [{ id: AGENT, kind: "ai" }], error: null },
      tasks: { data: [{ id: TASK }, { id: PARENT }], error: null },
    });

    await createTasks(PROJECT, [
      { title: "Delegar A", assignee_id: AGENT },
      { title: "Delegar B", assignee_id: AGENT },
    ]);

    expect(calls.agents?.in).toEqual(["id", [AGENT]]);
    const inserted = calls.tasks?.insert as Record<string, unknown>[];
    expect(inserted[0]).toMatchObject({ assignee_type: "ai", assignee_id: AGENT });
    expect(inserted[1]).toMatchObject({ assignee_type: "ai", assignee_id: AGENT });
  });

  it("fails the whole batch when an assignee does not exist", async () => {
    mockSupabase({ agents: { data: [], error: null } });

    const result = await createTasks(PROJECT, [{ title: "Delegar", assignee_id: AGENT }]);

    expect(result).toEqual({
      ok: false,
      error: { code: "not_found", message: "Executor não encontrado." },
    });
  });

  it("files a batch without a project into the inbox status", async () => {
    const { calls } = mockSupabase({ tasks: { data: [{ id: TASK }], error: null } });

    await createTasks(null, [{ title: "Triar" }]);

    const inserted = calls.tasks?.insert as Record<string, unknown>[];
    expect(inserted[0]).toMatchObject({ project_id: null, status: "inbox" });
  });

  it("rejects an empty batch, an over-long title and more than a hundred items", async () => {
    mockSupabase({ tasks: { data: [{ id: TASK }], error: null } });

    await expect(createTasks(PROJECT, [])).resolves.toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
    await expect(createTasks(PROJECT, [{ title: "x".repeat(201) }])).resolves.toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
    await expect(
      createTasks(
        PROJECT,
        Array.from({ length: 101 }, (_, index) => ({ title: `t${index}` })),
      ),
    ).resolves.toMatchObject({ ok: false, error: { code: "validation_failed" } });
  });

  it("refuses an unauthenticated caller before touching the database", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await createTasks(PROJECT, [{ title: "Uma" }]);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("unauthorized");
    expect(createClient).not.toHaveBeenCalled();
  });
});

describe("bulkUpdateTasks", () => {
  it("updates the selection and writes one bulk event per row", async () => {
    const { calls, from } = mockSupabase({
      tasks: { data: [{ id: TASK }, { id: PARENT }], error: null },
      task_events: { data: null, error: null },
    });

    await expect(bulkUpdateTasks([TASK, PARENT], { status: "done" })).resolves.toEqual({
      ok: true,
    });

    expect(from).toHaveBeenCalledWith("tasks");
    expect(calls.tasks?.update).toEqual({ status: "done" });
    expect(calls.tasks?.in).toEqual(["id", [TASK, PARENT]]);
    expect(calls.task_events?.insert).toHaveLength(2);
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("rejects an empty selection before touching the database", async () => {
    mockSupabase({});

    const result = await bulkUpdateTasks([], { status: "done" });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("validation_failed");
    expect(createClient).not.toHaveBeenCalled();
  });
});

describe("bulkDeleteTasks / bulkRestoreTasks", () => {
  it("soft-deletes the selection and returns the ids for undo", async () => {
    const { calls } = mockSupabase({
      tasks: { data: [{ id: TASK }], error: null },
      task_events: { data: null, error: null },
    });

    const result = await bulkDeleteTasks([TASK]);

    expect(result).toEqual({ ok: true, ids: [TASK] });
    expect(calls.tasks?.update).toMatchObject({ deleted_at: expect.any(String) });
  });

  it("restores and clears deleted_at", async () => {
    const { calls } = mockSupabase({
      tasks: { data: [{ id: TASK }], error: null },
      task_events: { data: null, error: null },
    });

    await expect(bulkRestoreTasks([TASK])).resolves.toEqual({ ok: true });
    expect(calls.tasks?.update).toEqual({ deleted_at: null });
  });
});

/** Each statement on `tasks` answers in turn, so a read and the write after it can differ. */
function mockInTurn(
  answers: { data: unknown; error: { message: string; code?: string } | null }[],
) {
  const mock = mockSupabase({});
  const updates: unknown[] = [];
  mock.from.mockImplementation(() => {
    const builder: Record<string, unknown> = {};
    for (const method of ["select", "in", "is", "not", "eq", "order", "limit"]) {
      builder[method] = () => builder;
    }
    builder.update = (values: unknown) => (updates.push(values), builder);
    builder.insert = () => builder;
    const next = () => Promise.resolve(answers.shift() ?? { data: null, error: null });
    builder.maybeSingle = next;
    builder.then = (resolve: (value: unknown) => unknown) => next().then(resolve);
    return builder;
  });
  return updates;
}

describe("a branch that the database refuses, or that is not there", () => {
  const held = { data: null, error: { code: "42501", message: "agent_holds_task: working" } };
  const none = { data: [], error: null };
  const found = { data: [{ id: TASK }], error: null };

  beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));

  it.each([
    ["deleteTask", () => deleteTask(TASK), [none, held]],
    ["bulkDeleteTasks", () => bulkDeleteTasks([TASK]), [none, held]],
    ["bulkRestoreTasks", () => bulkRestoreTasks([TASK]), [held]],
    ["restoreTask", () => restoreTask(TASK), [none, { data: { id: TASK }, error: null }, held]],
  ])("%s says that nothing was changed", async (_name, act, answers) => {
    const updates = mockInTurn([...answers]);
    expect(await act()).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("Nada foi alterado") },
    });
    expect(updates).toHaveLength(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("deletes nothing when the subtasks cannot be read, or are too many for one statement", async () => {
    let updates = mockInTurn([{ data: null, error: { message: "timeout" } }]);
    expect((await deleteTask(TASK)).ok).toBe(false);
    expect(updates).toEqual([]);

    const many = Array.from({ length: 200 }, (_, i) => ({
      id: `child-${i}`,
      parent_task_id: TASK,
    }));
    getAdminUser.mockResolvedValue({ ...ADMIN, role: "member" });
    updates = mockInTurn([{ data: many, error: null }]);
    expect(await bulkDeleteTasks([TASK])).toMatchObject({ error: { code: "validation_failed" } });
    expect(updates).toEqual([]);

    // The owner is refused nothing, so a large branch may take more than one statement.
    getAdminUser.mockResolvedValue(ADMIN);
    updates = mockInTurn([{ data: many, error: null }, none, found, found]);
    expect(await deleteTask(TASK)).toEqual({ ok: true });
    expect(updates).toHaveLength(2);
  });

  it("brings back as many as a delete of the owner took, in more than one statement", async () => {
    const ids = Array.from(
      { length: 250 },
      (_, i) => `99999999-9999-4999-8999-${String(i).padStart(12, "0")}`,
    );
    const updates = mockInTurn([found, found]);
    expect(await bulkRestoreTasks(ids)).toEqual({ ok: true });
    expect(updates).toHaveLength(2);
    getAdminUser.mockResolvedValue({ ...ADMIN, role: "member" });
    expect((await bulkRestoreTasks(ids)).ok).toBe(false);
  });

  it("is not a success for another person when no row was changed", async () => {
    for (const act of [
      () => bulkUpdateTasks([TASK], { status: "done" }),
      () => bulkRestoreTasks([TASK]),
      () => bulkDeleteTasks([TASK]),
    ]) {
      mockInTurn([none, none]);
      expect((await act()).ok).toBe(true); // the owner clicks "Undo" twice
      getAdminUser.mockResolvedValue({ ...ADMIN, role: "member" });
      mockInTurn([none, none]);
      expect(await act()).toMatchObject({ ok: false, error: { code: "not_found" } });
      getAdminUser.mockResolvedValue(ADMIN);
    }
  });
});

describe("acceptTaskText", () => {
  const SEEN = "2026-12-27T10:00:00.123456+00:00";

  it("takes the mark off the text the owner has on the screen, and nothing else", async () => {
    const { calls, from } = mockSupabase({ tasks: { data: [{ id: TASK }], error: null } });
    const equal: unknown[] = [];
    const build = from.getMockImplementation()!;
    from.mockImplementation((table: string) => {
      const builder = build(table);
      const eq = builder.eq as (column: string, value: unknown) => unknown;
      builder.eq = (column: string, value: unknown) => (
        equal.push([column, value]),
        eq(column, value)
      );
      return builder;
    });
    expect(await acceptTaskText(TASK, SEEN)).toEqual({ ok: true });
    expect(calls.tasks?.update).toEqual({ edited_by: null });
    expect(equal).toEqual([
      ["id", TASK],
      ["updated_at", SEEN],
    ]);
  });

  it("refuses when the task changed since, and anybody but the owner", async () => {
    mockSupabase({ tasks: { data: [], error: null } });
    expect(await acceptTaskText(TASK, SEEN)).toMatchObject({ error: { code: "not_found" } });
    getAdminUser.mockResolvedValue(null);
    expect(await acceptTaskText(TASK, SEEN)).toMatchObject({ error: { code: "unauthorized" } });
  });
});
