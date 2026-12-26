import { beforeEach, describe, expect, it, vi } from "vitest";

const getAdminUser = vi.fn();
vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));

import type { EventLister } from "./today";

const { loadToday } = await import("./today");

const NOW = new Date("2026-12-12T11:00:00Z");

const row = (over: Record<string, unknown>) => ({
  id: "e1",
  title: "Reunião",
  starts_at: "2026-12-12T10:30:00Z",
  ends_at: "2026-12-12T11:30:00Z",
  all_day: false,
  location: null,
  status: "scheduled",
  task_id: null,
  ...over,
});

beforeEach(() => {
  getAdminUser.mockReset().mockResolvedValue({ id: "u1", email: "admin@example.com" });
});

describe("loadToday", () => {
  it("reads nothing without an admin session (the read uses the service role)", async () => {
    getAdminUser.mockResolvedValue(null);
    const list = vi.fn() as unknown as EventLister;
    expect(await loadToday(NOW, list)).toEqual({ ok: false });
    expect(list).not.toHaveBeenCalled();
  });

  it("asks for the Lisbon day and builds the briefing's agenda (cancelled left out)", async () => {
    const list = vi.fn(async () => ({
      ok: true as const,
      events: [row({}), row({ id: "x", status: "cancelled" })],
    })) as unknown as EventLister;
    const result = await loadToday(NOW, list);
    expect(list).toHaveBeenCalledWith({
      from: "2026-12-12T00:00:00.000Z",
      to: "2026-12-13T00:00:00.000Z",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.date).toBe("2026-12-12");
      expect(result.data.events.map((e) => e.id)).toEqual(["e1"]);
    }
  });

  it("is the error state when the read fails or throws, never an empty day", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = vi.fn(async () => ({
      ok: false as const,
      error: { code: "db_error", message: "boom" },
    })) as unknown as EventLister;
    expect(await loadToday(NOW, failing)).toEqual({ ok: false });
    const throwing = vi.fn(async () => {
      throw new Error("no client");
    }) as unknown as EventLister;
    expect(await loadToday(NOW, throwing)).toEqual({ ok: false });
  });
});
