import { beforeEach, describe, expect, it, vi } from "vitest";

const getAdminUser = vi.fn();
const createServiceClient = vi.fn();
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser, getPerson: getAdminUser }));
const mayUseTask = vi.fn(async () => true);
vi.mock("@/lib/people/task-gate", () => ({ mayUseTask }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient }));
vi.mock("next/cache", () => ({ revalidatePath }));

const {
  addUrlAttachment,
  commitAttachment,
  createAttachmentUploadUrl,
  deleteAttachment,
  listTaskAttachments,
  signedAttachmentUrl,
} = await import("./attachments");

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.com" };
const TASK = "22222222-2222-4222-8222-222222222222";
const ATTACHMENT = "33333333-3333-4333-8333-333333333333";

type Result = { data: unknown; error: { message: string } | null };

/**
 * The same chainable stand-in `covers.test.ts` uses: `results` is the queue every terminal
 * PostgREST call drains, `storage` is a flat set of spies because the storage API is not
 * chainable, and `calls` records what each builder method was handed.
 */
function mockService() {
  const results: Result[] = [];
  const calls = {
    table: [] as string[],
    insert: [] as unknown[],
    update: [] as unknown[],
    eq: [] as unknown[],
    is: [] as unknown[],
    delete: 0,
  };
  const next = (): Result => results.shift() ?? { data: null, error: null };

  const builder: Record<string, unknown> = {
    select: () => builder,
    insert: (values: unknown) => (calls.insert.push(values), builder),
    update: (values: unknown) => (calls.update.push(values), builder),
    delete: () => ((calls.delete += 1), builder),
    eq: (column: string, value: unknown) => (calls.eq.push([column, value]), builder),
    is: (column: string, value: unknown) => (calls.is.push([column, value]), builder),
    order: () => builder,
    limit: () => builder,
    maybeSingle: () => Promise.resolve(next()),
    then: (resolve: (value: Result) => unknown) => Promise.resolve(next()).then(resolve),
  };

  const from = vi.fn((table: string) => {
    calls.table.push(table);
    return builder;
  });

  const storage = {
    createSignedUploadUrl: vi.fn(async (path: string) => ({
      data: { path, token: `token:${path}`, signedUrl: `https://storage.test/${path}` },
      error: null,
    })),
    createSignedUrl: vi.fn(async (path: string) => ({
      data: { signedUrl: `https://signed.test/${path}` },
      error: null,
    })),
    list: vi.fn(async (): Promise<Result> => ({
      data: [{ name: `${ATTACHMENT}.webp` }, { name: `${ATTACHMENT}.thumb.webp` }],
      error: null,
    })),
    remove: vi.fn(async (): Promise<Result> => ({ data: [], error: null })),
  };
  const storageFrom = vi.fn(() => storage);

  createServiceClient.mockReturnValue({ from, storage: { from: storageFrom } });
  return { results, calls, from, storage, storageFrom };
}

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue(ADMIN);
  vi.spyOn(crypto, "randomUUID").mockReturnValue(ATTACHMENT);
});

describe("listTaskAttachments", () => {
  it("returns the task's rows", async () => {
    const { results, calls } = mockService();
    results.push({ data: [{ id: ATTACHMENT }], error: null });

    const result = await listTaskAttachments(TASK);

    expect(result).toEqual({ ok: true, attachments: [{ id: ATTACHMENT }] });
    expect(calls.table).toEqual(["task_attachments"]);
    expect(calls.eq).toContainEqual(["task_id", TASK]);
  });

  it("rejects an id that is not a uuid", async () => {
    mockService();
    const result = await listTaskAttachments("nope");
    expect(result).toEqual({
      ok: false,
      error: { code: "validation_failed", message: "Tarefa inválida." },
    });
  });

  it("refuses an unauthenticated caller before creating a service client", async () => {
    getAdminUser.mockResolvedValue(null);
    const result = await listTaskAttachments(TASK);

    expect(result).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    expect(createServiceClient).not.toHaveBeenCalled();
  });
});

describe("createAttachmentUploadUrl", () => {
  it("writes the row first, then mints one upload URL per object", async () => {
    const { results, calls, storage, storageFrom } = mockService();
    results.push({ data: { id: TASK }, error: null }); // the task lookup
    results.push({ data: { id: ATTACHMENT }, error: null }); // the inserted row

    const result = await createAttachmentUploadUrl(TASK, {
      kind: "image",
      mime: "image/webp",
      size: 1024,
      label: "captura.png",
    });

    const path = `tasks/${TASK}/${ATTACHMENT}.webp`;
    const thumbPath = `tasks/${TASK}/${ATTACHMENT}.thumb.webp`;

    expect(result).toEqual({
      ok: true,
      attachmentId: ATTACHMENT,
      path,
      signedUrl: `https://storage.test/${path}`,
      token: `token:${path}`,
      thumbPath,
      thumbSignedUrl: `https://storage.test/${thumbPath}`,
      thumbToken: `token:${thumbPath}`,
    });
    expect(calls.insert[0]).toMatchObject({
      id: ATTACHMENT,
      task_id: TASK,
      kind: "image",
      storage_path: path,
      thumb_path: thumbPath,
      mime: "image/webp",
      size_bytes: 1024,
      label: "captura.png",
      created_by: "admin",
    });
    expect(storageFrom).toHaveBeenCalledWith("task-media");
    expect(storage.createSignedUploadUrl).toHaveBeenCalledWith(path, { upsert: true });
    expect(storage.createSignedUploadUrl).toHaveBeenCalledWith(thumbPath, { upsert: true });
  });

  it("gives a plain file no thumb", async () => {
    const { results, calls, storage } = mockService();
    results.push({ data: { id: TASK }, error: null });
    results.push({ data: { id: ATTACHMENT }, error: null });

    const result = await createAttachmentUploadUrl(TASK, {
      kind: "file",
      mime: "application/pdf",
      size: 2048,
    });

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.thumbPath).toBeUndefined();
    expect(calls.insert[0]).toMatchObject({ thumb_path: null });
    expect(storage.createSignedUploadUrl).toHaveBeenCalledTimes(1);
  });

  it("rejects a mime type the bucket does not accept, before touching storage", async () => {
    const { storage } = mockService();

    const result = await createAttachmentUploadUrl(TASK, {
      kind: "file",
      mime: "application/zip",
      size: 10,
    });

    expect(result).toEqual({
      ok: false,
      error: { code: "validation_failed", message: "Tipo de ficheiro não aceite." },
    });
    expect(storage.createSignedUploadUrl).not.toHaveBeenCalled();
  });

  it("rejects a file over 10 MB", async () => {
    mockService();
    const result = await createAttachmentUploadUrl(TASK, {
      kind: "image",
      mime: "image/png",
      size: 11 * 1024 * 1024,
    });
    expect(result.ok).toBe(false);
  });

  it("refuses to mint a token for an unknown task", async () => {
    const { results, storage } = mockService();
    results.push({ data: null, error: null });

    const result = await createAttachmentUploadUrl(TASK, {
      kind: "image",
      mime: "image/webp",
      size: 10,
    });

    expect(result).toEqual({
      ok: false,
      error: { code: "not_found", message: "Tarefa não encontrada." },
    });
    expect(storage.createSignedUploadUrl).not.toHaveBeenCalled();
  });

  it("refuses an unauthenticated caller", async () => {
    getAdminUser.mockResolvedValue(null);
    const result = await createAttachmentUploadUrl(TASK, {
      kind: "image",
      mime: "image/webp",
      size: 10,
    });
    expect(result.ok).toBe(false);
    expect(createServiceClient).not.toHaveBeenCalled();
  });
});

describe("commitAttachment", () => {
  const row = {
    id: ATTACHMENT,
    task_id: TASK,
    storage_path: `tasks/${TASK}/${ATTACHMENT}.webp`,
    thumb_path: `tasks/${TASK}/${ATTACHMENT}.thumb.webp`,
  };

  it("stamps the dimensions once the bytes are in the bucket and logs a comment event", async () => {
    const { results, calls } = mockService();
    results.push({ data: row, error: null });

    const result = await commitAttachment(ATTACHMENT, {
      width: 1600,
      height: 900,
      size_bytes: 4096,
    });

    expect(result).toEqual({ ok: true });
    expect(calls.update[0]).toMatchObject({
      size_bytes: 4096,
      width: 1600,
      height: 900,
      thumb_path: row.thumb_path,
    });
    expect(calls.table).toContain("task_events");
    expect(calls.insert[0]).toMatchObject({
      task_id: TASK,
      type: "comment",
      actor: "admin",
      payload: { via: "ui", message: "anexo adicionado", attachment_id: ATTACHMENT },
    });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("fails when the upload never reached storage", async () => {
    const { results, storage } = mockService();
    results.push({ data: row, error: null });
    storage.list.mockResolvedValueOnce({ data: [], error: null });

    const result = await commitAttachment(ATTACHMENT, { size_bytes: 1 });

    expect(result).toEqual({
      ok: false,
      error: { code: "not_found", message: "O ficheiro não chegou ao armazenamento." },
    });
  });

  it("rejects a negative size and an unauthenticated caller", async () => {
    const { results } = mockService();
    results.push({ data: row, error: null });
    expect((await commitAttachment(ATTACHMENT, { size_bytes: -1 })).ok).toBe(false);

    getAdminUser.mockResolvedValue(null);
    expect((await commitAttachment(ATTACHMENT, { size_bytes: 1 })).ok).toBe(false);
  });
});

describe("addUrlAttachment", () => {
  it("stores an https link and defaults the label to the hostname", async () => {
    const { results, calls } = mockService();
    results.push({ data: { id: ATTACHMENT }, error: null });

    const result = await addUrlAttachment(TASK, { url: "https://www.example.com/brief" });

    expect(result).toEqual({ ok: true, id: ATTACHMENT });
    expect(calls.insert[0]).toMatchObject({
      task_id: TASK,
      kind: "url",
      url: "https://www.example.com/brief",
      label: "example.com",
      created_by: "admin",
    });
  });

  it("keeps an explicit label", async () => {
    const { results, calls } = mockService();
    results.push({ data: { id: ATTACHMENT }, error: null });

    await addUrlAttachment(TASK, { url: "https://example.com/x", label: "Briefing" });

    expect(calls.insert[0]).toMatchObject({ label: "Briefing" });
  });

  it("refuses anything that is not https", async () => {
    const { calls } = mockService();

    const result = await addUrlAttachment(TASK, { url: "http://example.com/x" });

    expect(result).toEqual({
      ok: false,
      error: { code: "validation_failed", message: "Só links https://." },
    });
    expect(calls.insert).toHaveLength(0);
  });

  it("refuses an unauthenticated caller", async () => {
    getAdminUser.mockResolvedValue(null);
    const result = await addUrlAttachment(TASK, { url: "https://example.com/x" });
    expect(result.ok).toBe(false);
    expect(createServiceClient).not.toHaveBeenCalled();
  });
});

describe("deleteAttachment", () => {
  it("removes the objects before the row and logs the removal", async () => {
    const { results, calls, storage } = mockService();
    results.push({
      data: {
        id: ATTACHMENT,
        task_id: TASK,
        storage_path: "tasks/a.webp",
        thumb_path: "tasks/a.thumb.webp",
      },
      error: null,
    });

    const result = await deleteAttachment(ATTACHMENT);

    expect(result).toEqual({ ok: true });
    expect(storage.remove).toHaveBeenCalledWith(["tasks/a.webp", "tasks/a.thumb.webp"]);
    expect(calls.delete).toBe(1);
    expect(calls.insert[0]).toMatchObject({
      type: "comment",
      payload: { via: "ui", message: "anexo removido", attachment_id: ATTACHMENT },
    });
  });

  it("touches no storage for a URL attachment", async () => {
    const { results, storage } = mockService();
    results.push({
      data: { id: ATTACHMENT, task_id: TASK, storage_path: null, thumb_path: null },
      error: null,
    });

    expect(await deleteAttachment(ATTACHMENT)).toEqual({ ok: true });
    expect(storage.remove).not.toHaveBeenCalled();
  });

  it("reports a storage failure as the file storage's, keeps the row and logs the original", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { results, calls, storage } = mockService();
    results.push({
      data: {
        id: ATTACHMENT,
        task_id: TASK,
        storage_path: "tasks/a.webp",
        thumb_path: "tasks/a.thumb.webp",
      },
      error: null,
    });
    storage.remove.mockResolvedValueOnce({ data: null, error: { message: "bucket offline" } });

    expect(await deleteAttachment(ATTACHMENT)).toEqual({
      ok: false,
      error: {
        code: "internal_error",
        message:
          "O armazenamento de ficheiros não aceitou a operação. Tenta novamente daqui a pouco.",
      },
    });
    expect(calls.delete).toBe(0);
    expect(log).toHaveBeenCalledWith("torrelume storage: bucket offline");
    log.mockRestore();
  });

  it("reports an unknown id and an unauthenticated caller", async () => {
    const { results } = mockService();
    results.push({ data: null, error: null });
    expect(await deleteAttachment(ATTACHMENT)).toEqual({
      ok: false,
      error: { code: "not_found", message: "Anexo não encontrado." },
    });

    getAdminUser.mockResolvedValue(null);
    expect((await deleteAttachment(ATTACHMENT)).ok).toBe(false);
  });
});

describe("signedAttachmentUrl", () => {
  it("signs both objects for an hour", async () => {
    const { results, storage } = mockService();
    storage.list.mockResolvedValue({
      data: [
        { name: "a.webp", metadata: { mimetype: "image/webp" } },
        { name: "a.thumb.webp", metadata: { mimetype: "image/webp" } },
      ],
      error: null,
    });
    results.push({
      data: {
        id: ATTACHMENT,
        label: "Planta",
        mime: "image/webp",
        storage_path: "tasks/a.webp",
        thumb_path: "tasks/a.thumb.webp",
      },
      error: null,
    });

    const result = await signedAttachmentUrl(ATTACHMENT);

    expect(result).toEqual({
      ok: true,
      url: "https://signed.test/tasks/a.webp",
      thumbUrl: "https://signed.test/tasks/a.thumb.webp",
    });
    expect(storage.createSignedUrl).toHaveBeenCalledWith("tasks/a.webp", 3600);
  });

  // An HTML or SVG file must never open as a page, whatever the row calls it: the store knows the type.
  it.each([
    ["text/html", "tasks/a.html", "Contrato", "Contrato.html"],
    ["image/svg+xml", "tasks/a.svg", "logo.svg", "logo.svg"],
    ["image/svg+xml", "tasks/a.pdf", "Contrato", "Contrato.pdf"],
    ["image/png;x,text/html", "tasks/a.png", "Planta", "Planta.png"],
    [null, "tasks/a.bin", null, "a.bin"],
  ])("signs a stored %s as a download (%s)", async (mimetype, path, label, name) => {
    const { results, storage } = mockService();
    storage.list.mockResolvedValue({
      data: [{ name: path.slice("tasks/".length), metadata: { mimetype } }],
      error: null,
    });
    results.push({
      data: {
        id: ATTACHMENT,
        label,
        mime: "application/pdf",
        storage_path: path,
        thumb_path: path,
      },
      error: null,
    });
    await signedAttachmentUrl(ATTACHMENT);
    expect(storage.createSignedUrl.mock.calls).toEqual([
      [path, 3600, { download: name }],
      [path, 3600, { download: name }],
    ]);
  });

  it("signs a download when the store does not answer", async () => {
    const { results, storage } = mockService();
    storage.list.mockResolvedValue({ data: null, error: { message: "down" } });
    results.push({
      data: { id: ATTACHMENT, label: "Planta", storage_path: "tasks/a.pdf", thumb_path: null },
      error: null,
    });
    await signedAttachmentUrl(ATTACHMENT);
    expect(storage.createSignedUrl).toHaveBeenCalledWith("tasks/a.pdf", 3600, {
      download: "Planta.pdf",
    });
  });

  it("returns nulls rather than failing when there is nothing to sign", async () => {
    const { results } = mockService();
    results.push({
      data: { id: ATTACHMENT, storage_path: null, thumb_path: null },
      error: null,
    });

    expect(await signedAttachmentUrl(ATTACHMENT)).toEqual({
      ok: true,
      url: null,
      thumbUrl: null,
    });
  });

  it("rejects an invalid id and an unauthenticated caller", async () => {
    mockService();
    expect((await signedAttachmentUrl("nope")).ok).toBe(false);

    getAdminUser.mockResolvedValue(null);
    expect((await signedAttachmentUrl(ATTACHMENT)).ok).toBe(false);
  });
});

describe("another person (ADR-0032 D7)", () => {
  const ANA = { id: "ana", email: "ana@example.com", role: "member", name: "Ana" };
  const upload = {
    kind: "image",
    mime: "image/webp",
    size: 1000,
    label: "x.webp",
  } as const;

  beforeEach(() => {
    getAdminUser.mockResolvedValue(ANA);
    mayUseTask.mockResolvedValue(true);
  });

  it("gets a link that cannot replace a file that is already there", async () => {
    const { results, storage } = mockService();
    results.push({ data: { id: TASK }, error: null }); // the task lookup
    results.push({ data: { id: ATTACHMENT }, error: null }); // the inserted row

    await createAttachmentUploadUrl(TASK, upload);
    expect(storage.createSignedUploadUrl).toHaveBeenCalledTimes(2);
    for (const call of storage.createSignedUploadUrl.mock.calls as unknown[][]) {
      expect(call[1]).toEqual({ upsert: false });
    }
  });

  it("has no link to a file before it was committed, nor to one of a type the store does not take", async () => {
    const stored = (over: object, mimetype: string) => {
      const { results, storage } = mockService();
      storage.list.mockResolvedValue({
        data: [{ name: "a.pdf", metadata: { mimetype } }],
        error: null,
      });
      results.push({
        data: {
          id: ATTACHMENT,
          label: "Contrato",
          storage_path: "tasks/a.pdf",
          thumb_path: null,
          size_bytes: 10,
          created_by: "person:ana",
          ...over,
        },
        error: null,
      });
    };
    const none = { ok: true, url: null, thumbUrl: null };
    // The upload link outlives the access of whoever got it.
    stored({ size_bytes: 0 }, "application/pdf");
    expect(await signedAttachmentUrl(ATTACHMENT)).toEqual(none);
    for (const type of ["text/html", "image/svg+xml", "image/png;x,text/html"]) {
      stored({}, type);
      expect(await signedAttachmentUrl(ATTACHMENT), type).toEqual(none);
    }
    stored({}, "application/pdf");
    expect(await signedAttachmentUrl(ATTACHMENT)).toMatchObject({
      url: "https://signed.test/tasks/a.pdf",
    });
    // What the owner attached before stays as it was: saved, not shown.
    stored({ created_by: "admin" }, "text/html");
    expect(await signedAttachmentUrl(ATTACHMENT)).toMatchObject({
      url: "https://signed.test/tasks/a.pdf",
    });
  });

  it("starts a file at 0 bytes, which only the commit changes", async () => {
    const { results, calls } = mockService();
    results.push({ data: { id: TASK }, error: null }, { data: { id: ATTACHMENT }, error: null });
    await createAttachmentUploadUrl(TASK, upload);
    expect(calls.insert[0]).toMatchObject({ size_bytes: 0, created_by: "person:ana" });
  });

  it("never gets as far as the service key when the task is not theirs", async () => {
    mayUseTask.mockResolvedValue(false);
    for (const result of [
      await listTaskAttachments(TASK),
      await createAttachmentUploadUrl(TASK, upload),
      await commitAttachment(ATTACHMENT, { size_bytes: 1000 }),
      await addUrlAttachment(TASK, { url: "https://example.com/x" }),
      await deleteAttachment(ATTACHMENT),
      await signedAttachmentUrl(ATTACHMENT),
    ]) {
      expect(result).toMatchObject({ ok: false, error: { code: "not_found" } });
    }
    expect(createServiceClient).not.toHaveBeenCalled();
  });
});
