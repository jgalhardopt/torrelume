import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn(
  async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 204 }),
);
vi.stubGlobal("fetch", fetchMock);

const { ClientErrorListener } = await import("./ClientErrorListener");

beforeEach(() => {
  fetchMock.mockClear();
});

describe("ClientErrorListener", () => {
  it("reports a window error event", () => {
    render(<ClientErrorListener />);

    window.dispatchEvent(new ErrorEvent("error", { error: new Error("window boom") }));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const call = fetchMock.mock.calls[0];
    expect(call?.[0]).toBe("/api/log");
    expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({
      event: "window.error",
      message: "window boom",
    });
  });
});
