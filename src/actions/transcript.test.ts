import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `src/actions/transcript.ts`: the summary (the model is mocked; the "no model" path),
 * the call it logs (`source = 'transcript'`, the model's words in `ai_summary_md`, the owner's in
 * `summary_md`), and the transcript kept only when the owner ticks it.
 */
const getAdminUser = vi.fn();
const createClient = vi.fn();
const summariseTranscript = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser, getPerson: getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/crm/transcript", () => ({ summariseTranscript }));

const actions = await import("./transcript");

const TOMAS = "22222222-2222-4222-8222-222222222222";
const FENNIMOOR = "44444444-4444-4444-8444-444444444444";
const CALL = "77777777-7777-4777-8777-777777777777";

type Result = { data: unknown; error: { code?: string; message: string } | null };
type Op = { table: string; insert?: unknown; delete?: true; select?: string; eq?: unknown[] };

function mockSupabase(results: Result[]) {
  const queue = [...results];
  const ops: Op[] = [];
  let current: Op = { table: "" };
  const next = (): Result => queue.shift() ?? { data: null, error: null };
  const builder: Record<string, unknown> = {
    insert: (values: unknown) => ((current.insert = values), builder),
    delete: () => ((current.delete = true), builder),
    select: (columns?: string) => ((current.select ??= columns), builder),
    eq: (...args: unknown[]) => ((current.eq = args), builder),
    maybeSingle: () => Promise.resolve(next()),
    then: (resolve: (value: Result) => unknown) => Promise.resolve(next()).then(resolve),
  };
  createClient.mockResolvedValue({
    from: (table: string) => {
      current = { table };
      ops.push(current);
      return builder;
    },
  });
  return ops;
}

const ok = (data: unknown = null): Result => ({ data, error: null });

const call = (over: Record<string, unknown> = {}) => ({
  direction: "out" as const,
  occurred_at: "2026-12-11T09:00:00.000Z",
  duration_min: 12,
  project_id: FENNIMOOR,
  contact_ids: [TOMAS, TOMAS],
  summary: {
    assunto: "Orçamento",
    o_que_se_falou: "Prazos\ne valor.",
    proximo_passo: "Tomas manda o orçamento",
  },
  summary_by: "ai" as const,
  next_step_due: "2026-12-12",
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue({ id: "admin" });
});

describe("the admin gate", () => {
  it.each([
    ["summariseCallTranscript", () => actions.summariseCallTranscript({ text: "x" })],
    ["logTranscriptCall", () => actions.logTranscriptCall(call())],
    ["getCallTranscript", () => actions.getCallTranscript(CALL)],
  ])("%s refuses without an admin session", async (_, run) => {
    getAdminUser.mockResolvedValue(null);
    const ops = mockSupabase([]);
    expect(await run()).toMatchObject({ ok: false, error: { code: "unauthorized" } });
    expect(ops).toHaveLength(0);
    expect(summariseTranscript).not.toHaveBeenCalled();
  });
});

describe("summariseCallTranscript", () => {
  it("answers the model's four parts", async () => {
    summariseTranscript.mockResolvedValue({
      ok: true,
      provider: "deepseek",
      model: "deepseek-flash",
      summary: { assunto: "Orçamento", o_que_se_falou: "Prazos." },
    });
    expect(await actions.summariseCallTranscript({ text: "  Olá  ", person: "Tomas" })).toEqual({
      ok: true,
      model: "deepseek-flash",
      summary: { assunto: "Orçamento", o_que_se_falou: "Prazos." },
    });
    expect(summariseTranscript).toHaveBeenCalledWith("Olá", { context: { person: "Tomas" } });
  });

  it("says so when there is no model, or it failed, so Alex writes the parts", async () => {
    summariseTranscript.mockResolvedValueOnce({ ok: false, reason: "no_llm" });
    expect(await actions.summariseCallTranscript({ text: "Olá" })).toMatchObject({
      ok: false,
      reason: "no_llm",
      message: expect.stringContaining("Definições › Modelos"),
    });
    summariseTranscript.mockRejectedValueOnce(new Error("boom"));
    expect(await actions.summariseCallTranscript({ text: "Olá" })).toMatchObject({
      ok: false,
      reason: "failed",
    });
  });

  it("refuses an empty or too long transcript without calling the model", async () => {
    expect(await actions.summariseCallTranscript({ text: "   " })).toMatchObject({
      error: { code: "validation_failed", message: "Cola a transcrição." },
    });
    expect(await actions.summariseCallTranscript({ text: "x".repeat(100_001) })).toMatchObject({
      error: { code: "validation_failed" },
    });
    expect(summariseTranscript).not.toHaveBeenCalled();
  });
});

describe("logTranscriptCall", () => {
  it("logs a call from a transcript with the model's summary in ai_summary_md, keeping no text", async () => {
    const ops = mockSupabase([ok({ id: CALL }), ok()]);
    expect(await actions.logTranscriptCall(call())).toEqual({ ok: true, id: CALL });
    expect(ops.map((op) => op.table)).toEqual(["interactions", "interaction_contacts"]);
    expect(ops[0]!.insert).toEqual({
      kind: "call",
      direction: "out",
      occurred_at: "2026-12-11T09:00:00.000Z",
      duration_min: 12,
      outcome: "connected",
      subject: "Orçamento",
      ai_summary_md:
        "Assunto: Orçamento\nO que se falou: Prazos e valor.\nDecisões: —\nPróximo passo: Tomas manda o orçamento",
      summary_md: null,
      next_step: "Tomas manda o orçamento",
      next_step_due: "2026-12-12",
      project_id: FENNIMOOR,
      source: "transcript",
      created_by: "owner",
    });
    expect(ops[1]!.insert).toEqual([{ interaction_id: CALL, contact_id: TOMAS }]);
  });

  it("puts the parts Alex wrote in summary_md (D5) and keeps the transcript when he ticks it", async () => {
    const ops = mockSupabase([ok({ id: CALL }), ok(), ok()]);
    await actions.logTranscriptCall(
      call({ summary_by: "owner", keep_transcript: true, transcript: "Olá Tomas." }),
    );
    expect(ops[0]!.insert).toMatchObject({
      ai_summary_md: null,
      summary_md: expect.stringMatching(/^Assunto: Orçamento/),
    });
    expect(ops[2]).toMatchObject({
      table: "interaction_transcripts",
      insert: { interaction_id: CALL, body_md: "Olá Tomas." },
    });
  });

  it("saves the call and warns when the transcript could not be kept", async () => {
    mockSupabase([ok({ id: CALL }), ok(), { data: null, error: { code: "23514", message: "x" } }]);
    expect(
      await actions.logTranscriptCall(call({ keep_transcript: true, transcript: "Olá." })),
    ).toEqual({ ok: true, id: CALL, warning: "Registado, mas a transcrição não foi guardada." });
  });

  it("removes the call again when its people cannot be linked", async () => {
    const ops = mockSupabase([
      ok({ id: CALL }),
      { data: null, error: { code: "23503", message: "fk" } },
      ok(),
    ]);
    const result = await actions.logTranscriptCall(call());
    expect(result).toMatchObject({ ok: false, error: { code: "internal_error" } });
    expect(ops[2]).toMatchObject({ table: "interactions", delete: true });
  });

  it.each([
    ["keeping without a transcript", { keep_transcript: true }, "transcript"],
    [
      "a due date without a next step",
      { summary: { assunto: "a", o_que_se_falou: "b" } },
      "next_step_due",
    ],
    ["nobody", { contact_ids: [] }, "contact_ids"],
    ["a summary without its parts", { summary: { assunto: "a" } }, "summary.o_que_se_falou"],
  ])("refuses %s", async (_, patch, field) => {
    const ops = mockSupabase([]);
    const input = { ...call(), ...patch };
    const result = await actions.logTranscriptCall(input as never);
    expect(result).toMatchObject({ ok: false, error: { code: "validation_failed" } });
    expect(
      Object.keys(
        (result as { error: { details: { fieldErrors: object } } }).error.details.fieldErrors,
      ),
    ).toContain(field);
    expect(ops).toHaveLength(0);
  });
});

it("never takes source or created_by from the browser", async () => {
  const ops = mockSupabase([ok({ id: CALL }), ok()]);
  await actions.logTranscriptCall({ ...call(), source: "atlas", created_by: "atlas" } as never);
  expect(ops[0]!.insert).toMatchObject({ source: "transcript", created_by: "owner" });
});

describe("getCallTranscript", () => {
  it("reads a kept transcript, and says when there is none", async () => {
    mockSupabase([ok({ body_md: "Olá Tomas." }), ok(null)]);
    expect(await actions.getCallTranscript(CALL)).toEqual({ ok: true, text: "Olá Tomas." });
    expect(await actions.getCallTranscript(CALL)).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    expect(await actions.getCallTranscript("nope")).toMatchObject({
      error: { code: "validation_failed" },
    });
  });
});
