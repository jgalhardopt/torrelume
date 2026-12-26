import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createClient = vi.fn();
vi.mock("@/lib/supabase/client", () => ({ createClient }));
vi.mock("@/lib/supabase/env", () => ({ hasPublicSupabaseEnv: () => true }));
/** `null` = join at once; a promise = the join waits for the session (the real client). */
const ensureRealtimeAuth = vi.fn((): Promise<void> | null => null);
vi.mock("@/lib/supabase/realtime-auth", () => ({ ensureRealtimeAuth }));
const flags = { realtime: true };
vi.mock("@/lib/flags", () => ({ flags }));

const { useNavCounts, NAV_COUNTS_MIN_INTERVAL_MS, markNavCountsStale } =
  await import("./useNavCounts");

type Counts = { approvals: number; inbox: number; mail?: number; failing?: string };
type Filter = { method: string; args: unknown[] };

/** Head counts per table; records the filters each read applied and the realtime handlers. */
function mockClient(counts: Counts) {
  const handlers: string[] = [];
  const listeners: (() => void)[] = [];
  const reads: { table: string; filters: Filter[] }[] = [];
  const from = vi.fn((table: string) => {
    const read = { table, filters: [] as Filter[] };
    reads.push(read);
    const builder: Record<string, unknown> = {};
    for (const method of ["select", "eq", "is", "gt"]) {
      builder[method] = (...args: unknown[]) => {
        read.filters.push({ method, args });
        return builder;
      };
    }
    builder.then = (resolve: (value: unknown) => unknown) =>
      Promise.resolve(
        counts.failing === table
          ? { count: null, error: { message: "down" } }
          : {
              count:
                table === "approvals"
                  ? counts.approvals
                  : table === "mail_grants"
                    ? (counts.mail ?? 0)
                    : counts.inbox,
              error: null,
            },
      ).then(resolve);
    return builder;
  });
  const channel = {
    on: vi.fn((_type: string, filter: { table: string }, handler: () => void) => {
      handlers.push(filter.table);
      listeners.push(handler);
      return channel;
    }),
    subscribe: vi.fn((callback?: (status: string) => void) => {
      joins.push(callback ?? (() => undefined));
      return channel;
    }),
  };
  const joins: ((status: string) => void)[] = [];
  const topics: string[] = [];
  createClient.mockReturnValue({
    from,
    channel: vi.fn((topic: string) => {
      topics.push(topic);
      return channel;
    }),
    removeChannel: vi.fn(),
  });
  return { handlers, listeners, reads, counts, joins, topics };
}

beforeEach(() => {
  vi.clearAllMocks();
  ensureRealtimeAuth.mockImplementation(() => null);
  flags.realtime = true;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useNavCounts", () => {
  // The async auth path: unmounted before the session check settles, the
  // bar must not join afterwards.
  it("never joins when unmounted before the session check settles", async () => {
    let settle: () => void = () => undefined;
    ensureRealtimeAuth.mockImplementation(() => new Promise<void>((resolve) => (settle = resolve)));
    const mock = mockClient({ approvals: 1, inbox: 1 });
    const { unmount } = renderHook(() =>
      useNavCounts({ pathname: "/", approvals: true, inbox: true }),
    );
    unmount();
    await act(async () => settle());
    expect(mock.topics).toHaveLength(0);
  });

  it("joins once the session check settles while mounted", async () => {
    let settle: () => void = () => undefined;
    ensureRealtimeAuth.mockImplementation(() => new Promise<void>((resolve) => (settle = resolve)));
    const mock = mockClient({ approvals: 1, inbox: 1 });
    renderHook(() => useNavCounts({ pathname: "/", approvals: true, inbox: true }));
    expect(mock.topics).toHaveLength(0);
    await act(async () => settle());
    expect(mock.topics).toHaveLength(1);
  });

  it("reads after mount: the pending approval requests /approvals lists, and the inbox", async () => {
    const mock = mockClient({ approvals: 3, inbox: 2 });
    const { result } = renderHook(() =>
      useNavCounts({ pathname: "/sala", approvals: true, inbox: true }),
    );
    expect(result.current).toEqual({ approvals: null, inbox: null });
    await waitFor(() => expect(result.current).toEqual({ approvals: 3, inbox: 2 }));

    // The page's own rule (`listOpenApprovals`): every approval with decision = 'pending'.
    const approvals = mock.reads.find((read) => read.table === "approvals");
    expect(approvals?.filters).toContainEqual({ method: "eq", args: ["decision", "pending"] });
    expect(approvals?.filters[0]).toEqual({
      method: "select",
      args: ["id", { count: "exact", head: true }],
    });
  });

  it("reads again on a route change", async () => {
    const mock = mockClient({ approvals: 1, inbox: 0 });
    const { result, rerender } = renderHook(
      ({ pathname }) => useNavCounts({ pathname, approvals: true, inbox: false }),
      { initialProps: { pathname: "/sala" } },
    );
    await waitFor(() => expect(result.current.approvals).toBe(1));

    mock.counts.approvals = 0;
    rerender({ pathname: "/approvals" });
    await waitFor(() => expect(result.current.approvals).toBe(0));
    expect(result.current.inbox).toBeNull();
  });

  it("reads again after an approval or a task changes, folded and capped", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const mock = mockClient({ approvals: 0, inbox: 0 });
    const { result } = renderHook(() =>
      useNavCounts({ pathname: "/sala", approvals: true, inbox: false }),
    );
    await waitFor(() => expect(result.current.approvals).toBe(0));
    expect(mock.handlers.sort()).toEqual(["approvals", "tasks"]);
    const before = mock.reads.length;

    mock.counts.approvals = 4;
    act(() => {
      for (const listener of mock.listeners) listener();
      for (const listener of mock.listeners) listener();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NAV_COUNTS_MIN_INTERVAL_MS);
    });
    await waitFor(() => expect(result.current.approvals).toBe(4));
    // One read of the figure: the approvals and the mail requests.
    expect(mock.reads.length).toBe(before + 2);
  });

  it("adds Atlas's mail request waiting for Alex, only while it can be answered", async () => {
    const mock = mockClient({ approvals: 2, inbox: 0, mail: 1 });
    const { result } = renderHook(() =>
      useNavCounts({ pathname: "/sala", approvals: true, inbox: false }),
    );
    await waitFor(() => expect(result.current.approvals).toBe(3));
    const mail = mock.reads.find((read) => read.table === "mail_grants");
    expect(mail?.filters).toContainEqual({ method: "eq", args: ["status", "pending"] });
    expect(mail?.filters.some((f) => f.method === "gt" && f.args[0] === "pending_until")).toBe(
      true,
    );
  });

  it("still shows the approvals when the mail read fails", async () => {
    mockClient({ approvals: 2, inbox: 0, mail: 1, failing: "mail_grants" });
    const { result } = renderHook(() =>
      useNavCounts({ pathname: "/sala", approvals: true, inbox: false }),
    );
    await waitFor(() => expect(result.current.approvals).toBe(2));
  });

  it("shows no figure when a read fails", async () => {
    mockClient({ approvals: 3, inbox: 2, failing: "approvals" });
    const { result } = renderHook(() =>
      useNavCounts({ pathname: "/sala", approvals: true, inbox: true }),
    );
    await waitFor(() => expect(result.current.inbox).toBe(2));
    expect(result.current.approvals).toBeNull();
  });

  it("reads nothing a host already has", () => {
    mockClient({ approvals: 0, inbox: 0 });
    const { result } = renderHook(() =>
      useNavCounts({ pathname: "/", approvals: false, inbox: false }),
    );
    expect(createClient).not.toHaveBeenCalled();
    expect(result.current).toEqual({ approvals: null, inbox: null });
  });

  // A mount of its own topic, a re-read on every join, and on a decision taken here.
  it("gives each mount its own channel topic", () => {
    const mock = mockClient({ approvals: 0, inbox: 0 });
    const first = renderHook(() => useNavCounts({ pathname: "/", approvals: true, inbox: false }));
    first.unmount();
    renderHook(() => useNavCounts({ pathname: "/sala", approvals: true, inbox: false }));
    expect(mock.topics).toHaveLength(2);
    expect(mock.topics[0]).toMatch(/^torrelume:nav-counts:\d+$/);
    expect(mock.topics[1]).not.toBe(mock.topics[0]);
  });

  it("reads again when the channel (re)joins", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const mock = mockClient({ approvals: 1, inbox: 0 });
    const { result } = renderHook(() =>
      useNavCounts({ pathname: "/sala", approvals: true, inbox: false }),
    );
    await waitFor(() => expect(result.current.approvals).toBe(1));

    // A request made while the socket was down: no event, only the join after it.
    mock.counts.approvals = 2;
    act(() => {
      for (const join of mock.joins) join("SUBSCRIBED");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(NAV_COUNTS_MIN_INTERVAL_MS);
    });
    await waitFor(() => expect(result.current.approvals).toBe(2));
  });

  it("reads again at once when a decision on this page marks the figures stale", async () => {
    flags.realtime = false;
    const mock = mockClient({ approvals: 3, inbox: 0 });
    const { result } = renderHook(() =>
      useNavCounts({ pathname: "/approvals", approvals: true, inbox: false }),
    );
    await waitFor(() => expect(result.current.approvals).toBe(3));

    mock.counts.approvals = 2;
    act(() => markNavCountsStale());
    await waitFor(() => expect(result.current.approvals).toBe(2));
  });
});
