/**
 * The reports tab's reads: admin only, the list without bodies, one body scoped to its
 * project.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const getAdminUser = vi.fn();
const createClient = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser, getPerson: getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));

const { getReport, listProjectReports } = await import("./reports");

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.com" };
const PROJECT = "11111111-0000-4000-8000-000000000001";
const REPORT = "dddddddd-0000-4000-8000-000000000001";

const meta = {
  id: REPORT,
  series_id: "dddddddd-0000-4000-8000-0000000000aa",
  version: 1,
  project_id: PROJECT,
  task_id: null,
  title: "Relatório",
  superseded_by: null,
  author_kind: "owner",
  author_agent_id: null,
  author_mandate_id: null,
  created_at: "2026-11-10T19:00:00+00:00",
};

type Result = { data: unknown; error: { message: string } | null };
function chain(result: Result) {
  const calls: { method: string; args: unknown[] }[] = [];
  const q: Record<string, unknown> = { calls };
  for (const m of ["select", "eq", "order", "limit"]) {
    q[m] = (...args: unknown[]) => {
      calls.push({ method: m, args });
      return q;
    };
  }
  q.maybeSingle = async () => result;
  q.then = (resolve: (v: Result) => unknown) => Promise.resolve(result).then(resolve);
  return q as typeof q & { calls: typeof calls };
}

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue(ADMIN);
});

describe("listProjectReports", () => {
  it("lists versions without their bodies", async () => {
    const q = chain({ data: [meta], error: null });
    createClient.mockResolvedValue({ from: vi.fn(() => q) });
    expect(await listProjectReports(PROJECT)).toEqual({
      ok: true,
      reports: [{ ...meta, is_money: false }],
      truncated: false,
    });
    expect(String(q.calls.find((c) => c.method === "select")?.args[0])).not.toContain("body_md");
  });

  it("refuses without an admin session", async () => {
    getAdminUser.mockResolvedValue(null);
    expect(await listProjectReports(PROJECT)).toMatchObject({
      ok: false,
      error: { code: "unauthorized" },
    });
    expect(createClient).not.toHaveBeenCalled();
  });
});

describe("getReport", () => {
  it("reads one version with its body, scoped to the project", async () => {
    const q = chain({ data: { ...meta, body_md: "# Olá" }, error: null });
    createClient.mockResolvedValue({ from: vi.fn(() => q) });
    expect(await getReport(PROJECT, REPORT)).toMatchObject({
      ok: true,
      report: { body_md: "# Olá" },
    });
    expect(q.calls.filter((c) => c.method === "eq").map((c) => c.args)).toEqual([
      ["id", REPORT],
      ["project_id", PROJECT],
    ]);
  });

  it("not found in this project is not_found; bad ids are refused", async () => {
    createClient.mockResolvedValue({ from: vi.fn(() => chain({ data: null, error: null })) });
    expect(await getReport(PROJECT, REPORT)).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    expect(await getReport(PROJECT, "x")).toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
  });
});
