import { beforeEach, describe, expect, it, vi } from "vitest";

const getAdminUser = vi.fn();
const createClient = vi.fn();
const createServiceClient = vi.fn();
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient }));
vi.mock("next/cache", () => ({ revalidatePath }));

const { archiveTask, listArchivedTasks, purgeArchiveNow, unarchiveTask } =
  await import("./archive");

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.com" };
const TASK = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";

type Result = { data: unknown; error: { message: string } | null };

/**
 * The same chainable stand-in `attachments.test.ts` uses: `results` is the queue every terminal
 * PostgREST call drains, and `calls` records what each builder method was handed.
 */
function mockDb() {
  const results: Result[] = [];
  const calls = {
    table: [] as string[],
    insert: [] as unknown[],
    update: [] as unknown[],
    eq: [] as unknown[],
    is: [] as unknown[],
    not: [] as unknown[],
    order: [] as unknown[],
    limit: [] as unknown[],
  };
  const next = (): Result => results.shift() ?? { data: null, error: null };

  const builder: Record<string, unknown> = {
    select: () => builder,
    insert: (values: unknown) => (calls.insert.push(values), builder),
    update: (values: unknown) => (calls.update.push(values), builder),
    eq: (column: string, value: unknown) => (calls.eq.push([column, value]), builder),
    is: (column: string, value: unknown) => (calls.is.push([column, value]), builder),
    not: (...args: unknown[]) => (calls.not.push(args), builder),
    order: (column: string) => (calls.order.push(column), builder),
    limit: (value: number) => (calls.limit.push(value), builder),
    maybeSingle: () => Promise.resolve(next()),
    then: (resolve: (value: Result) => unknown) => Promise.resolve(next()).then(resolve),
  };

  const from = vi.fn((table: string) => {
    calls.table.push(table);
    return builder;
  });

  createClient.mockResolvedValue({ from });
  return { results, calls, from };
}

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue(ADMIN);
});

/* -------------------------------------------------------------------------- */

describe("listArchivedTasks", () => {
  it("asks only for archived rows, newest archive first", async () => {
    const { results, calls } = mockDb();
    results.push({ data: [{ id: TASK, archived_at: "2026-09-10T00:00:00.000Z" }], error: null });

    const result = await listArchivedTasks();

    expect(result).toEqual({
      ok: true,
      tasks: [{ id: TASK, archived_at: "2026-09-10T00:00:00.000Z" }],
    });
    expect(calls.table).toEqual(["tasks"]);
    expect(calls.not).toContainEqual(["archived_at", "is", null]);
    expect(calls.order).toEqual(["archived_at"]);
    expect(calls.limit).toEqual([500]);
  });

  it("narrows to one project, and to the unfiled inbox for the sentinel", async () => {
    const { results, calls } = mockDb();
    results.push({ data: [], error: null });
    await listArchivedTasks({ projectId: PROJECT });
    expect(calls.eq).toContainEqual(["project_id", PROJECT]);

    const second = mockDb();
    second.results.push({ data: [], error: null });
    await listArchivedTasks({ projectId: "inbox" });
    expect(second.calls.is).toContainEqual(["project_id", null]);
  });

  it("rejects a project filter that is neither a uuid nor the inbox sentinel", async () => {
    mockDb();
    const result = await listArchivedTasks({ projectId: "../../etc" });
    expect(result).toMatchObject({ ok: false, error: { code: "validation_failed" } });
  });

  it("refuses a caller who is not the admin", async () => {
    getAdminUser.mockResolvedValue(null);
    mockDb();

    const result = await listArchivedTasks();

    expect(result).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    expect(createClient).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------------------- */

describe("archiveTask", () => {
  it("stamps archived_at on a done task and writes an 'archived' event", async () => {
    const { results, calls } = mockDb();
    results.push({ data: { id: TASK, status: "done", archived_at: null }, error: null });
    results.push({ data: [{ id: TASK }], error: null });
    results.push({ data: null, error: null });

    const result = await archiveTask(TASK);

    expect(result).toEqual({ ok: true });
    const [patch] = calls.update as [{ archived_at: string }];
    expect(typeof patch.archived_at).toBe("string");
    // Only a still-unarchived row is touched, so a double click cannot re-queue the files.
    expect(calls.is).toContainEqual(["archived_at", null]);
    expect(calls.insert).toEqual([
      { task_id: TASK, type: "archived", actor: "admin", payload: { via: "ui", manual: true } },
    ]);
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("archives a cancelled task too", async () => {
    const { results } = mockDb();
    results.push({ data: { id: TASK, status: "cancelled", archived_at: null }, error: null });
    results.push({ data: [{ id: TASK }], error: null });
    results.push({ data: null, error: null });

    expect(await archiveTask(TASK)).toEqual({ ok: true });
  });

  it("refuses open work — archiving is what deletes the files", async () => {
    const { results, calls } = mockDb();
    results.push({ data: { id: TASK, status: "in_progress", archived_at: null }, error: null });

    const result = await archiveTask(TASK);

    expect(result).toEqual({
      ok: false,
      error: {
        code: "validation_failed",
        message: "Só tarefas concluídas ou canceladas podem ser arquivadas.",
      },
    });
    expect(calls.update).toEqual([]);
  });

  it("is idempotent: an already archived task succeeds without a second event", async () => {
    const { results, calls } = mockDb();
    results.push({
      data: { id: TASK, status: "done", archived_at: "2026-09-10T00:00:00.000Z" },
      error: null,
    });

    expect(await archiveTask(TASK)).toEqual({ ok: true });
    expect(calls.update).toEqual([]);
    expect(calls.insert).toEqual([]);
  });

  it("losing the conditional update to a concurrent archive is success, not not_found", async () => {
    const { results, calls } = mockDb();
    results.push({ data: { id: TASK, status: "done", archived_at: null }, error: null });
    results.push({ data: [], error: null }); // another writer (tab / cron) archived it first

    expect(await archiveTask(TASK)).toEqual({ ok: true });
    expect(calls.insert).toEqual([]); // no duplicate event
  });

  it("reports a missing task", async () => {
    const { results } = mockDb();
    results.push({ data: null, error: null });

    expect(await archiveTask(TASK)).toEqual({
      ok: false,
      error: { code: "not_found", message: "Tarefa não encontrada." },
    });
  });

  it("rejects an id that is not a uuid", async () => {
    mockDb();
    expect(await archiveTask("nope")).toEqual({
      ok: false,
      error: { code: "validation_failed", message: "Tarefa inválida." },
    });
  });

  it("refuses a caller who is not the admin", async () => {
    getAdminUser.mockResolvedValue(null);
    mockDb();

    expect(await archiveTask(TASK)).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    expect(createClient).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------------------- */

describe("unarchiveTask", () => {
  it("clears archived_at and records the restore", async () => {
    const { results, calls } = mockDb();
    results.push({ data: [{ id: TASK }], error: null });
    results.push({ data: null, error: null });

    expect(await unarchiveTask(TASK)).toEqual({ ok: true });
    expect(calls.update).toEqual([{ archived_at: null }]);
    expect(calls.insert).toEqual([
      { task_id: TASK, type: "unarchived", actor: "admin", payload: { via: "ui", manual: true } },
    ]);
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("reports a task RLS hid or that no longer exists", async () => {
    const { results } = mockDb();
    results.push({ data: [], error: null });

    expect(await unarchiveTask(TASK)).toEqual({
      ok: false,
      error: { code: "not_found", message: "Tarefa não encontrada." },
    });
  });

  it("refuses a caller who is not the admin", async () => {
    getAdminUser.mockResolvedValue(null);
    mockDb();

    expect(await unarchiveTask(TASK)).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
  });
});

/* -------------------------------------------------------------------------- */

describe("purgeArchiveNow", () => {
  /** The queue drain is the cron route's code path; here it only has to be wired correctly. */
  function mockService(rows: readonly Record<string, unknown>[]) {
    const pending = [...rows];
    const updates: unknown[] = [];

    const queueBuilder: Record<string, unknown> = {
      select: () => queueBuilder,
      update: (values: unknown) => (updates.push(values), queueBuilder),
      is: () => queueBuilder,
      gt: () => queueBuilder,
      eq: () => queueBuilder,
      order: () => queueBuilder,
      limit: () => Promise.resolve({ data: pending.splice(0, pending.length), error: null }),
      then: (resolve: (value: Result) => unknown) =>
        Promise.resolve({ data: null, error: null }).then(resolve),
    };

    const attachmentBuilder: Record<string, unknown> = {
      delete: () => attachmentBuilder,
      eq: () => Promise.resolve({ data: null, error: null }),
    };

    const remove = vi.fn(async () => ({ data: [], error: null }));

    createServiceClient.mockReturnValue({
      from: (table: string) => (table === "archive_purge_queue" ? queueBuilder : attachmentBuilder),
      storage: { from: () => ({ remove }) },
    });

    return { remove, updates };
  }

  it("deletes both objects of a queued attachment and stamps the row", async () => {
    const { remove, updates } = mockService([
      {
        id: 1,
        attachment_id: "att-1",
        task_id: TASK,
        bucket_id: "task-media",
        storage_path: "tasks/t/att-1.webp",
        thumb_path: "tasks/t/att-1.thumb.webp",
        attempts: 0,
      },
    ]);

    const result = await purgeArchiveNow();

    expect(result).toEqual({ ok: true, purged: 1, failed: 0 });
    expect(remove).toHaveBeenCalledWith(["tasks/t/att-1.webp", "tasks/t/att-1.thumb.webp"]);
    expect(updates).toEqual([{ purged_at: expect.any(String), attempts: 1, last_error: null }]);
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("answers a failed drain in pt-PT and keeps the repository's raw text in the log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const queueBuilder: Record<string, unknown> = {
      select: () => queueBuilder,
      is: () => queueBuilder,
      gt: () => queueBuilder,
      order: () => queueBuilder,
      limit: () =>
        Promise.resolve({
          data: null,
          error: { message: "permission denied for table archive_purge_queue" },
        }),
    };
    createServiceClient.mockReturnValue({
      from: () => queueBuilder,
      storage: { from: () => ({}) },
    });

    const result = await purgeArchiveNow();

    expect(result).toEqual({
      ok: false,
      error: { code: "internal_error", message: "A purga falhou. Tenta novamente daqui a pouco." },
    });
    if (!result.ok) expect(result.error.message).not.toMatch(/torrelume|permission denied/);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("permission denied"));
    expect(revalidatePath).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it("refuses a caller who is not the admin before a service client exists", async () => {
    getAdminUser.mockResolvedValue(null);

    expect(await purgeArchiveNow()).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    expect(createServiceClient).not.toHaveBeenCalled();
  });
});
