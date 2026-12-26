import { beforeEach, describe, expect, it, vi } from "vitest";

const createClient = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient }));

const { loadFirstSteps } = await import("./first-steps");

/** Each table answers with `rows` rows (`limit(1)`), or with an error. */
function tables(rows: Readonly<Record<string, number | "error">>) {
  createClient.mockResolvedValue({
    from: (table: string) => ({
      select: () => ({
        limit: async () => {
          const count = rows[table] ?? 0;
          return count === "error"
            ? { data: null, error: { message: `${table} is down` } }
            : { data: Array.from({ length: count }, () => ({ id: "x" })), error: null };
        },
      }),
    }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("loadFirstSteps", () => {
  it("has everything to do on an empty database", async () => {
    tables({});
    expect(await loadFirstSteps()).toEqual({ project: false, task: false, key: false });
  });

  it("ticks what exists and ends once the three do", async () => {
    tables({ projects: 1, tasks: 1 });
    expect(await loadFirstSteps()).toEqual({ project: true, task: true, key: false });
    tables({ projects: 1, tasks: 1, api_keys: 1 });
    expect(await loadFirstSteps()).toBeNull();
  });

  it("shows nothing rather than a guess when a read fails", async () => {
    tables({ api_keys: "error" });
    expect(await loadFirstSteps()).toBeNull();
    createClient.mockRejectedValue(new Error("no client"));
    expect(await loadFirstSteps()).toBeNull();
  });
});
