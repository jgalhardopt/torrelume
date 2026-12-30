import { beforeEach, describe, expect, it, vi } from "vitest";

import { answerPage, newPagedQuery, trackPaging } from "@/test/paged-table";

const createClient = vi.fn();
const createServiceClient = vi.fn();

vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient }));

const { getAgents, getGraph } = await import("./loaders");
const { boardId, makeBoard, makeProject, makeTask, projectId, taskId } = await import("./fixtures");

const A = projectId(1);
const B = projectId(2);

const thumbOf = (id: string): string => `projects/${id}/cover.thumb.webp`;
const boardThumbOf = (id: string): string => `boards/${id}/image.thumb.webp`;

type SignedEntry = { path: string | null; signedUrl: string; error: string | null };

/**
 * The cookie-backed client `getGraph` reads through. Every builder method is chainable and the
 * builder itself is thenable, which is all PostgREST's fluent API needs to be faked.
 */
function mockReads(rows: Readonly<Record<string, readonly unknown[]>>) {
  const from = vi.fn((table: string) => {
    const builder: Record<string, unknown> = {};
    const paging = newPagedQuery();
    for (const method of ["select", "is", "neq", "order", "eq", "in", "not", "limit", "gt"]) {
      builder[method] = (...args: unknown[]) => {
        trackPaging(paging, method, args);
        return builder;
      };
    }
    builder.then = (resolve: (value: unknown) => unknown) =>
      Promise.resolve({ data: answerPage(rows[table] ?? [], paging), error: null }).then(resolve);
    return builder;
  });

  createClient.mockResolvedValue({ from });
  return from;
}

/** The service client, whose only job here is `storage.from(...).createSignedUrls(...)`. */
function mockSigner(
  outcome:
    | { readonly data: readonly SignedEntry[]; readonly error: null }
    | { readonly data: null; readonly error: { readonly message: string } },
) {
  const createSignedUrls = vi.fn(async () => outcome);
  const storageFrom = vi.fn(() => ({ createSignedUrls }));
  createServiceClient.mockReturnValue({ storage: { from: storageFrom } });
  return { createSignedUrls, storageFrom };
}

const signed = (path: string): SignedEntry => ({
  path,
  signedUrl: `https://storage.test/sign/${path}?token=t`,
  error: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

/**
 * `20260916000020_covers_private.sql` made `project-covers` private, so the snapshot has to
 * carry signed URLs — nothing downstream can build one from a path any more.
 */
describe("getGraph — coverUrls", () => {
  it("signs every cover thumb in one batch and keys the result by project id", async () => {
    mockReads({
      projects: [
        makeProject({ id: A, cover_thumb_path: thumbOf(A) }),
        makeProject({ id: B, cover_thumb_path: thumbOf(B) }),
      ],
    });
    const { createSignedUrls, storageFrom } = mockSigner({
      data: [signed(thumbOf(A)), signed(thumbOf(B))],
      error: null,
    });

    const snapshot = await getGraph();

    expect(storageFrom).toHaveBeenCalledWith("project-covers");
    // One call, not one per cloud — that is the whole reason the map lives on the snapshot.
    expect(createSignedUrls).toHaveBeenCalledTimes(1);
    expect(createSignedUrls).toHaveBeenCalledWith([thumbOf(A), thumbOf(B)], 3600);
    expect(snapshot.coverUrls).toEqual({
      [A]: `https://storage.test/sign/${thumbOf(A)}?token=t`,
      [B]: `https://storage.test/sign/${thumbOf(B)}?token=t`,
    });
  });

  it("signs only the projects that actually have a cover", async () => {
    mockReads({
      projects: [makeProject({ id: A, cover_thumb_path: thumbOf(A) }), makeProject({ id: B })],
    });
    const { createSignedUrls } = mockSigner({ data: [signed(thumbOf(A))], error: null });

    const snapshot = await getGraph();

    expect(createSignedUrls).toHaveBeenCalledWith([thumbOf(A)], 3600);
    expect(snapshot.coverUrls).toEqual({ [A]: `https://storage.test/sign/${thumbOf(A)}?token=t` });
    expect(snapshot.coverUrls[B]).toBeUndefined();
  });

  it("never reaches for the service role when no project has a cover", async () => {
    mockReads({ projects: [makeProject({ id: A }), makeProject({ id: B })] });
    mockSigner({ data: [], error: null });

    const snapshot = await getGraph();

    expect(snapshot.coverUrls).toEqual({});
    expect(createServiceClient).not.toHaveBeenCalled();
  });

  it("drops the one entry storage could not sign and keeps the rest", async () => {
    mockReads({
      projects: [
        makeProject({ id: A, cover_thumb_path: thumbOf(A) }),
        makeProject({ id: B, cover_thumb_path: thumbOf(B) }),
      ],
    });
    mockSigner({
      data: [{ path: thumbOf(A), signedUrl: "", error: "Object not found" }, signed(thumbOf(B))],
      error: null,
    });

    const snapshot = await getGraph();

    expect(snapshot.coverUrls).toEqual({ [B]: `https://storage.test/sign/${thumbOf(B)}?token=t` });
  });

  it("degrades to an empty map when the whole batch fails — a cover never breaks the canvas", async () => {
    mockReads({ projects: [makeProject({ id: A, cover_thumb_path: thumbOf(A) })] });
    mockSigner({ data: null, error: { message: "storage offline" } });

    const snapshot = await getGraph();

    expect(snapshot.coverUrls).toEqual({});
    expect(snapshot.projects).toHaveLength(1);
  });
});

/**
 * A board image lives in the *same* private bucket as a cover, so it is signed in the
 * same batch. That is the whole point of putting it under `project-covers/boards/<id>/`: one
 * storage round trip for the whole canvas, not one per card.
 */
describe("getGraph — boardImageUrls", () => {
  const BOARD = boardId(1);
  const OTHER = boardId(2);

  it("signs covers and board images together in one call, and splits the result", async () => {
    mockReads({
      projects: [makeProject({ id: A, cover_thumb_path: thumbOf(A) })],
      boards: [makeBoard({ id: BOARD, image_thumb_path: boardThumbOf(BOARD) })],
    });
    const { createSignedUrls } = mockSigner({
      data: [signed(thumbOf(A)), signed(boardThumbOf(BOARD))],
      error: null,
    });

    const snapshot = await getGraph();

    expect(createSignedUrls).toHaveBeenCalledTimes(1);
    expect(createSignedUrls).toHaveBeenCalledWith([thumbOf(A), boardThumbOf(BOARD)], 3600);
    expect(snapshot.coverUrls).toEqual({ [A]: `https://storage.test/sign/${thumbOf(A)}?token=t` });
    expect(snapshot.boardImageUrls).toEqual({
      [BOARD]: `https://storage.test/sign/${boardThumbOf(BOARD)}?token=t`,
    });
  });

  it("signs only the boards that actually have an image", async () => {
    mockReads({
      boards: [
        makeBoard({ id: BOARD, image_thumb_path: boardThumbOf(BOARD) }),
        makeBoard({ id: OTHER }),
      ],
    });
    const { createSignedUrls } = mockSigner({ data: [signed(boardThumbOf(BOARD))], error: null });

    const snapshot = await getGraph();

    expect(createSignedUrls).toHaveBeenCalledWith([boardThumbOf(BOARD)], 3600);
    expect(snapshot.boardImageUrls[OTHER]).toBeUndefined();
  });

  it("keeps every board as a node and drops a membership whose project is hidden", async () => {
    mockReads({
      projects: [makeProject({ id: A })],
      boards: [makeBoard({ id: BOARD }), makeBoard({ id: OTHER })],
      board_projects: [
        { board_id: BOARD, project_id: A, created_at: "2026-09-16T09:00:00.000Z" },
        { board_id: BOARD, project_id: B, created_at: "2026-09-16T09:00:00.000Z" },
      ],
    });
    mockSigner({ data: [], error: null });

    const snapshot = await getGraph();

    expect(snapshot.boards).toHaveLength(2);
    expect(snapshot.boardProjects).toEqual([
      { board_id: BOARD, project_id: A, created_at: "2026-09-16T09:00:00.000Z" },
    ]);
  });

  it("degrades to empty maps when the whole batch fails", async () => {
    mockReads({ boards: [makeBoard({ id: BOARD, image_thumb_path: boardThumbOf(BOARD) })] });
    mockSigner({ data: null, error: { message: "storage offline" } });

    const snapshot = await getGraph();

    expect(snapshot.boardImageUrls).toEqual({});
    expect(snapshot.coverUrls).toEqual({});
    expect(snapshot.boards).toHaveLength(1);
  });
});

// The snapshot says when its rows were read (the live graph never trades
// the snapshot on screen for one read earlier).
describe("getGraph — readAt", () => {
  it("stamps the server clock on the snapshot", async () => {
    mockReads({});
    mockSigner({ data: [], error: null });
    const now = vi.spyOn(Date, "now").mockReturnValue(1_731_600_000_000);

    const snapshot = await getGraph();
    now.mockRestore();

    expect(snapshot.readAt).toBe(1_731_600_000_000);
  });
});

describe("getGraph — more tasks than one answer holds", () => {
  it("keeps the newest task, and counts every one, past 1000", async () => {
    const old = Array.from({ length: 1100 }, (_, index) =>
      makeTask({
        id: taskId(index + 1),
        project_id: A,
        created_at: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
      }),
    );
    const urgent = makeTask({
      id: taskId(0),
      project_id: A,
      title: "newest",
      priority: "urgent",
      created_at: "2026-11-14T10:00:00.000Z",
    });
    mockReads({ projects: [makeProject({ id: A })], tasks: [...old, urgent] });
    mockSigner({ data: [], error: null });

    const snapshot = await getGraph();

    expect(snapshot.tasks).toHaveLength(1101);
    // The board's order (sort_order, then age) survives the paging by id.
    expect(snapshot.tasks[0]?.id).toBe(taskId(1));
    expect(snapshot.tasks.at(-1)?.title).toBe("newest");
    expect(snapshot.stats[A]?.pending_count).toBe(1101);
  });
});

describe("getAgents", () => {
  it("reads the table for the owner, and asks the database for names for another person", async () => {
    const row = { id: "a", name: "Atlas", slug: "atlas", kind: "orchestrator" };
    const from = mockReads({ agents: [row] });
    expect(await getAgents({ role: "owner" })).toEqual([row]);
    expect(from).toHaveBeenCalledWith("agents");

    const rpc = vi.fn(async () => ({
      data: [
        { id: "r", name: "Rui", kind: "human", active: true, profile_id: "x" },
        { id: "g", name: "Gone", kind: "human", active: false, profile_id: null },
        { id: "a", name: "Ana", kind: "human", active: true, profile_id: "y" },
      ],
      error: null,
    }));
    createClient.mockResolvedValue({ rpc });
    expect(await getAgents({ role: "member" })).toEqual([
      { id: "a", name: "Ana", slug: "Ana", kind: "human" },
      { id: "r", name: "Rui", slug: "Rui", kind: "human" },
    ]);
    expect(rpc).toHaveBeenCalledWith("agent_names");
  });
});
