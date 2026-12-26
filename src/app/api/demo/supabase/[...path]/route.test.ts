// @vitest-environment node
import { MAX_BODY_BYTES } from "@/lib/demo/constants";

const demoFetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json([]));
vi.mock("@/lib/demo/store/fetch", () => ({ demoFetch }));
vi.mock("@/lib/demo/flag", () => ({ DEMO_MODE: true, DEMO_SUPABASE_URL: "https://demo.invalid" }));

const { GET, POST } = await import("./route");

const URL_HERE = "http://demo.test/api/demo/supabase/rest/v1/tasks";

/** A body sent in chunks: no Content-Length, and `sent` says how much of it was asked for. */
function chunked(total: number) {
  const state = { sent: 0 };
  const chunk = new Uint8Array(64 * 1024).fill(0x20);
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.sent >= total) return controller.close();
      state.sent += chunk.byteLength;
      controller.enqueue(chunk);
    },
  });
  const request = new Request(URL_HERE, { method: "POST", body, duplex: "half" } as RequestInit);
  return { request, state };
}

beforeEach(() => demoFetch.mockClear());

describe("/api/demo/supabase", () => {
  it("stops reading a chunked body at the cap", async () => {
    const { request, state } = chunked(64 * 1024 * 1024);
    expect(request.headers.get("content-length")).toBeNull();
    expect((await POST(request)).status).toBe(413);
    expect(state.sent).toBeLessThan(MAX_BODY_BYTES + 4 * 64 * 1024);
    expect(demoFetch).not.toHaveBeenCalled();
  });

  it("refuses a declared length over the cap without reading", async () => {
    const request = new Request(URL_HERE, {
      method: "POST",
      headers: { "content-length": String(MAX_BODY_BYTES + 1) },
      body: "{}",
    });
    expect((await POST(request)).status).toBe(413);
  });

  it("passes on a body that fits, and a read without one", async () => {
    await POST(new Request(URL_HERE, { method: "POST", body: '{"title":"x"}' }));
    expect(demoFetch.mock.lastCall?.[1].body).toBe('{"title":"x"}');
    await GET(new Request(`${URL_HERE}?select=id`));
    expect(demoFetch.mock.lastCall?.[0]).toBe("https://demo.invalid/rest/v1/tasks?select=id");
    expect(demoFetch.mock.lastCall?.[1].body).toBeUndefined();
  });
});
