/**
 * @vitest-environment node
 *
 * The briefing's read names the instance's time zone, so "refused attempts yesterday" is the owner's day
 * (migration 20261226000140). Without the parameter the database counts the UTC day.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));

const { loadSentinelaSection } = await import("./deps");

afterEach(() => vi.unstubAllEnvs());

describe("loadSentinelaSection", () => {
  it("passes the instance's time zone, and null data is no section", async () => {
    vi.stubEnv("APP_TIMEZONE", "America/New_York");
    const rpc = vi.fn(async () => ({ data: null, error: null }));
    const now = new Date("2026-11-12T03:00:00Z");
    expect(await loadSentinelaSection({ rpc } as never, now)).toBeNull();
    expect(rpc).toHaveBeenCalledWith("sentinel_briefing", {
      p_now: "2026-11-12T03:00:00.000Z",
      p_time_zone: "America/New_York",
    });
  });
});
