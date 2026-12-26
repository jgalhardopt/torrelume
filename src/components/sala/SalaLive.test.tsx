import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const createClient = vi.fn();
vi.mock("@/lib/supabase/client", () => ({ createClient }));
/** `null` = join at once; a promise = the join waits for the session (the real client). */
const ensureRealtimeAuth = vi.fn((): Promise<void> | null => null);
vi.mock("@/lib/supabase/realtime-auth", () => ({ ensureRealtimeAuth }));

const flags = { realtime: true };
vi.mock("@/lib/flags", () => ({ flags }));

/** Records every `postgres_changes` table and handler on the one channel. */
function mockRealtime() {
  const handlers = new Map<string, () => void>();
  let onStatus: (status: string) => void = () => {};
  const channel = {
    on: vi.fn((_type: string, filter: { table: string }, handler: () => void) => {
      handlers.set(filter.table, handler);
      return channel;
    }),
    subscribe: vi.fn((callback: (status: string) => void) => {
      onStatus = callback;
      return channel;
    }),
  };
  const client = { channel: vi.fn(() => channel), removeChannel: vi.fn() };
  createClient.mockReturnValue(client);
  return { handlers, client, status: (value: string) => onStatus(value) };
}

const { SalaLive, MIN_REFRESH_INTERVAL_MS, REFRESH_DELAY_MS } = await import("./SalaLive");

beforeEach(() => {
  vi.clearAllMocks();
  ensureRealtimeAuth.mockImplementation(() => null);
  vi.useFakeTimers();
  flags.realtime = true;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("SalaLive", () => {
  // The async auth path: unmounted before the session check settles, the
  // Sala must not join afterwards (an orphan channel would refresh every page).
  it("never joins when unmounted before the session check settles", async () => {
    let settle: () => void = () => undefined;
    ensureRealtimeAuth.mockImplementation(() => new Promise<void>((resolve) => (settle = resolve)));
    const { client } = mockRealtime();
    const { unmount } = render(<SalaLive />);
    unmount();
    await act(async () => settle());
    expect(client.channel).not.toHaveBeenCalled();
    vi.advanceTimersByTime(MIN_REFRESH_INTERVAL_MS);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("joins once the session check settles while mounted", async () => {
    let settle: () => void = () => undefined;
    ensureRealtimeAuth.mockImplementation(() => new Promise<void>((resolve) => (settle = resolve)));
    const { client } = mockRealtime();
    const { unmount } = render(<SalaLive />);
    expect(client.channel).not.toHaveBeenCalled();
    await act(async () => settle());
    expect(client.channel).toHaveBeenCalledTimes(1);
    unmount();
    expect(client.removeChannel).toHaveBeenCalledTimes(1);
  });

  it("listens on one channel to the four tables the blocks read", () => {
    const { handlers, client } = mockRealtime();
    render(<SalaLive />);
    expect(client.channel).toHaveBeenCalledTimes(1);
    expect(client.channel).toHaveBeenCalledWith(expect.stringMatching(/^torrelume:sala:\d+$/));
    expect([...handlers.keys()].sort()).toEqual([
      "approvals",
      "project_notes",
      "projects",
      "tasks",
    ]);
  });

  it("folds a burst of changes into one refresh of the server render", () => {
    const { handlers } = mockRealtime();
    render(<SalaLive />);
    handlers.get("tasks")?.();
    handlers.get("tasks")?.();
    handlers.get("approvals")?.();
    expect(refresh).not.toHaveBeenCalled();

    vi.advanceTimersByTime(REFRESH_DELAY_MS);
    expect(refresh).toHaveBeenCalledTimes(1);

    // The next change waits out the minimum interval since that refresh.
    handlers.get("projects")?.();
    vi.advanceTimersByTime(MIN_REFRESH_INTERVAL_MS - 1);
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  // A burst lasting a minute used to cost a refresh every 600 ms.
  it("caps a long burst at one refresh per interval and keeps the last change", () => {
    const { handlers } = mockRealtime();
    render(<SalaLive />);
    for (let elapsed = 0; elapsed < 60_000; elapsed += 100) {
      handlers.get("tasks")?.();
      vi.advanceTimersByTime(100);
    }
    const during = refresh.mock.calls.length;
    expect(during).toBeLessThanOrEqual(Math.ceil(60_000 / MIN_REFRESH_INTERVAL_MS) + 1);
    expect(during).toBeGreaterThan(10);

    // The last change of the burst still reaches the screen.
    vi.advanceTimersByTime(MIN_REFRESH_INTERVAL_MS);
    expect(refresh.mock.calls.length).toBe(during + 1);
  });

  // The first join catches up too: the server render was read before the
  // channel listened, so a write in between is only found by reading again.
  it("refreshes after every join, the first one included", () => {
    const { status } = mockRealtime();
    render(<SalaLive />);
    status("SUBSCRIBED");
    vi.advanceTimersByTime(REFRESH_DELAY_MS);
    expect(refresh).toHaveBeenCalledTimes(1);

    status("CHANNEL_ERROR");
    status("SUBSCRIBED");
    vi.advanceTimersByTime(MIN_REFRESH_INTERVAL_MS);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("leaves the channel and drops a pending refresh on unmount", () => {
    const { handlers, client } = mockRealtime();
    const { unmount } = render(<SalaLive />);
    handlers.get("tasks")?.();
    unmount();
    vi.advanceTimersByTime(REFRESH_DELAY_MS);
    expect(refresh).not.toHaveBeenCalled();
    expect(client.removeChannel).toHaveBeenCalledTimes(1);
  });

  it("does not subscribe when the Realtime kill-switch is off", () => {
    const { client } = mockRealtime();
    flags.realtime = false;
    render(<SalaLive />);
    expect(client.channel).not.toHaveBeenCalled();
  });
});
