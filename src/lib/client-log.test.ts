import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn(
  async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 204 }),
);
vi.stubGlobal("fetch", fetchMock);

beforeEach(() => {
  fetchMock.mockClear();
  vi.resetModules();
});

async function load() {
  return (await import("./client-log")).reportClientError;
}

describe("reportClientError", () => {
  it("posts the message to /api/log", async () => {
    const report = await load();

    report(new Error("boom"), { event: "route.error", route: "/" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const call = fetchMock.mock.calls[0];
    expect(call?.[0]).toBe("/api/log");
    expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({
      level: "error",
      event: "route.error",
      message: "boom",
      route: "/",
    });
  });

  it("de-duplicates the same error", async () => {
    const report = await load();

    report(new Error("same"), { event: "route.error" });
    report(new Error("same"), { event: "route.error" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("caps at 8 reports per page load", async () => {
    const report = await load();

    for (let index = 0; index < 20; index += 1) {
      report(new Error(`error ${index}`), { event: "window.error" });
    }

    expect(fetchMock).toHaveBeenCalledTimes(8);
  });

  it("never throws when fetch fails", async () => {
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    const report = await load();

    expect(() => report(new Error("x"), { event: "route.error" })).not.toThrow();
  });
});
