import { beforeEach, describe, expect, it, vi } from "vitest";

const getAdminUser = vi.fn();
const createClient = vi.fn();
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser, getPerson: getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("next/cache", () => ({ revalidatePath }));

const {
  archiveProject,
  createEdge,
  createProject,
  deleteEdge,
  fileTaskIntoProject,
  renameProject,
  unarchiveProject,
  updateEdge,
  updateProjectNodeStyle,
  updateProjectPosition,
} = await import("./projects");

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.com" };
const PROJECT_A = "11111111-1111-4111-8111-111111111111";
const PROJECT_B = "22222222-2222-4222-8222-222222222222";
const TASK_A = "44444444-4444-4444-8444-444444444444";
const EDGE_ID = "33333333-3333-4333-8333-333333333333";

// `code` carries the Postgres SQLSTATE PostgREST surfaces — 23505 for a unique violation.
type Result = { data: unknown; error: { message: string; code?: string } | null };

/**
 * A chainable stand-in for `supabase.from(...)`: every builder method returns `this`, and the
 * terminal awaited/`maybeSingle()` value is whatever the test supplied. `calls` records the
 * shape of the statement so the assertions can check the column mapping.
 */
function mockSupabase(result: Result) {
  const calls: Record<string, unknown> = {};
  const builder: Record<string, unknown> = {
    update: (values: unknown) => ((calls.update = values), builder),
    insert: (values: unknown) => ((calls.insert = values), builder),
    delete: () => ((calls.delete = true), builder),
    eq: (column: string, value: unknown) => ((calls.eq = [column, value]), builder),
    is: (column: string, value: unknown) => ((calls.is = [column, value]), builder),
    select: () => builder,
    maybeSingle: () => Promise.resolve(result),
    then: (resolve: (value: Result) => unknown) => Promise.resolve(result).then(resolve),
  };

  const from = vi.fn((table: string) => {
    calls.table = table;
    return builder;
  });

  createClient.mockResolvedValue({ from });
  return { calls, from };
}

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue(ADMIN);
});

describe("updateProjectPosition", () => {
  it("writes both coordinates and revalidates the canvas", async () => {
    const { calls, from } = mockSupabase({ data: [{ id: PROJECT_A }], error: null });

    await expect(updateProjectPosition(PROJECT_A, { x: 120.5, y: -40 })).resolves.toEqual({
      ok: true,
    });

    expect(from).toHaveBeenCalledWith("projects");
    expect(calls.update).toEqual({ position_x: 120.5, position_y: -40 });
    expect(calls.eq).toEqual(["id", PROJECT_A]);
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("refuses an unauthenticated caller before touching the database", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await updateProjectPosition(PROJECT_A, { x: 1, y: 2 });

    expect(result).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    expect(createClient).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("rejects a non-uuid id and a non-finite coordinate", async () => {
    mockSupabase({ data: [], error: null });

    const badId = await updateProjectPosition("not-a-uuid", { x: 1, y: 2 });
    expect(badId.ok).toBe(false);
    if (!badId.ok) expect(badId.error.code).toBe("validation_failed");

    const badCoord = await updateProjectPosition(PROJECT_A, { x: Number.POSITIVE_INFINITY, y: 0 });
    expect(badCoord.ok).toBe(false);

    const tooFar = await updateProjectPosition(PROJECT_A, { x: 9e12, y: 0 });
    expect(tooFar.ok).toBe(false);

    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("reports a row that RLS hid as not_found", async () => {
    mockSupabase({ data: [], error: null });

    const result = await updateProjectPosition(PROJECT_A, { x: 1, y: 2 });

    expect(result).toEqual({
      ok: false,
      error: { code: "not_found", message: "Projeto não encontrado." },
    });
  });

  it("passes a database failure through as internal_error", async () => {
    mockSupabase({ data: null, error: { message: "connection reset" } });

    const result = await updateProjectPosition(PROJECT_A, { x: 1, y: 2 });

    expect(result).toEqual({
      ok: false,
      error: {
        code: "internal_error",
        message: "A base de dados não aceitou a operação. Tenta novamente daqui a pouco.",
      },
    });
  });
});

describe("createEdge", () => {
  it("inserts a relates_to edge by default and returns its id", async () => {
    const { calls, from } = mockSupabase({ data: { id: EDGE_ID }, error: null });

    await expect(createEdge(PROJECT_A, PROJECT_B)).resolves.toEqual({ ok: true, id: EDGE_ID });

    expect(from).toHaveBeenCalledWith("project_edges");
    expect(calls.insert).toEqual({
      source_id: PROJECT_A,
      target_id: PROJECT_B,
      kind: "relates_to",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("accepts an explicit edge kind", async () => {
    const { calls } = mockSupabase({ data: { id: EDGE_ID }, error: null });

    await createEdge(PROJECT_A, PROJECT_B, "depends_on");

    expect(calls.insert).toMatchObject({ kind: "depends_on" });
  });

  it("maps a duplicate wire to a sentence instead of a raw 23505", async () => {
    mockSupabase({
      data: null,
      error: { code: "23505", message: 'duplicate key value violates "project_edges_unique"' },
    });

    const result = await createEdge(PROJECT_A, PROJECT_B);

    expect(result).toEqual({
      ok: false,
      error: {
        code: "validation_failed",
        message: "Já existe uma ligação deste tipo entre estes projetos.",
      },
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses an unauthenticated caller", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await createEdge(PROJECT_A, PROJECT_B);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("unauthorized");
    expect(createClient).not.toHaveBeenCalled();
  });

  it("rejects a self-edge and a malformed id", async () => {
    mockSupabase({ data: null, error: null });

    const selfEdge = await createEdge(PROJECT_A, PROJECT_A);
    expect(selfEdge.ok).toBe(false);
    if (!selfEdge.ok) expect(selfEdge.error.code).toBe("validation_failed");

    const badId = await createEdge("nope", PROJECT_B);
    expect(badId.ok).toBe(false);

    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("deleteEdge", () => {
  it("deletes by id and revalidates", async () => {
    const { calls, from } = mockSupabase({ data: [{ id: EDGE_ID }], error: null });

    await expect(deleteEdge(EDGE_ID)).resolves.toEqual({ ok: true });

    expect(from).toHaveBeenCalledWith("project_edges");
    expect(calls.delete).toBe(true);
    expect(calls.eq).toEqual(["id", EDGE_ID]);
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("refuses an unauthenticated caller", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await deleteEdge(EDGE_ID);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("unauthorized");
  });

  it("rejects a malformed id", async () => {
    mockSupabase({ data: [], error: null });

    const result = await deleteEdge("42");

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("validation_failed");
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("reports an already-deleted edge as not_found", async () => {
    mockSupabase({ data: [], error: null });

    const result = await deleteEdge(EDGE_ID);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("not_found");
  });
});

/**
 * A sequence variant of `mockSupabase`: `createProject`'s slug-collision retry issues several
 * `.insert(...).select("id").maybeSingle()` calls against the same table, and each one needs
 * its own result. `results` is consumed in order; the last entry repeats once exhausted.
 */
type SequenceResult = { data: unknown; error: { message: string; code?: string } | null };

function mockSupabaseSequence(results: readonly SequenceResult[]) {
  const inserts: unknown[] = [];
  let call = 0;
  const builder: Record<string, unknown> = {
    insert: (values: unknown) => (inserts.push(values), builder),
    select: () => builder,
    maybeSingle: () => {
      const result = results[Math.min(call, results.length - 1)];
      call += 1;
      return Promise.resolve(result);
    },
  };

  const from = vi.fn(() => builder);
  createClient.mockResolvedValue({ from });
  return { inserts, from };
}

describe("createProject", () => {
  it("creates a project with a name-derived slug at the given position", async () => {
    const { inserts, from } = mockSupabaseSequence([{ data: { id: PROJECT_A }, error: null }]);

    const result = await createProject({
      name: "Novo Projeto! ",
      position: { x: 120, y: -40 },
    });

    expect(result).toEqual({ ok: true, id: PROJECT_A });
    expect(from).toHaveBeenCalledWith("projects");
    expect(inserts).toEqual([
      {
        name: "Novo Projeto!",
        slug: "novo-projeto",
        context_md: "",
        position_x: 120,
        position_y: -40,
      },
    ]);
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("uses an explicit slug and description when given", async () => {
    const { inserts } = mockSupabaseSequence([{ data: { id: PROJECT_A }, error: null }]);

    await createProject({
      name: "Atlas",
      slug: "atlas-core",
      description: "O que é este projeto.",
      position: { x: 0, y: 0 },
    });

    expect(inserts).toEqual([
      {
        name: "Atlas",
        slug: "atlas-core",
        context_md: "O que é este projeto.",
        position_x: 0,
        position_y: 0,
      },
    ]);
  });

  it("retries with a numeric suffix when the slug is already taken", async () => {
    const { inserts } = mockSupabaseSequence([
      { data: null, error: { message: "duplicate key", code: "23505" } },
      { data: { id: PROJECT_A }, error: null },
    ]);

    const result = await createProject({ name: "Atlas", position: { x: 0, y: 0 } });

    expect(result).toEqual({ ok: true, id: PROJECT_A });
    expect(inserts).toHaveLength(2);
    expect((inserts[0] as { slug: string }).slug).toBe("atlas");
    expect((inserts[1] as { slug: string }).slug).toBe("atlas-2");
  });

  it("refuses an unauthenticated caller before touching the database", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await createProject({ name: "Atlas", position: { x: 0, y: 0 } });

    expect(result).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    expect(createClient).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("rejects an empty name and an out-of-range position", async () => {
    const emptyName = await createProject({ name: "   ", position: { x: 0, y: 0 } });
    expect(emptyName.ok).toBe(false);
    if (!emptyName.ok) expect(emptyName.error.code).toBe("validation_failed");

    const badPosition = await createProject({
      name: "Atlas",
      position: { x: Number.POSITIVE_INFINITY, y: 0 },
    });
    expect(badPosition.ok).toBe(false);

    expect(createClient).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("passes a non-collision database failure through as internal_error", async () => {
    mockSupabaseSequence([{ data: null, error: { message: "connection reset" } }]);

    const result = await createProject({ name: "Atlas", position: { x: 0, y: 0 } });

    expect(result).toEqual({
      ok: false,
      error: {
        code: "internal_error",
        message: "A base de dados não aceitou a operação. Tenta novamente daqui a pouco.",
      },
    });
  });
});

describe("archiveProject", () => {
  it("marks the project archived and revalidates the canvas", async () => {
    const { calls, from } = mockSupabase({ data: [{ id: PROJECT_A }], error: null });

    const result = await archiveProject(PROJECT_A);

    expect(result).toEqual({ ok: true });
    expect(from).toHaveBeenCalledWith("projects");
    const update = calls.update as { status: string; archived_at: string };
    expect(update.status).toBe("archived");
    expect(typeof update.archived_at).toBe("string");
    expect(calls.eq).toEqual(["id", PROJECT_A]);
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("refuses an unauthenticated caller", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await archiveProject(PROJECT_A);

    expect(result).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    expect(createClient).not.toHaveBeenCalled();
  });

  it("rejects a malformed id and reports a missing project as not_found", async () => {
    mockSupabase({ data: [], error: null });

    const badId = await archiveProject("not-a-uuid");
    expect(badId.ok).toBe(false);
    if (!badId.ok) expect(badId.error.code).toBe("validation_failed");

    const missing = await archiveProject(PROJECT_A);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe("not_found");
  });
});

describe("unarchiveProject", () => {
  it("restores an archived project", async () => {
    const { calls, from } = mockSupabase({ data: [{ id: PROJECT_A }], error: null });

    const result = await unarchiveProject(PROJECT_A);

    expect(result).toEqual({ ok: true });
    expect(from).toHaveBeenCalledWith("projects");
    expect(calls.update).toEqual({ status: "active", archived_at: null });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("refuses an unauthenticated caller", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await unarchiveProject(PROJECT_A);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("unauthorized");
    expect(createClient).not.toHaveBeenCalled();
  });

  it("rejects a malformed id and reports a missing project as not_found", async () => {
    mockSupabase({ data: [], error: null });

    const badId = await unarchiveProject("42");
    expect(badId.ok).toBe(false);
    if (!badId.ok) expect(badId.error.code).toBe("validation_failed");

    const missing = await unarchiveProject(PROJECT_A);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe("not_found");
  });
});

describe("fileTaskIntoProject", () => {
  it("moves an inbox task into a project and logs a task_events row", async () => {
    const { calls, from } = mockSupabase({ data: [{ id: TASK_A }], error: null });

    const result = await fileTaskIntoProject(TASK_A, PROJECT_A);

    expect(result).toEqual({ ok: true });
    expect(from).toHaveBeenCalledWith("task_events");
    expect(calls.update).toEqual({ project_id: PROJECT_A, status: "todo" });
    expect(calls.eq).toEqual(["status", "inbox"]);
    expect(calls.insert).toMatchObject({
      task_id: TASK_A,
      type: "update",
      actor: "admin",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("refuses an unauthenticated caller before touching the database", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await fileTaskIntoProject(TASK_A, PROJECT_A);

    expect(result).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    expect(createClient).not.toHaveBeenCalled();
  });

  it("rejects malformed ids and reports a task outside the inbox as not_found", async () => {
    mockSupabase({ data: [], error: null });

    const badTask = await fileTaskIntoProject("nope", PROJECT_A);
    expect(badTask.ok).toBe(false);
    if (!badTask.ok) expect(badTask.error.code).toBe("validation_failed");

    const notInInbox = await fileTaskIntoProject(TASK_A, PROJECT_A);
    expect(notInInbox.ok).toBe(false);
    if (!notInInbox.ok) expect(notInInbox.error.code).toBe("not_found");
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------------------- */
/* UpdateEdge                                                                 */
/* -------------------------------------------------------------------------- */

describe("updateEdge", () => {
  it("writes only the fields the patch names", async () => {
    const { calls, from } = mockSupabase({ data: [{ id: EDGE_ID }], error: null });

    await expect(updateEdge(EDGE_ID, { label: "fornece" })).resolves.toEqual({ ok: true });

    expect(from).toHaveBeenCalledWith("project_edges");
    // No `kind` and no `style`: an edit of the text must not reset the rest of the line.
    expect(calls.update).toEqual({ label: "fornece" });
    expect(calls.eq).toEqual(["id", EDGE_ID]);
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("writes the kind and the style together when both are given", async () => {
    const { calls } = mockSupabase({ data: [{ id: EDGE_ID }], error: null });

    await updateEdge(EDGE_ID, {
      kind: "blocks",
      style: { dash: "dotted", colour: "terracotta", width: 3, show_label: false },
    });

    expect(calls.update).toEqual({
      kind: "blocks",
      style: { dash: "dotted", colour: "terracotta", width: 3, show_label: false },
    });
  });

  it("stores empty or whitespace-only text as null — one spelling for 'no text'", async () => {
    const { calls } = mockSupabase({ data: [{ id: EDGE_ID }], error: null });
    await updateEdge(EDGE_ID, { label: "   " });
    expect(calls.update).toEqual({ label: null });

    const second = mockSupabase({ data: [{ id: EDGE_ID }], error: null });
    await updateEdge(EDGE_ID, { label: null });
    expect(second.calls.update).toEqual({ label: null });
  });

  it("maps a duplicate (source,target,kind) to a sentence instead of a raw 23505", async () => {
    mockSupabase({
      data: null,
      error: { code: "23505", message: 'duplicate key value violates "project_edges_unique"' },
    });

    const result = await updateEdge(EDGE_ID, { kind: "depends_on" });

    expect(result).toEqual({
      ok: false,
      error: {
        code: "validation_failed",
        message: "Já existe uma ligação deste tipo entre estes projetos.",
      },
    });
  });

  it("reports an edge RLS hides or that is already cut as not_found", async () => {
    mockSupabase({ data: [], error: null });

    const result = await updateEdge(EDGE_ID, { label: "x" });

    expect(result).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses an unauthenticated caller before touching the database", async () => {
    getAdminUser.mockResolvedValue(null);
    const { from } = mockSupabase({ data: [{ id: EDGE_ID }], error: null });

    const result = await updateEdge(EDGE_ID, { label: "x" });

    expect(result).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(from).not.toHaveBeenCalled();
  });

  it("rejects a bad id, an off-palette style, an over-long text and an empty patch", async () => {
    const { from } = mockSupabase({ data: [{ id: EDGE_ID }], error: null });

    for (const call of [
      updateEdge("42", { label: "x" }),
      // @ts-expect-error — the browser is untrusted input; the schema is the guard.
      updateEdge(EDGE_ID, { style: { colour: "hotpink" } }),
      updateEdge(EDGE_ID, { label: "x".repeat(61) }),
      updateEdge(EDGE_ID, {}),
    ]) {
      await expect(call).resolves.toMatchObject({
        ok: false,
        error: { code: "validation_failed" },
      });
    }

    expect(from).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------------------- */
/* Per-node paint (docs/01 §9.11)                                             */
/* -------------------------------------------------------------------------- */

describe("updateProjectNodeStyle", () => {
  it("writes only the columns the patch names", async () => {
    const { calls, from } = mockSupabase({ data: [{ id: PROJECT_A }], error: null });

    await expect(updateProjectNodeStyle(PROJECT_A, { status: "paused" })).resolves.toEqual({
      ok: true,
    });

    expect(from).toHaveBeenCalledWith("projects");
    expect(calls.update).toEqual({ status: "paused" });
    expect(calls.eq).toEqual(["id", PROJECT_A]);
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  // `null` is a value, not an absence: it is how "Repor tamanho automático" is spelled, and it
  // has to survive the `undefined` filter that leaves every untouched column alone.
  it("writes node_size: null to reset a cloud to its automatic size", async () => {
    const { calls } = mockSupabase({ data: [{ id: PROJECT_A }], error: null });

    await expect(updateProjectNodeStyle(PROJECT_A, { node_size: null })).resolves.toEqual({
      ok: true,
    });
    expect(calls.update).toEqual({ node_size: null });
  });

  // A corner drag reports fractions; the column is a size, so it is stored in whole pixels or
  // the override would never compare equal to the row and `pruneSizePending` would never retire.
  it("rounds a size to whole pixels and an opacity to two decimals", async () => {
    const { calls } = mockSupabase({ data: [{ id: PROJECT_A }], error: null });

    await updateProjectNodeStyle(PROJECT_A, { node_size: 247.63, cover_opacity: 0.4449 });

    expect(calls.update).toEqual({ node_size: 248, cover_opacity: 0.44 });
  });

  it("rejects anything the SQL check constraints would refuse", async () => {
    mockSupabase({ data: [{ id: PROJECT_A }], error: null });

    for (const patch of [
      { node_size: 119 },
      { node_size: 641 },
      { cover_opacity: 0.09 },
      { cover_opacity: 1.01 },
    ] as const) {
      const result = await updateProjectNodeStyle(PROJECT_A, patch);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("validation_failed");
    }

    expect(revalidatePath).not.toHaveBeenCalled();
  });

  // Archiving stamps `archived_at` in the same statement (`archiveProject`); letting a paint
  // control write `archived` would be a way to hide a project without ever recording when.
  it("refuses to send a project to `archived`, and refuses an empty patch", async () => {
    mockSupabase({ data: [{ id: PROJECT_A }], error: null });

    const archived = await updateProjectNodeStyle(PROJECT_A, {
      status: "archived",
    } as unknown as { status: "active" });
    expect(archived.ok).toBe(false);

    const empty = await updateProjectNodeStyle(PROJECT_A, {});
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error.code).toBe("validation_failed");
  });

  it("refuses an unauthenticated caller before touching the database", async () => {
    getAdminUser.mockResolvedValue(null);

    await expect(updateProjectNodeStyle(PROJECT_A, { status: "paused" })).resolves.toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    expect(createClient).not.toHaveBeenCalled();
  });

  it("reports a row RLS hid as not_found and a driver failure as internal_error", async () => {
    mockSupabase({ data: [], error: null });
    await expect(updateProjectNodeStyle(PROJECT_A, { status: "active" })).resolves.toEqual({
      ok: false,
      error: { code: "not_found", message: "Projeto não encontrado." },
    });

    mockSupabase({ data: null, error: { message: "connection reset" } });
    await expect(updateProjectNodeStyle(PROJECT_A, { status: "active" })).resolves.toEqual({
      ok: false,
      error: {
        code: "internal_error",
        message: "A base de dados não aceitou a operação. Tenta novamente daqui a pouco.",
      },
    });
  });
});

describe("renameProject", () => {
  it("writes the trimmed name only, never the slug", async () => {
    const { calls, from } = mockSupabase({ data: [{ id: PROJECT_A }], error: null });

    const result = await renameProject(PROJECT_A, "  Quinta da Andorinha  ");

    expect(result).toEqual({ ok: true });
    expect(from).toHaveBeenCalledWith("projects");
    expect(calls.update).toEqual({ name: "Quinta da Andorinha" });
    expect(calls.eq).toEqual(["id", PROJECT_A]);
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("refuses an unauthenticated caller", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await renameProject(PROJECT_A, "Novo nome");

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("unauthorized");
    expect(createClient).not.toHaveBeenCalled();
  });

  it("refuses an empty name, a bad id, and reports a missing project", async () => {
    mockSupabase({ data: [], error: null });

    const empty = await renameProject(PROJECT_A, "   ");
    expect(empty).toEqual({
      ok: false,
      error: { code: "validation_failed", message: "O nome é obrigatório." },
    });

    const badId = await renameProject("not-a-uuid", "Nome");
    expect(badId.ok).toBe(false);
    if (!badId.ok) expect(badId.error.code).toBe("validation_failed");

    const missing = await renameProject(PROJECT_A, "Nome");
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe("not_found");
  });
});
