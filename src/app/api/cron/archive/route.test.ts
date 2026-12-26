/**
 * @vitest-environment node
 *
 * The route wrapper: real `handleArchiveCron` and a real drain over the in-memory
 * repository, mocked dependency factory (nothing here touches Supabase).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMemoryArchiveRepository } from "@/lib/archive/memory-repository";
import type { ArchiveDeps } from "@/lib/archive/service";

const state = vi.hoisted(() => ({ deps: null as ArchiveDeps | null }));

vi.mock("@/lib/archive/deps", () => ({
  createArchiveDeps: (): ArchiveDeps => {
    if (!state.deps) throw new Error("test deps not set");
    return state.deps;
  },
}));

const { POST } = await import("./route");

const SECRET = "cron-secret";

type Repo = ReturnType<typeof createMemoryArchiveRepository>;

let logs: string[];
let errorLogs: string[];

/** `cronSecret: null` models the variable being absent from the environment. */
function useRepo(repo: Repo, cronSecret: string | null = SECRET): Repo {
  state.deps = { repo, config: { cronSecret: cronSecret ?? undefined, olderThan: null } };
  return repo;
}

function request(secret: string | null = SECRET): Request {
  const headers = new Headers();
  if (secret !== null) headers.set("X-Cron-Secret", secret);
  return new Request("http://localhost/api/cron/archive", { method: "POST", headers });
}

beforeEach(() => {
  logs = [];
  errorLogs = [];
  vi.spyOn(console, "info").mockImplementation((line: unknown) => {
    logs.push(String(line));
  });
  vi.spyOn(console, "error").mockImplementation((line: unknown) => {
    errorLogs.push(String(line));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/cron/archive — authentication", () => {
  it("refuses a caller with no X-Cron-Secret header", async () => {
    const repo = useRepo(createMemoryArchiveRepository({ archived: 3 }));

    const response = await POST(request(null));

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: { code: "unauthorized", message: "Invalid webhook secret" },
    });
    // Nothing ran: no sweep, no deletion.
    expect(repo.state.archiveCalls).toEqual([]);
  });

  it("refuses a wrong secret", async () => {
    const repo = useRepo(createMemoryArchiveRepository({ archived: 3 }));

    const response = await POST(request("not-the-secret"));

    expect(response.status).toBe(401);
    expect(repo.state.archiveCalls).toEqual([]);
  });

  it("reports a missing CRON_SECRET as a misconfiguration, not a 401", async () => {
    useRepo(createMemoryArchiveRepository(), null);

    const response = await POST(request());

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: "internal_error", message: "CRON_SECRET is not configured" },
    });
  });

  it("never echoes the secret into the log line", async () => {
    useRepo(createMemoryArchiveRepository());

    await POST(request());

    expect(logs.join("\n")).not.toContain(SECRET);
  });
});

describe("POST /api/cron/archive — happy path", () => {
  it("archives, deletes both objects and their row, and stamps the queue", async () => {
    const repo = useRepo(
      createMemoryArchiveRepository({
        archived: 2,
        queue: [
          {
            attachment_id: "att-1",
            storage_path: "tasks/t1/att-1.webp",
            thumb_path: "tasks/t1/att-1.thumb.webp",
          },
          { attachment_id: "att-2", storage_path: "tasks/t2/att-2.pdf" },
        ],
      }),
    );

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ archived: 2, purged: 2, failed: 0 });

    // Default window: the route passes no interval, so the function's own '7 days' applies.
    expect(repo.state.archiveCalls).toEqual([null]);
    expect([...repo.state.objects]).toEqual([]);
    expect([...repo.state.attachments]).toEqual([]);
    expect(repo.state.queue.every((row) => row.purged_at !== null)).toBe(true);
    expect(repo.state.queue.map((row) => row.attempts)).toEqual([1, 1]);
  });

  it("writes one structured log line with the counts", async () => {
    useRepo(createMemoryArchiveRepository({ archived: 1 }));

    await POST(request());

    expect(logs).toHaveLength(1);
    const line = JSON.parse(logs[0] ?? "{}") as Record<string, unknown>;
    expect(line).toMatchObject({
      route: "cron.archive",
      status: 200,
      archived: 1,
      purged: 0,
      failed: 0,
      error: null,
    });
    expect(typeof line["duration"]).toBe("number");
  });

  it("is a no-op on a second run (both halves are idempotent)", async () => {
    useRepo(createMemoryArchiveRepository({ archived: 0, queue: [{ attachment_id: "att-1" }] }));

    expect(await (await POST(request())).json()).toEqual({ archived: 0, purged: 1, failed: 0 });
    expect(await (await POST(request())).json()).toEqual({ archived: 0, purged: 0, failed: 0 });
  });

  it("answers 5xx when the sweep itself fails, so the scheduler retries", async () => {
    useRepo(createMemoryArchiveRepository({ failArchive: true }));

    const response = await POST(request());

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      // Fixed text: what the database said goes to the log, not to the caller.
      error: { code: "internal_error", message: "Internal error" },
    });
  });
});

describe("POST /api/cron/archive — partial failure", () => {
  it("keeps the failed row pending, records the error, and still drains the rest", async () => {
    const repo = useRepo(
      createMemoryArchiveRepository({
        archived: 0,
        queue: [
          { attachment_id: "att-1", storage_path: "tasks/t1/att-1.webp" },
          { attachment_id: "att-2", storage_path: "tasks/t2/att-2.webp" },
          { attachment_id: "att-3", storage_path: "tasks/t3/att-3.webp" },
        ],
        failObjects: ["tasks/t2/att-2.webp"],
      }),
    );

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ archived: 0, purged: 2, failed: 1 });

    const failed = repo.state.queue.find((row) => row.attachment_id === "att-2");
    expect(failed?.purged_at).toBeNull();
    expect(failed?.attempts).toBe(1);
    expect(failed?.last_error).toContain("tasks/t2/att-2.webp");

    // Its bytes and its row survive — nothing is half-deleted.
    expect(repo.state.objects.has("tasks/t2/att-2.webp")).toBe(true);
    expect(repo.state.attachments.has("att-2")).toBe(true);

    // The rows on either side of the failure went through.
    expect(repo.state.attachments.has("att-1")).toBe(false);
    expect(repo.state.attachments.has("att-3")).toBe(false);
  });

  it("retries the previously failed row on the next run, once the outage clears", async () => {
    const queued = { attachment_id: "att-1", storage_path: "tasks/t1/att-1.webp" };

    const failing = useRepo(
      createMemoryArchiveRepository({ queue: [queued], failObjects: [queued.storage_path] }),
    );
    expect(await (await POST(request())).json()).toMatchObject({ purged: 0, failed: 1 });

    // Same queue, same `attempts`, but the bucket answers again.
    const recovered = useRepo(
      createMemoryArchiveRepository({ queue: failing.state.queue.map((row) => ({ ...row })) }),
    );
    expect(await (await POST(request())).json()).toMatchObject({ purged: 1, failed: 0 });

    expect(recovered.state.queue[0]?.purged_at).not.toBeNull();
    expect(recovered.state.queue[0]?.attempts).toBe(2);
  });
});
