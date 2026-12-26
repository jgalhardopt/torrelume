import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `src/actions/atlas-calls.ts` (ADR-0029 A1 (4), docs/02 §11.4): the admin gate, the
 * columns read (no transcript in the list, no hash on a confirm), and the delete: valid, not
 * admin, an open call refused before and after the DELETE (RLS hides it: no error, no row).
 */
const getAdminUser = vi.fn();
const createClient = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));

const actions = await import("./atlas-calls");

const CALL = "33333333-3333-4333-8333-333333333333";

type Result = { data: unknown; error: { code?: string; message: string } | null };
type Op = {
  table: string;
  select?: string;
  delete?: true;
  eq?: [string, unknown][];
  limit?: number;
};

function mockSupabase(results: Result[]) {
  const queue = [...results];
  const ops: Op[] = [];
  createClient.mockResolvedValue({
    from: vi.fn((table: string) => {
      const current: Op = { table };
      ops.push(current);
      const next = () => queue.shift() ?? { data: null, error: null };
      let pending: Promise<Result> | null = null;
      const settle = () => (pending ??= Promise.resolve(next()));
      const builder: Record<string, unknown> = {
        select: (columns: string) => ((current.select = columns), builder),
        delete: () => ((current.delete = true), builder),
        eq: (c: string, v: unknown) => ((current.eq ??= []).push([c, v]), builder),
        order: () => builder,
        limit: (n: number) => ((current.limit = n), builder),
        maybeSingle: () => settle(),
        then: (resolve: (r: Result) => unknown, reject?: (e: unknown) => unknown) =>
          settle().then(resolve, reject),
      };
      return builder;
    }),
  });
  return ops;
}

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue({ id: "a", email: "a@x.example" });
});

describe("listAtlasCalls", () => {
  it("refuses without an admin session and reads nothing", async () => {
    getAdminUser.mockResolvedValue(null);
    const r = await actions.listAtlasCalls();
    expect(r).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    expect(createClient).not.toHaveBeenCalled();
  });

  it("lists newest first without the transcript, with the tool count and an excerpt", async () => {
    const ops = mockSupabase([
      {
        data: [
          {
            id: CALL,
            started_at: "2026-12-12T10:00:00Z",
            ended_at: "2026-12-12T10:02:02Z",
            seconds: 122,
            end_reason: "hangup",
            cost_eur: 0.021,
            cost_estimated: false,
            tools: [
              {
                at: "2026-12-12T10:00:10Z",
                tool: "criar_tarefa",
                outcome: "confirm",
                confirm_ref: 1,
              },
              {
                at: "2026-12-12T10:00:20Z",
                tool: "criar_tarefa",
                outcome: "result",
                confirm_ref: 1,
              },
            ],
            summary_md: "**Criada** a tarefa.",
          },
        ],
        error: null,
      },
    ]);
    const r = await actions.listAtlasCalls();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.truncated).toBe(false);
    expect(r.calls[0]).toMatchObject({
      id: CALL,
      seconds: 122,
      endReason: "hangup",
      costEur: 0.021,
      toolCount: 1,
      excerpt: "Criada a tarefa.",
    });
    expect(ops[0]?.table).toBe("atlas_calls");
    expect(ops[0]?.select).not.toContain("transcript");
  });

  it("says a failed read in words", async () => {
    mockSupabase([{ data: null, error: { message: "boom" } }]);
    expect(await actions.listAtlasCalls()).toEqual({
      ok: false,
      error: { code: "internal_error", message: "Não foi possível ler as chamadas." },
    });
  });
});

describe("getAtlasCall", () => {
  it("is not_found for an id that is not a uuid, before any read", async () => {
    const r = await actions.getAtlasCall("nope");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("not_found");
    expect(createClient).not.toHaveBeenCalled();
  });

  it("is not_found when RLS returns nothing", async () => {
    mockSupabase([
      { data: null, error: null },
      { data: [], error: null },
      { data: [], error: null },
    ]);
    const r = await actions.getAtlasCall(CALL);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("not_found");
  });

  it("reads the call, its confirmations without hashes and its hand-offs as stored", async () => {
    const marker = "[Atlas leu 1 email — texto não guardado]";
    const ops = mockSupabase([
      {
        data: {
          id: CALL,
          started_at: "2026-12-12T10:00:00Z",
          ended_at: "2026-12-12T10:02:02Z",
          seconds: 122,
          end_reason: "hangup",
          cost_eur: 0.021,
          cost_estimated: false,
          tools: [],
          summary_md: "Resumo.",
          summary_sent_at: null,
          model: "gemini-4-live",
          max_seconds: 1800,
          input_tokens: 1000,
          output_tokens: 200,
          limits: { call_minutes: 30 },
          transcript: [
            { seq: 1, role: "atlas", text: marker, at: "x", handoff_id: "h", redacted: true },
          ],
          transcript_truncated: false,
        },
        error: null,
      },
      { data: [], error: null },
      {
        data: [
          {
            id: "44444444-4444-4444-8444-444444444444",
            kind: "ler_correio",
            request: "filtros",
            status: "done",
            confirm_ref: null,
            result_md: marker,
            error: null,
            started_at: "2026-12-12T10:00:30Z",
            finished_at: "2026-12-12T10:00:50Z",
            delivered_via: "call",
            prompt: null,
          },
        ],
        error: null,
      },
    ]);
    const r = await actions.getAtlasCall(CALL);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.call.transcript[0]?.text).toBe(marker);
    expect(r.call.handoffs[0]?.resultMd).toBe(marker);
    expect(r.call.limits).toEqual({ call_minutes: 30 });
    const confirms = ops.find((op) => op.table === "atlas_call_confirms");
    expect(confirms?.select).not.toMatch(/hash|sha256|args/);
    expect(confirms?.eq).toEqual([["call_id", CALL]]);
  });
});

describe("deleteAtlasCall (A1 (4))", () => {
  it("deletes an ended call under the cookie session (RLS admin_delete)", async () => {
    const ops = mockSupabase([
      { data: { id: CALL, ended_at: "2026-12-12T10:02:02Z", cost_eur: 0.02 }, error: null },
      {
        data: [
          { status: "done", stop_sent_at: null },
          { status: "stopped", stop_sent_at: "2026-12-12T10:02:00Z" },
        ],
        error: null,
      },
      { data: [{ id: CALL }], error: null },
    ]);
    expect(await actions.deleteAtlasCall(CALL)).toEqual({ ok: true });
    expect(ops[1]).toMatchObject({ table: "atlas_call_handoffs", eq: [["call_id", CALL]] });
    expect(ops[2]).toMatchObject({ table: "atlas_calls", delete: true, eq: [["id", CALL]] });
  });

  it("refuses without an admin session and touches nothing", async () => {
    getAdminUser.mockResolvedValue(null);
    const r = await actions.deleteAtlasCall(CALL);
    expect(r).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    expect(createClient).not.toHaveBeenCalled();
  });

  it("refuses an open call in words and never sends the DELETE", async () => {
    const ops = mockSupabase([{ data: { id: CALL, ended_at: null, cost_eur: null }, error: null }]);
    const r = await actions.deleteAtlasCall(CALL);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("call_open");
      expect(r.error.message).toMatch(/ainda está aberta/);
    }
    expect(ops.some((op) => op.delete === true)).toBe(false);
  });

  it("treats a DELETE that RLS let nothing through as refused, never as done", async () => {
    mockSupabase([
      { data: { id: CALL, ended_at: "2026-12-12T10:02:02Z", cost_eur: 0.02 }, error: null },
      { data: [], error: null },
      { data: [], error: null },
    ]);
    const r = await actions.deleteAtlasCall(CALL);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("call_open");
      expect(r.error.message).toBe("A chamada não foi apagada: está aberta ou já não existe.");
    }
  });

  it("refuses a call not yet billed (cost_eur null) and never sends the DELETE", async () => {
    const ops = mockSupabase([
      { data: { id: CALL, ended_at: "2026-12-12T10:02:02Z", cost_eur: null }, error: null },
    ]);
    expect(await actions.deleteAtlasCall(CALL)).toEqual({
      ok: false,
      error: {
        code: "call_unbilled",
        message: "A chamada ainda não foi fechada nas contas; tenta daqui a um minuto.",
      },
    });
    expect(ops.some((op) => op.delete === true)).toBe(false);
  });

  it.each([
    ["running", null],
    ["stopped", null],
  ])("refuses while a hand-off is %s (stop not sent upstream)", async (status, stopSentAt) => {
    const ops = mockSupabase([
      { data: { id: CALL, ended_at: "2026-12-12T10:02:02Z", cost_eur: 0.02 }, error: null },
      {
        data: [
          { status: "done", stop_sent_at: null },
          { status, stop_sent_at: stopSentAt },
        ],
        error: null,
      },
    ]);
    expect(await actions.deleteAtlasCall(CALL)).toEqual({
      ok: false,
      error: {
        code: "handoff_running",
        message: "O Atlas ainda está a trabalhar num pedido desta chamada.",
      },
    });
    expect(ops.some((op) => op.delete === true)).toBe(false);
  });

  it("is not_found for a call that is not there, and validation_failed for a bad id", async () => {
    mockSupabase([{ data: null, error: null }]);
    const missing = await actions.deleteAtlasCall(CALL);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe("not_found");

    const bad = await actions.deleteAtlasCall("x");
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.code).toBe("validation_failed");
  });
});
