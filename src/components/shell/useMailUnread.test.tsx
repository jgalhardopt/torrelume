import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MAIL_UNREAD_URL, markMailUnreadStale, unreadTotal, useMailUnread } from "./useMailUnread";

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(...bodies: unknown[]) {
  const fetchMock = vi.fn(async () => {
    const body = bodies.length > 1 ? bodies.shift() : bodies[0];
    if (body instanceof Error) throw body;
    return new Response(JSON.stringify(body), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("unreadTotal", () => {
  it("takes the total of a good answer and nothing else", () => {
    expect(unreadTotal({ ok: true, total: 4 })).toBe(4);
    expect(unreadTotal({ ok: true, total: 0 })).toBe(0);
    expect(unreadTotal({ ok: false, total: 4 })).toBeNull();
    expect(unreadTotal({ ok: true, total: -1 })).toBeNull();
    expect(unreadTotal({ ok: true, total: "4" })).toBeNull();
    expect(unreadTotal(null)).toBeNull();
  });
});

describe("useMailUnread", () => {
  it("reads the figure after paint and again when the Correio says it changed", async () => {
    const fetchMock = stubFetch({ ok: true, total: 5 }, { ok: true, total: 4 });
    const { result } = renderHook(() => useMailUnread(true, "/sala"));
    await waitFor(() => expect(result.current.total).toBe(5));
    expect(fetchMock).toHaveBeenCalledWith(MAIL_UNREAD_URL, expect.anything());

    act(() => markMailUnreadStale());
    await waitFor(() => expect(result.current.total).toBe(4));
  });

  it("says when there is no mail account, and only then", async () => {
    stubFetch({ ok: true, total: 0, accounts: [], failed: [] });
    const none = renderHook(() => useMailUnread(true, "/sala"));
    expect(none.result.current.setUp).toBe(true);
    await waitFor(() => expect(none.result.current).toEqual({ total: 0, setUp: false }));

    // An account that did not answer is an account.
    stubFetch({ ok: true, total: 0, accounts: [], failed: [{ id: "a", label: "Work" }] });
    const failing = renderHook(() => useMailUnread(true, "/sala"));
    await waitFor(() => expect(failing.result.current).toEqual({ total: 0, setUp: true }));
  });

  it("reads again on a route change", async () => {
    const fetchMock = stubFetch({ ok: true, total: 1 });
    const { rerender } = renderHook(({ path }) => useMailUnread(true, path), {
      initialProps: { path: "/correio" },
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    rerender({ path: "/sala" });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });

  it("is null when the read fails, and reads nothing when disabled", async () => {
    stubFetch(new Error("offline"));
    const { result } = renderHook(() => useMailUnread(true, "/sala"));
    await waitFor(() => expect(result.current.total).toBeNull());

    const fetchMock = stubFetch({ ok: true, total: 2 });
    const off = renderHook(() => useMailUnread(false, "/sala"));
    expect(off.result.current.total).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
