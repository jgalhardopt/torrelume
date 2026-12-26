/**
 * `subscribeProjectNotes`. The Supabase browser client is mocked down to the two calls
 * the helper makes (`channel(...).on(...).subscribe(...)` and `removeChannel`), so the test can
 * assert the *filter* — the thing that keeps one panel from receiving another project's notes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const removeChannel = vi.fn();
const on = vi.fn();
const subscribe = vi.fn();
const channel = vi.fn();
const createClient = vi.fn();

vi.mock("@/lib/supabase/client", () => ({ createClient }));

const { subscribeProjectNotes } = await import("./live");

const PROJECT = "11111111-1111-4111-8111-111111111111";

type Handler = (payload: Record<string, unknown>) => void;

let handler: Handler;
let statusCallback: (status: string) => void;

function note(overrides: Record<string, unknown> = {}) {
  return { id: "aaaa", project_id: PROJECT, body_md: "olá", ...overrides };
}

beforeEach(() => {
  vi.clearAllMocks();

  const built = { on, subscribe };
  on.mockImplementation((_event: string, _filter: unknown, fn: Handler) => {
    handler = fn;
    return built;
  });
  subscribe.mockImplementation((fn: (status: string) => void) => {
    statusCallback = fn;
    return "channel";
  });
  channel.mockReturnValue(built);
  createClient.mockReturnValue({ channel, removeChannel });
});

describe("subscribeProjectNotes", () => {
  it("filters server-side on the project id and names the channel after it", () => {
    subscribeProjectNotes(PROJECT, {});

    expect(channel).toHaveBeenCalledWith(
      expect.stringMatching(new RegExp(`^torrelume:notes:${PROJECT}:\\d+$`)),
    );
    expect(on).toHaveBeenCalledWith(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "project_notes",
        filter: `project_id=eq.${PROJECT}`,
      },
      expect.any(Function),
    );
  });

  it("routes INSERT, UPDATE and DELETE to their handlers", () => {
    const onInsert = vi.fn();
    const onUpdate = vi.fn();
    const onDelete = vi.fn();
    subscribeProjectNotes(PROJECT, { onInsert, onUpdate, onDelete });

    handler({ eventType: "INSERT", new: note() });
    handler({ eventType: "UPDATE", new: note({ body_md: "editado" }) });
    // The replica identity is the primary key, so a DELETE carries `{ id }` and nothing else.
    handler({ eventType: "DELETE", old: { id: "aaaa" } });

    expect(onInsert).toHaveBeenCalledWith(expect.objectContaining({ id: "aaaa" }));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ body_md: "editado" }));
    expect(onDelete).toHaveBeenCalledWith("aaaa");
  });

  it("ignores a payload that is not a row", () => {
    const onInsert = vi.fn();
    const onDelete = vi.fn();
    subscribeProjectNotes(PROJECT, { onInsert, onDelete });

    handler({ eventType: "INSERT", new: {} });
    handler({ eventType: "DELETE", old: {} });

    expect(onInsert).not.toHaveBeenCalled();
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("reports the subscription status", () => {
    const onStatus = vi.fn();
    subscribeProjectNotes(PROJECT, { onStatus });

    statusCallback("SUBSCRIBED");
    statusCallback("CHANNEL_ERROR");
    statusCallback("TIMED_OUT");

    expect(onStatus.mock.calls.map(([status]) => status)).toEqual([
      "live",
      "error",
      "reconnecting",
    ]);
  });

  it("stops delivering after unsubscribe and removes the channel", () => {
    const onInsert = vi.fn();
    const unsubscribe = subscribeProjectNotes(PROJECT, { onInsert });

    unsubscribe();
    handler({ eventType: "INSERT", new: note() });

    expect(removeChannel).toHaveBeenCalledWith("channel");
    expect(onInsert).not.toHaveBeenCalled();
  });
  // The real client reads the session before joining; a panel closed before
  // that settles must not join afterwards.
  it("never joins when unsubscribed before the session check settles", async () => {
    let settle: () => void = () => undefined;
    const session = new Promise<{ data: { session: null } }>((resolve) => {
      settle = () => resolve({ data: { session: null } });
    });
    createClient.mockReturnValue({ channel, removeChannel, auth: { getSession: () => session } });

    const unsubscribe = subscribeProjectNotes(PROJECT, {});
    expect(channel).not.toHaveBeenCalled();
    unsubscribe();
    settle();
    // The join waits on a short promise chain (session, then setAuth); let it all run.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(channel).not.toHaveBeenCalled();
  });

  it("joins once the session check settles while still subscribed", async () => {
    let settle: () => void = () => undefined;
    const session = new Promise<{ data: { session: null } }>((resolve) => {
      settle = () => resolve({ data: { session: null } });
    });
    createClient.mockReturnValue({ channel, removeChannel, auth: { getSession: () => session } });

    const unsubscribe = subscribeProjectNotes(PROJECT, {});
    settle();
    // The join waits on a short promise chain (session, then setAuth); let it all run.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(channel).toHaveBeenCalledTimes(1);
    unsubscribe();
    expect(removeChannel).toHaveBeenCalledTimes(1);
  });
});
