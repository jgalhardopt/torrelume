import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  boardId,
  makeBoard,
  makeBoardProject,
  makeProject,
  makeProjectTag,
  makeSnapshot,
  makeTag,
  makeRegion,
  makeTask,
  projectId,
  regionId,
  tagId,
  taskId,
} from "@/lib/data/fixtures";
import type { RealtimeChangePayload } from "@/lib/data/reduce";
import type { GraphSnapshot } from "@/lib/data/types";
import { LIVE_MARK_COOKIE, currentLiveMark } from "@/lib/supabase/realtime-mark";
import {
  CATCH_UP_MIN_INTERVAL_MS,
  MAX_KEPT_AGE_MS,
  MAX_KEPT_CHANGES,
  useLiveGraph,
} from "./useLiveGraph";

/**
 * The mocked browser client records the `.on()` handlers and the `.subscribe()` callback so a
 * test can play Realtime: deliver a row, or push a channel status, and assert what the hook did.
 */
const realtime = vi.hoisted(() => {
  type Handler = (payload: RealtimeChangePayload) => void;

  const state = {
    channelNames: [] as string[],
    tables: [] as string[],
    handlers: new Map<string, Handler>(),
    subscribeCallback: null as ((status: string) => void) | null,
    removed: 0,
  };

  const channel = {
    on(_type: string, filter: { table: string }, handler: Handler) {
      state.tables.push(filter.table);
      state.handlers.set(filter.table, handler);
      return channel;
    },
    subscribe(callback: (status: string) => void) {
      state.subscribeCallback = callback;
      return channel;
    },
  };

  const client = {
    channel(name: string) {
      state.channelNames.push(name);
      return channel;
    },
    removeChannel() {
      state.removed += 1;
      return Promise.resolve("ok");
    },
  };

  const reset = () => {
    state.channelNames = [];
    state.tables = [];
    state.handlers.clear();
    state.subscribeCallback = null;
    state.removed = 0;
  };

  return { state, client, reset };
});

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => realtime.client,
}));

// The catch-up read is a `router.refresh()`.
const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, replace: vi.fn(), push: vi.fn() }),
}));

const A = projectId(1);
const B = projectId(2);

const TAG = tagId(1);
const BOARD = boardId(1);
const REGION = regionId(1);

const initialSnapshot = () =>
  makeSnapshot({
    projects: [makeProject({ id: A, slug: "alpha" }), makeProject({ id: B, slug: "beta" })],
    tasks: [makeTask({ id: taskId(1), project_id: A, priority: "medium" })],
    tags: [makeTag({ id: TAG, name: "Cliente", slug: "cliente" })],
    projectTags: [makeProjectTag(A, TAG)],
    boards: [makeBoard({ id: BOARD, title: "Studio", slug: "studio" })],
    boardProjects: [makeBoardProject(BOARD, A)],
    regions: [makeRegion({ id: REGION, title: "Studio" })],
  });

const emit = (table: string, payload: RealtimeChangePayload): void => {
  const handler = realtime.state.handlers.get(table);
  if (handler === undefined) throw new Error(`no handler registered for ${table}`);
  act(() => handler(payload));
};

const pushStatus = (status: string): void => {
  const callback = realtime.state.subscribeCallback;
  if (callback === null) throw new Error("subscribe() was never called");
  act(() => callback(status));
};

/**
 * A server read as the page hands it down: the browser's live mark when the request
 * left (the cookie each delivery writes) and the server clock when the rows were read.
 */
let serverClock = 1_000;
type Request = { readonly liveMark: number | null; readonly readAt: number };
const ask = (): Request => ({ liveMark: currentLiveMark(), readAt: ++serverClock });
const answer = (rows: GraphSnapshot, request: Request): GraphSnapshot & Request => ({
  ...rows,
  ...request,
});

beforeEach(() => {
  realtime.reset();
  refresh.mockReset();
  document.cookie = `${LIVE_MARK_COOKIE}=; max-age=0; path=/`;
});

describe("useLiveGraph", () => {
  it("returns the initial snapshot and subscribes once to every published table", () => {
    const initial = initialSnapshot();
    const { result } = renderHook(() => useLiveGraph(initial));

    expect(result.current.snapshot).toBe(initial);
    expect(result.current.status).toBe("connecting");
    expect(result.current.lastEventAt).toBeNull();
    expect(realtime.state.channelNames).toHaveLength(1);
    expect(realtime.state.tables).toEqual([
      "tasks",
      "projects",
      "project_edges",
      "tags",
      "project_tags",
      "boards",
      "board_projects",
      "regions",
    ]);
  });

  it("goes live once the channel is SUBSCRIBED", () => {
    const initial = initialSnapshot();
    const { result } = renderHook(() => useLiveGraph(initial));

    pushStatus("SUBSCRIBED");

    expect(result.current.status).toBe("live");
  });

  it("applies a task INSERT and stamps lastEventAt", () => {
    const initial = initialSnapshot();
    const { result } = renderHook(() => useLiveGraph(initial));
    pushStatus("SUBSCRIBED");

    emit("tasks", {
      eventType: "INSERT",
      schema: "public",
      table: "tasks",
      new: { ...makeTask({ id: taskId(2), project_id: A, priority: "urgent" }) },
    });

    expect(result.current.snapshot.tasks).toHaveLength(2);
    expect(result.current.snapshot.stats[A]?.pending_count).toBe(2);
    expect(result.current.snapshot.stats[A]?.highest_priority).toBe("urgent");
    expect(result.current.lastEventAt).toBeTypeOf("number");
  });

  it("applies project and edge events on the same channel", () => {
    const initial = initialSnapshot();
    const { result } = renderHook(() => useLiveGraph(initial));

    emit("project_edges", {
      eventType: "INSERT",
      schema: "public",
      table: "project_edges",
      new: {
        id: "30000000-0000-4000-8000-000000000001",
        source_id: A,
        target_id: B,
        kind: "blocks",
        label: null,
        created_at: "2026-09-16T09:00:00.000Z",
      },
    });
    expect(result.current.snapshot.edges).toHaveLength(1);

    emit("projects", {
      eventType: "DELETE",
      schema: "public",
      table: "projects",
      old: { id: B },
    });
    expect(result.current.snapshot.projects.map((project) => project.id)).toEqual([A]);
  });

  it("ignores a payload for a table it does not manage", () => {
    const initial = initialSnapshot();
    const { result } = renderHook(() => useLiveGraph(initial));
    const before = result.current.snapshot;

    emit("tasks", {
      eventType: "INSERT",
      schema: "public",
      table: "approvals",
      new: { id: taskId(3) },
    });

    expect(result.current.snapshot).toBe(before);
    expect(result.current.lastEventAt).toBeNull();
  });

  it("reports CHANNEL_ERROR and TIMED_OUT without tearing the channel down", () => {
    const initial = initialSnapshot();
    const { result } = renderHook(() => useLiveGraph(initial));

    pushStatus("SUBSCRIBED");
    pushStatus("CHANNEL_ERROR");
    expect(result.current.status).toBe("error");

    pushStatus("TIMED_OUT");
    expect(result.current.status).toBe("reconnecting");

    // supabase-js rejoins on its own; no channel was removed in the meantime.
    expect(realtime.state.removed).toBe(0);

    pushStatus("SUBSCRIBED");
    expect(result.current.status).toBe("live");
  });

  it("rebuilds from the server snapshot when the prop identity changes", () => {
    const initial = initialSnapshot();
    const { result, rerender } = renderHook((snapshot: GraphSnapshot) => useLiveGraph(snapshot), {
      initialProps: initial,
    });
    pushStatus("SUBSCRIBED");
    const inFlight = ask();

    emit("tasks", {
      eventType: "INSERT",
      schema: "public",
      table: "tasks",
      new: { ...makeTask({ id: taskId(4), project_id: A }) },
    });
    expect(result.current.snapshot.tasks).toHaveLength(2);

    // same identity: the local patch survives a re-render
    rerender(initial);
    expect(result.current.snapshot.tasks).toHaveLength(2);

    // new identity, asked before the change arrived: the server rows, with the change put back
    // on top (it may have committed after the server's read)
    const refreshed = answer(initialSnapshot(), inFlight);
    rerender(refreshed);
    expect(result.current.snapshot.projects).toBe(refreshed.projects);
    expect(result.current.snapshot.tasks.map((task) => task.id)).toEqual([taskId(1), taskId(4)]);

    // a read asked after the change is taken as it is (it holds the change)
    const inserted = result.current.snapshot.tasks.find((task) => task.id === taskId(4))!;
    const again = answer(makeSnapshot({ ...initial, tasks: [...initial.tasks, inserted] }), ask());
    rerender(again);
    expect(result.current.snapshot).toBe(again);
  });

  // Catch-up after every join.
  it("asks the server for a catch-up read when the channel joins, and again on a re-join", () => {
    vi.useFakeTimers();
    try {
      const initial = initialSnapshot();
      renderHook(() => useLiveGraph(initial));
      expect(refresh).not.toHaveBeenCalled();

      pushStatus("SUBSCRIBED");
      expect(refresh).toHaveBeenCalledTimes(1);

      // A flap inside the interval: one trailing read, not one per flap.
      pushStatus("CHANNEL_ERROR");
      pushStatus("SUBSCRIBED");
      pushStatus("TIMED_OUT");
      pushStatus("SUBSCRIBED");
      expect(refresh).toHaveBeenCalledTimes(1);
      act(() => vi.advanceTimersByTime(CATCH_UP_MIN_INTERVAL_MS));
      expect(refresh).toHaveBeenCalledTimes(2);

      // A re-join after the interval reads at once.
      act(() => vi.advanceTimersByTime(CATCH_UP_MIN_INTERVAL_MS));
      pushStatus("CLOSED");
      pushStatus("SUBSCRIBED");
      expect(refresh).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a change delivered while the catch-up read was in flight", () => {
    const initial = initialSnapshot();
    const { result, rerender } = renderHook(
      (snapshot: ReturnType<typeof initialSnapshot>) => useLiveGraph(snapshot),
      { initialProps: initial },
    );
    pushStatus("SUBSCRIBED");

    // Committed after the server's read: delivered, but not in the fresh snapshot.
    emit("tasks", {
      eventType: "INSERT",
      schema: "public",
      table: "tasks",
      new: { ...makeTask({ id: taskId(4), project_id: A, title: "Chegou depois" }) },
    });

    // The fresh snapshot also holds a write made before the join (never delivered).
    const missed = makeTask({ id: taskId(6), project_id: B, title: "Antes da ligação" });
    const fresh = makeSnapshot({ ...initial, tasks: [...initial.tasks, missed] });
    rerender(fresh);

    const ids = result.current.snapshot.tasks.map((task) => task.id).sort();
    expect(ids).toEqual([taskId(1), taskId(4), taskId(6)].sort());
    // Stats follow the re-applied row.
    expect(result.current.snapshot.stats[A]?.pending_count).toBe(2);
  });

  it("does not take a row back to an older version a read asked after it holds", () => {
    const initial = initialSnapshot();
    const { result, rerender } = renderHook((snapshot: GraphSnapshot) => useLiveGraph(snapshot), {
      initialProps: initial,
    });
    pushStatus("SUBSCRIBED");

    const base = initial.tasks[0]!;
    emit("tasks", {
      eventType: "UPDATE",
      schema: "public",
      table: "tasks",
      new: { ...base, title: "v1", updated_at: "2026-11-14T10:00:00.000Z" },
    });

    const newer = { ...base, title: "v2", updated_at: "2026-11-14T10:00:05.000Z" };
    rerender(answer(makeSnapshot({ ...initial, tasks: [newer] }), ask()));

    expect(result.current.snapshot.tasks.find((task) => task.id === base.id)?.title).toBe("v2");
  });

  // Forgotten when the read asked after the re-join lands, not before: the
  // older read may land first, and it predates the change.
  it("forgets what was delivered before a re-join once the re-join's own read lands", () => {
    vi.useFakeTimers();
    try {
      const initial = initialSnapshot();
      const { result, rerender } = renderHook((snapshot: GraphSnapshot) => useLiveGraph(snapshot), {
        initialProps: initial,
      });
      pushStatus("SUBSCRIBED");
      const read1 = ask();
      emit("project_tags", {
        eventType: "INSERT",
        schema: "public",
        table: "project_tags",
        new: { ...makeProjectTag(B, TAG) },
      });
      // The socket drops; the link is removed meanwhile (never delivered); the channel re-joins
      // inside the interval, so its read is a trailing one.
      pushStatus("CLOSED");
      pushStatus("SUBSCRIBED");
      act(() => vi.advanceTimersByTime(CATCH_UP_MIN_INTERVAL_MS));
      expect(refresh).toHaveBeenCalledTimes(2);
      const read2 = ask();

      const hasLink = () =>
        result.current.snapshot.projectTags.some((link) => link.project_id === B);
      // Read 1 lands: it was asked before the link arrived, so the link is put back on it.
      rerender(answer(makeSnapshot({ ...initial }), read1));
      expect(hasLink()).toBe(true);
      // Read 2 lands: asked after the re-join, it is the truth; the link is gone.
      rerender(answer(makeSnapshot({ ...initial }), read2));
      expect(hasLink()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  // Join, a change, a quick re-join, then the first join's read lands: its
  // server read predates the change, which used to vanish until the trailing read (≈ 3 s).
  it("keeps a change when an older read lands after a quick re-join", () => {
    vi.useFakeTimers();
    try {
      const initial = initialSnapshot();
      const { result, rerender } = renderHook((snapshot: GraphSnapshot) => useLiveGraph(snapshot), {
        initialProps: initial,
      });
      pushStatus("SUBSCRIBED");
      const read1 = ask();
      const late = makeTask({ id: taskId(4), project_id: A, title: "Chegou entre leituras" });
      emit("tasks", { eventType: "INSERT", schema: "public", table: "tasks", new: { ...late } });
      pushStatus("CHANNEL_ERROR");
      pushStatus("SUBSCRIBED"); // inside the interval: a trailing read, not asked yet

      const ids = () => result.current.snapshot.tasks.map((task) => task.id);
      rerender(answer(makeSnapshot({ ...initial }), read1)); // read 1, without the change
      expect(ids()).toContain(taskId(4));

      act(() => vi.advanceTimersByTime(CATCH_UP_MIN_INTERVAL_MS)); // read 2 asked
      const withLate = answer(makeSnapshot({ ...initial, tasks: [...initial.tasks, late] }), ask());
      rerender(withLate); // read 2 holds it
      expect(result.current.snapshot).toBe(withLate);

      // Settled: a later snapshot from elsewhere is taken as it is.
      const later = answer(makeSnapshot({ ...initial, tasks: [...initial.tasks, late] }), ask());
      rerender(later);
      expect(result.current.snapshot).toBe(later);
    } finally {
      vi.useRealTimers();
    }
  });

  // Two overlapping writes to one task: the one that started first
  // committed last, so it carries the older stamp and is delivered last. The fresh read holds
  // it; the screen must too (it used to keep the newer-stamped, earlier-committed version).
  it("shows the version committed last, even when it carries the older stamp", () => {
    const initial = initialSnapshot();
    const { result, rerender } = renderHook(
      (snapshot: ReturnType<typeof initialSnapshot>) => useLiveGraph(snapshot),
      { initialProps: initial },
    );
    pushStatus("SUBSCRIBED");
    const base = initial.tasks[0]!;
    const byAgent = { ...base, title: "agente", updated_at: "2026-11-14T10:00:00.010Z" };
    const byOwner = { ...base, title: "Alex", updated_at: "2026-11-14T10:00:00.000Z" };
    emit("tasks", { eventType: "UPDATE", schema: "public", table: "tasks", new: { ...byAgent } });
    emit("tasks", { eventType: "UPDATE", schema: "public", table: "tasks", new: { ...byOwner } });
    expect(result.current.snapshot.tasks[0]?.title).toBe("Alex");

    rerender(makeSnapshot({ ...initial, tasks: [byOwner] }));
    expect(result.current.snapshot.tasks[0]?.title).toBe("Alex");
  });

  // The real client defers the join until the session is read
  // (`ensureRealtimeAuth`); an unmount before that settles must not subscribe afterwards.
  it("never subscribes when unmounted before the session check settles", async () => {
    let settle: () => void = () => undefined;
    const session = new Promise<{ data: { session: null } }>((resolve) => {
      settle = () => resolve({ data: { session: null } });
    });
    const client = realtime.client as typeof realtime.client & {
      auth?: { getSession: () => typeof session };
    };
    client.auth = { getSession: () => session };
    try {
      const { unmount } = renderHook(() => useLiveGraph(initialSnapshot()));
      expect(realtime.state.channelNames).toHaveLength(0);
      unmount();
      await act(async () => {
        settle();
        await session;
      });
      expect(realtime.state.channelNames).toHaveLength(0);
      expect(refresh).not.toHaveBeenCalled();
    } finally {
      delete client.auth;
    }
  });

  it("removes the channel on unmount and ignores late events", () => {
    const initial = initialSnapshot();
    const { result, unmount } = renderHook(() => useLiveGraph(initial));
    const handler = realtime.state.handlers.get("tasks");
    const subscribeCallback = realtime.state.subscribeCallback;
    const before = result.current.snapshot;

    unmount();
    expect(realtime.state.removed).toBe(1);

    act(() => {
      handler?.({
        eventType: "INSERT",
        schema: "public",
        table: "tasks",
        new: { ...makeTask({ id: taskId(5), project_id: A }) },
      });
      subscribeCallback?.("CLOSED");
    });

    expect(result.current.snapshot).toBe(before);
  });

  // A tag is a canvas node, so it has to arrive on the same channel as everything else.
  it("applies tag and project_tag events on the same channel", () => {
    const initial = initialSnapshot();
    const { result } = renderHook(() => useLiveGraph(initial));
    pushStatus("SUBSCRIBED");

    emit("tags", {
      eventType: "UPDATE",
      schema: "public",
      table: "tags",
      new: { ...makeTag({ id: TAG, name: "Clientes", slug: "cliente", colour: "orange" }) },
    });
    expect(result.current.snapshot.tags[0]?.colour).toBe("orange");

    emit("project_tags", {
      eventType: "INSERT",
      schema: "public",
      table: "project_tags",
      new: { ...makeProjectTag(B, TAG) },
    });
    expect(result.current.snapshot.projectTags).toHaveLength(2);

    // The composite primary key is the whole replica identity of a delete.
    emit("project_tags", {
      eventType: "DELETE",
      schema: "public",
      table: "project_tags",
      old: { project_id: A, tag_id: TAG },
    });
    expect(result.current.snapshot.projectTags.map((link) => link.project_id)).toEqual([B]);
    expect(result.current.lastEventAt).toBeTypeOf("number");
  });
});

/**
 * A board card carries its own position and its own membership rows, so both tables are
 * in the publication (`20260916000021_boards.sql`) and both have to reach this hook, or a board
 * moved or re-grouped in one tab would sit stale in another.
 */
describe("useLiveGraph — boards", () => {
  it("applies a board rename delivered over Realtime", () => {
    // `initial` must be a stable reference — see the hook's own contract.
    const initial = initialSnapshot();
    const { result } = renderHook(() => useLiveGraph(initial));

    act(() => {
      emit("boards", {
        eventType: "UPDATE",
        schema: "public",
        table: "boards",
        new: { ...makeBoard({ id: BOARD, title: "Studio PT", slug: "studio" }) },
      });
    });

    expect(result.current.snapshot.boards[0]?.title).toBe("Studio PT");
    expect(result.current.lastEventAt).not.toBeNull();
  });

  it("applies a membership delete keyed on the composite pair", () => {
    const initial = initialSnapshot();
    const { result } = renderHook(() => useLiveGraph(initial));

    act(() => {
      emit("board_projects", {
        eventType: "DELETE",
        schema: "public",
        table: "board_projects",
        old: { board_id: BOARD, project_id: A },
      });
    });

    expect(result.current.snapshot.boardProjects).toEqual([]);
    // The card itself survives losing its last member.
    expect(result.current.snapshot.boards).toHaveLength(1);
  });
});

/**
 * `regions` joined `supabase_realtime` in `20260916000023_regions.sql`. A region is
 * dragged, resized and re-tinted constantly, so a tab that did not hear about it would paint the
 * backdrop in the wrong place — which is worse than a stale node, because it is *under* the graph.
 */
describe("useLiveGraph — regions", () => {
  it("applies a region UPDATE (geometry and tint) from another tab", () => {
    const initial = initialSnapshot();
    const { result } = renderHook(() => useLiveGraph(initial));

    emit("regions", {
      eventType: "UPDATE",
      schema: "public",
      table: "regions",
      new: { ...makeRegion({ id: REGION, title: "Studio PT", x: 40, opacity: 0.4 }) },
    });

    expect(result.current.snapshot.regions).toHaveLength(1);
    expect(result.current.snapshot.regions[0]?.title).toBe("Studio PT");
    expect(result.current.snapshot.regions[0]?.x).toBe(40);
    expect(result.current.snapshot.regions[0]?.opacity).toBe(0.4);
  });

  it("inserts a new region in paint order and removes a deleted one", () => {
    const initial = initialSnapshot();
    const { result } = renderHook(() => useLiveGraph(initial));

    // z_index -1 sorts *behind* the region already there, whatever order it arrived in.
    emit("regions", {
      eventType: "INSERT",
      schema: "public",
      table: "regions",
      new: { ...makeRegion({ id: regionId(2), title: "Interno", z_index: -1 }) },
    });
    expect(result.current.snapshot.regions.map((region) => region.title)).toEqual([
      "Interno",
      "Studio",
    ]);

    emit("regions", {
      eventType: "DELETE",
      schema: "public",
      table: "regions",
      old: { id: REGION },
    });
    expect(result.current.snapshot.regions.map((region) => region.id)).toEqual([regionId(2)]);
  });

  it("leaves the snapshot alone when a delete names a region it does not hold", () => {
    const initial = initialSnapshot();
    const { result } = renderHook(() => useLiveGraph(initial));
    const before = result.current.snapshot;

    emit("regions", {
      eventType: "DELETE",
      schema: "public",
      table: "regions",
      old: { id: regionId(9) },
    });

    expect(result.current.snapshot).toBe(before);
  });
});

/**
 * A server read is the truth; a kept change only bridges the reads that
 * were already in flight when it arrived. Each case below failed on the counted-queue +
 * `replayPlan` version (7c49892).
 */
describe("useLiveGraph — kept changes are bounded", () => {
  const mount = (initial: GraphSnapshot = initialSnapshot()) => {
    const hook = renderHook((snapshot: GraphSnapshot) => useLiveGraph(snapshot), {
      initialProps: initial,
    });
    return { ...hook, initial };
  };

  // The delegated reviewer's reproduction (Sequence B): a kept region UPDATE, the socket drops,
  // the region is deleted elsewhere (never delivered), and every later read lacks it.
  it("channel error, then reads without the row: the row stays gone, across three reads", () => {
    const { result, rerender, initial } = mount();
    pushStatus("SUBSCRIBED");
    const inFlight = ask(); // a read asked before the change, still on its way
    emit("regions", {
      eventType: "UPDATE",
      schema: "public",
      table: "regions",
      new: { ...makeRegion({ id: REGION, title: "Studio", x: 40 }) },
    });
    expect(result.current.snapshot.regions[0]?.x).toBe(40);
    pushStatus("CHANNEL_ERROR");

    const withoutRegion = makeSnapshot({ ...initial, regions: [] });
    for (const request of [inFlight, ask(), ask()]) {
      rerender(answer(withoutRegion, request));
      expect(result.current.snapshot.regions).toEqual([]);
    }
  });

  // Sequence A, with the socket up: a kept link change and a newer read that no longer has it.
  it("with the channel live, a read asked after a kept link change is the truth", () => {
    const { result, rerender, initial } = mount();
    pushStatus("SUBSCRIBED");
    emit("project_tags", {
      eventType: "INSERT",
      schema: "public",
      table: "project_tags",
      new: { ...makeProjectTag(B, TAG) },
    });
    const linkedToB = () =>
      result.current.snapshot.projectTags.some((link) => link.project_id === B);
    expect(linkedToB()).toBe(true);

    // Unlinked elsewhere; three reads asked after the INSERT all lack the link.
    for (let read = 0; read < 3; read += 1) {
      const fresh = answer(makeSnapshot({ ...initial }), ask());
      rerender(fresh);
      expect(linkedToB()).toBe(false);
      expect(result.current.snapshot).toBe(fresh);
    }
  });

  it("the version committed last stays, even after the earlier one was let go", () => {
    const { result, rerender, initial } = mount();
    pushStatus("SUBSCRIBED");
    const base = initial.tasks[0]!;
    // The owner's write started later and committed first; the agent's started first, committed last.
    const byOwner = { ...base, title: "Alex", updated_at: "2026-11-14T10:00:00.050Z" };
    const byAgent = { ...base, title: "agente", updated_at: "2026-11-14T10:00:00.000Z" };
    emit("tasks", { eventType: "UPDATE", schema: "public", table: "tasks", new: { ...byOwner } });
    rerender(answer(makeSnapshot({ ...initial, tasks: [byOwner] }), ask())); // The owner's action read
    const between = ask(); // a second action: its server read falls between the two commits
    emit("tasks", { eventType: "UPDATE", schema: "public", table: "tasks", new: { ...byAgent } });
    rerender(answer(makeSnapshot({ ...initial, tasks: [byOwner] }), between));

    expect(result.current.snapshot.tasks[0]?.title).toBe("agente");
  });

  it("a task moved into a project the read could not see yet stays on screen", () => {
    const { result, rerender, initial } = mount();
    pushStatus("SUBSCRIBED");
    const request = ask();
    const C = projectId(3);
    const moved = { ...initial.tasks[0]!, project_id: C, updated_at: "2026-11-14T10:00:01.000Z" };
    const other = makeTask({ id: taskId(9), project_id: A, title: "Outra" });
    emit("projects", {
      eventType: "INSERT",
      schema: "public",
      table: "projects",
      new: { ...makeProject({ id: C, slug: "gamma" }) },
    });
    emit("tasks", { eventType: "UPDATE", schema: "public", table: "tasks", new: { ...moved } });
    emit("tasks", { eventType: "INSERT", schema: "public", table: "tasks", new: { ...other } });

    // getGraph's projects query ran before C committed and its tasks query after `other`: the
    // moved task was filtered out with C, while `other` is there.
    rerender(answer(makeSnapshot({ ...initial, tasks: [other] }), request));

    const task = result.current.snapshot.tasks.find((row) => row.id === moved.id);
    expect(task?.project_id).toBe(C);
    expect(result.current.snapshot.projects.map((project) => project.id)).toContain(C);
  });

  // Nothing depends on how Next queues router actions: a read from elsewhere (an action's
  // revalidate) lands first, then the catch-up asked before it.
  it("a read asked earlier that lands after a later one changes nothing", () => {
    const { result, rerender, initial } = mount();
    pushStatus("SUBSCRIBED");
    const catchUp = ask();
    const late = makeTask({ id: taskId(4), project_id: A, title: "Chegou entre leituras" });
    emit("tasks", { eventType: "INSERT", schema: "public", table: "tasks", new: { ...late } });
    const action = ask();

    rerender(answer(makeSnapshot({ ...initial, tasks: [...initial.tasks, late] }), action));
    const shown = result.current.snapshot;
    rerender(answer(makeSnapshot({ ...initial }), catchUp));

    expect(result.current.snapshot).toBe(shown);
    expect(result.current.snapshot.tasks.map((task) => task.id)).toContain(late.id);
  });

  // The canvas at 10:08, a task completed at 10:09, a palette push at 10:10, then Back: the
  // router restores the payload it rendered at 10:08.
  it("a back/forward restore of an older snapshot changes nothing", () => {
    const { result, rerender, initial } = mount(answer(initialSnapshot(), ask()));
    pushStatus("SUBSCRIBED");
    const done = { ...initial.tasks[0]!, status: "done" as const };
    emit("tasks", { eventType: "UPDATE", schema: "public", table: "tasks", new: { ...done } });
    rerender(answer(makeSnapshot({ ...initial, tasks: [done] }), ask())); // the push's read
    const shown = result.current.snapshot;

    rerender(initial); // Back: the 10:08 payload
    expect(result.current.snapshot).toBe(shown);
    expect(result.current.snapshot.tasks[0]?.status).toBe("done");
  });

  it("of two versions written in the same millisecond, the one delivered last stays", () => {
    const { result, rerender, initial } = mount();
    pushStatus("SUBSCRIBED");
    const request = ask();
    const base = initial.tasks[0]!;
    const v1 = { ...base, title: "v1", updated_at: "2026-11-14T10:00:00.123456+00:00" };
    const v2 = { ...base, title: "v2", updated_at: "2026-11-14T10:00:00.123789+00:00" };
    emit("tasks", { eventType: "UPDATE", schema: "public", table: "tasks", new: { ...v1 } });
    emit("tasks", { eventType: "UPDATE", schema: "public", table: "tasks", new: { ...v2 } });

    rerender(answer(makeSnapshot({ ...initial, tasks: [v1] }), request)); // the read holds v1
    expect(result.current.snapshot.tasks[0]?.title).toBe("v2");
  });

  it("at most MAX_KEPT_CHANGES are kept, the newest", () => {
    expect(MAX_KEPT_CHANGES).toBe(200);
    const { result, rerender, initial } = mount();
    pushStatus("SUBSCRIBED");
    const request = ask();
    const burst = 250;
    for (let n = 0; n < burst; n += 1) {
      const task = makeTask({ id: taskId(100 + n), project_id: A, title: `t${n}` });
      emit("tasks", { eventType: "INSERT", schema: "public", table: "tasks", new: { ...task } });
    }
    rerender(answer(makeSnapshot({ ...initial }), request)); // asked before the whole burst

    const ids = new Set(result.current.snapshot.tasks.map((task) => task.id));
    expect(ids.size).toBe(1 + MAX_KEPT_CHANGES);
    expect(ids.has(taskId(100))).toBe(false);
    expect(ids.has(taskId(100 + burst - 1))).toBe(true);
  });

  it("a kept change older than MAX_KEPT_AGE_MS is let go", () => {
    vi.useFakeTimers();
    try {
      const { result, rerender, initial } = mount();
      pushStatus("SUBSCRIBED");
      const request = ask();
      const old = makeTask({ id: taskId(4), project_id: A, title: "Há muito" });
      emit("tasks", { eventType: "INSERT", schema: "public", table: "tasks", new: { ...old } });
      act(() => vi.advanceTimersByTime(MAX_KEPT_AGE_MS + 1));

      rerender(answer(makeSnapshot({ ...initial }), request)); // landing more than 30 s later
      expect(result.current.snapshot.tasks.map((task) => task.id)).not.toContain(old.id);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a change that could not be marked (no cookie) is put back on the next read and let go by it", () => {
    Object.defineProperty(document, "cookie", {
      configurable: true,
      get: () => "",
      set: () => undefined,
    });
    try {
      const { result, rerender, initial } = mount();
      pushStatus("SUBSCRIBED");
      const late = makeTask({ id: taskId(4), project_id: A, title: "Sem marca" });
      emit("tasks", { eventType: "INSERT", schema: "public", table: "tasks", new: { ...late } });
      const ids = () => result.current.snapshot.tasks.map((task) => task.id);

      rerender(answer(makeSnapshot({ ...initial }), ask()));
      expect(ids()).toContain(late.id);
      const next = answer(makeSnapshot({ ...initial }), ask());
      rerender(next);
      expect(result.current.snapshot).toBe(next);
    } finally {
      delete (document as { cookie?: string }).cookie;
    }
  });
});

/**
 * Properties over random sequences of commits (delivered while the channel
 * is live, missed while it is not), status changes, reads asked, and reads landing in any order.
 * The "database" is three task titles, one tag link and one region.
 */
describe("useLiveGraph — properties", () => {
  type Db = {
    readonly titles: readonly string[];
    readonly linked: boolean;
    readonly region: boolean;
  };
  type Pending = Request & { readonly from: number };
  const TASK_IDS = [taskId(1), taskId(2), taskId(3)];
  const START: Db = { titles: ["t1", "t2", "t3"], linked: false, region: true };

  /** mulberry32: a small seeded PRNG, so a failing seed can be replayed. */
  const random = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const rowsOf = (db: Db): GraphSnapshot =>
    makeSnapshot({
      projects: [makeProject({ id: A, slug: "alpha" }), makeProject({ id: B, slug: "beta" })],
      tasks: TASK_IDS.map((id, index) => makeTask({ id, project_id: A, title: db.titles[index] })),
      tags: [makeTag({ id: TAG, name: "Cliente", slug: "cliente" })],
      projectTags: db.linked ? [makeProjectTag(B, TAG)] : [],
      regions: db.region ? [makeRegion({ id: REGION, title: "Studio" })] : [],
    });

  const shownAs = (snapshot: GraphSnapshot): Db => ({
    titles: TASK_IDS.map((id) => snapshot.tasks.find((task) => task.id === id)?.title ?? "?"),
    linked: snapshot.projectTags.some((link) => link.project_id === B && link.tag_id === TAG),
    region: snapshot.regions.some((region) => region.id === REGION),
  });

  const run = (seed: number, options: { readonly drops: boolean }): void => {
    const next = random(seed);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
    realtime.reset();
    document.cookie = `${LIVE_MARK_COOKIE}=; max-age=0; path=/`;

    const history: Db[] = [START];
    const db = () => history[history.length - 1]!;
    const first = answer(rowsOf(START), ask());
    const { result, rerender, unmount } = renderHook(
      (snapshot: GraphSnapshot) => useLiveGraph(snapshot),
      { initialProps: first },
    );
    pushStatus("SUBSCRIBED");
    let live = true;
    let adoptedReadAt = first.readAt;
    let lastDelivered: number | null = null;
    const pending: Pending[] = [];

    const commit = (): void => {
      const before = db();
      const kind = pick(["title", "title", "link", "region"] as const);
      let after: Db = before;
      if (kind === "title") {
        const index = Math.floor(next() * TASK_IDS.length);
        const titles = [...before.titles];
        titles[index] = `v${history.length}`;
        after = { ...before, titles };
      } else if (kind === "link") after = { ...before, linked: !before.linked };
      else after = { ...before, region: !before.region };
      history.push(after);
      if (!live) return; // missed: committed while the socket was down, never delivered
      if (kind === "title") {
        const index = after.titles.findIndex((title, at) => title !== before.titles[at]);
        const row = makeTask({ id: TASK_IDS[index]!, project_id: A, title: after.titles[index] });
        emit("tasks", { eventType: "UPDATE", schema: "public", table: "tasks", new: { ...row } });
      } else if (kind === "link") {
        emit(
          "project_tags",
          after.linked
            ? {
                eventType: "INSERT",
                schema: "public",
                table: "project_tags",
                new: { ...makeProjectTag(B, TAG) },
              }
            : {
                eventType: "DELETE",
                schema: "public",
                table: "project_tags",
                old: { project_id: B, tag_id: TAG },
              },
        );
      } else {
        emit(
          "regions",
          after.region
            ? {
                eventType: "INSERT",
                schema: "public",
                table: "regions",
                new: { ...makeRegion({ id: REGION, title: "Studio" }) },
              }
            : { eventType: "DELETE", schema: "public", table: "regions", old: { id: REGION } },
        );
      }
      lastDelivered = currentLiveMark();
    };

    const land = (index: number): void => {
      const [request] = pending.splice(index, 1);
      // The server read the rows at some point between the request and now.
      const at = request!.from + Math.floor(next() * (history.length - request!.from));
      const read = answer(rowsOf(history[at]!), request!);
      rerender(read);
      if (read.readAt < adoptedReadAt) return; // older than the one on screen: set aside
      adoptedReadAt = read.readAt;
      const askedAfterLast =
        lastDelivered === null || (read.liveMark !== null && read.liveMark >= lastDelivered);
      // The truth: a read asked after the last delivery, or any read while the channel is down —
      // what it holds, and nothing painted over it.
      if (askedAfterLast || !live) {
        expect(shownAs(result.current.snapshot)).toEqual(shownAs(read));
        expect(result.current.snapshot).toBe(read);
      }
    };

    for (let step = 0; step < 40; step += 1) {
      const roll = next();
      if (roll < 0.45) commit();
      else if (roll < 0.65) pending.push({ ...ask(), from: history.length - 1 });
      else if (roll < 0.85 || !options.drops) {
        if (pending.length > 0) land(Math.floor(next() * pending.length));
      } else {
        const status = pick(["SUBSCRIBED", "CHANNEL_ERROR", "TIMED_OUT", "CLOSED"] as const);
        pushStatus(status);
        live = status === "SUBSCRIBED";
      }
      // No rollback while nothing was ever missed: the screen is the database.
      if (!options.drops) expect(shownAs(result.current.snapshot)).toEqual(db());
    }

    // Finally a read asked after everything lands, last: the screen is that read, exactly.
    pending.push({ ...ask(), from: history.length - 1 });
    land(pending.length - 1);
    expect(shownAs(result.current.snapshot)).toEqual(db());
    unmount();
  };

  it("with the channel live throughout, every step shows the database and no read rolls it back", () => {
    for (let seed = 1; seed <= 150; seed += 1) run(seed, { drops: false });
  });

  it("with drops and missed changes, a read asked after the last delivery is the screen exactly", () => {
    for (let seed = 1; seed <= 150; seed += 1) run(1_000 + seed, { drops: true });
  });
});
