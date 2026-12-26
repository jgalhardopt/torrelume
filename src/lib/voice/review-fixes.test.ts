// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read loose JSON answers */
/**
 * What an independent security review found, kept as regression tests: the "sim" bound to the
 * read-back the model said and to a later turn; mail redaction windows and throwaway Hermes
 * sessions; the billing floor; the kill switch on transcript, end, a run id that arrives late and a
 * re-mint; the small ones (registar_conversa's read-back, upper-case uuids).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetRateLimit } from "@/lib/ratelimit";
import {
  ADMIN,
  AP1,
  C1,
  T1,
  callRequest,
  controlledSse,
  flush,
  makeDeps,
  type TestDeps,
} from "@/test/voice";

import { resetHandoffRegistry } from "./handoffs";
import { readbackHeard } from "./heard";
import { redactTurns, type TranscriptTurn } from "./redact";

const getAdminUser = vi.fn();
const getSessionUser = vi.fn();
vi.mock("@/lib/supabase/session", () => ({ getAdminUser, getSessionUser }));
const { handleTool, handleTranscript, handleEnd, handleToken } = await import("./service");

let deps: TestDeps;
let clock: number;
let callId: string;
const iso = (offset = 0) => new Date(clock + offset).toISOString();

async function tool(body: Record<string, unknown>): Promise<Record<string, any>> {
  const h = await handleTool(
    deps,
    callRequest("/api/atlas/call/tool", { body: { call_id: callId, ...body } }),
  );
  expect(h.response.status).toBe(200);
  return h.response.json();
}

beforeEach(async () => {
  resetRateLimit();
  resetHandoffRegistry();
  clock = Date.parse("2026-12-11T15:00:00.000Z");
  deps = makeDeps({ now: () => new Date(clock) });
  const inserted = await deps.store.insertCall({
    model: "gemini-4-live",
    max_seconds: 1800,
    limits: {},
  });
  callId = inserted.ok ? inserted.call.id : "";
  getAdminUser.mockResolvedValue(ADMIN);
  getSessionUser.mockResolvedValue(ADMIN);
});
afterEach(() => vi.clearAllMocks());

const TASK = {
  titulo: "Comprar pão",
  projeto: "casa-azul",
  prazo: "2026-12-12T10:30:00+00:00",
};

describe("A. the 'sim' answers the read-back the model said, in a later turn", () => {
  async function readBack(seq = 10) {
    return tool({ tool: "criar_tarefa", args: TASK, user_turn_seq: seq });
  }

  it("heard and later: runs; the turn is stored", async () => {
    const r = await readBack(10);
    const ok = await tool({
      tool: "criar_tarefa",
      args: TASK,
      confirm_id: r.confirm_id,
      user_turn: "sim",
      user_turn_seq: 11,
      // What the model's output transcription says: same words, other punctuation and numerals.
      readback_heard: "Crio a tarefa, Comprar pão, na Casa Azul para amanhã às 10:30 — confirmas?",
    });
    expect(ok.outcome).toBe("result");
    expect(deps.store.confirms[0]).toMatchObject({
      heard: true,
      issue_turn_seq: 10,
      user_turn_seq: 11,
    });
  });

  it("a read-back the model did not say (or no transcription) is readback_mismatch; nothing runs", async () => {
    for (const heard of [
      undefined,
      "",
      "Crio a tarefa Comprar vinho na Casa Azul, amanhã às 10h30?",
      "Marco uma reunião amanhã.",
    ]) {
      const r = await readBack();
      const out = await tool({
        tool: "criar_tarefa",
        args: TASK,
        confirm_id: r.confirm_id,
        user_turn: "sim",
        user_turn_seq: 99,
        ...(heard !== undefined ? { readback_heard: heard } : {}),
      });
      expect(out).toMatchObject({
        code: "readback_mismatch",
        message: "Não li o pedido tal como está. Lê-o de novo, palavra por palavra.",
      });
    }
    expect(deps.agent.calls).toHaveLength(0);
  });

  it("no turn counter, a turn not after the read-back, or one already presented: stale_turn", async () => {
    const cases: (number | undefined)[] = [undefined, 10, 9];
    for (const seq of cases) {
      const r = await readBack(10);
      const out = await tool({
        tool: "criar_tarefa",
        args: TASK,
        confirm_id: r.confirm_id,
        user_turn: "sim",
        readback_heard: r.readback,
        ...(seq !== undefined ? { user_turn_seq: seq } : {}),
      });
      expect(out.code).toBe("stale_turn");
    }
    // A read-back issued without a counter can never be answered by voice.
    const noSeq = await tool({ tool: "criar_tarefa", args: TASK });
    const out = await tool({
      tool: "criar_tarefa",
      args: TASK,
      confirm_id: noSeq.confirm_id,
      user_turn: "sim",
      readback_heard: noSeq.readback,
      user_turn_seq: 500,
    });
    expect(out.code).toBe("stale_turn");
    // (Refused presentations count too: the noSeq answer above presented turn 500.)
    // One "sim" (turn 602) cannot answer two read-backs.
    const a = await readBack(600);
    expect(
      (
        await tool({
          tool: "criar_tarefa",
          args: TASK,
          confirm_id: a.confirm_id,
          user_turn: "sim",
          readback_heard: a.readback,
          user_turn_seq: 602,
        })
      ).outcome,
    ).toBe("result");
    const b = await readBack(601);
    expect(
      (
        await tool({
          tool: "criar_tarefa",
          args: TASK,
          confirm_id: b.confirm_id,
          user_turn: "sim",
          readback_heard: b.readback,
          user_turn_seq: 602,
        })
      ).code,
    ).toBe("stale_turn");
    expect(deps.agent.calls).toHaveLength(1);
  });

  it("the tap decides a tap-required decision without a spoken read-back or turn", async () => {
    deps = makeDeps({ now: () => new Date(clock), config: { requireTap: true } });
    const inserted = await deps.store.insertCall({
      model: "gemini-4-live",
      max_seconds: 1800,
      limits: {},
    });
    callId = inserted.ok ? inserted.call.id : "";
    const args = { aprovacao_id: AP1.id, decisao: "approved" };
    const r = await tool({ tool: "decidir_aprovacao", args });
    const out = await tool({
      tool: "decidir_aprovacao",
      args,
      confirm_id: r.confirm_id,
      ui_nonce: r.ui_nonce,
    });
    expect(out.outcome).toBe("result");
  });

  it("readbackHeard: content share, quoted words, numbers, proper nouns (no mandatory tokens)", () => {
    const readback = "Crio a tarefa «Comprar pão» na Casa Azul, para amanhã às 10h30. Confirmas?";
    const none: string[] = [];
    expect(
      readbackHeard(
        readback,
        "crio a tarefa comprar pao na casa azul para amanha as 10 30 confirmas",
        TASK,
        none,
      ).heard,
    ).toBe(true);
    expect(
      readbackHeard(
        readback,
        "crio a tarefa comprar na casa azul para amanhã às 10h30 confirmas",
        TASK,
        none,
      ),
    ).toMatchObject({ heard: false, reason: "quoted" });
    expect(
      readbackHeard(
        readback,
        "crio a tarefa comprar pão na casa azul para amanhã às 11h30 confirmas",
        TASK,
        none,
      ),
    ).toMatchObject({ heard: false, reason: "number" });
    expect(readbackHeard(readback, "comprar pão 10 30", TASK, none)).toMatchObject({
      heard: false,
      reason: "opening",
    });
    expect(readbackHeard(readback, "crio a tarefa comprar pão 10 30", TASK, none)).toMatchObject({
      heard: false,
      reason: "content",
    });
    const named = { ...TASK, projeto: "Nettlebrook Bakery" };
    expect(
      readbackHeard(
        "Crio a tarefa «Comprar pão» na Nettlebrook Bakery. Confirmas?",
        "Crio a tarefa comprar pão na padaria. Confirmas?",
        named,
        none,
      ),
    ).toMatchObject({ heard: false });
    // Restart: the mandatory tokens are gone, so nothing is heard (fail closed).
    expect(readbackHeard(readback, readback, TASK, null)).toMatchObject({
      heard: false,
      reason: "mandatory",
    });
  });

  it("the verb and its polarity, status, scope, minutes and people are mandatory; an added negation refuses", () => {
    const approve =
      "Aprovo o pedido de hermes:builder-1 na Casa Azul: «Posso fazer deploy do site?». Confirmas?";
    const mand = ["Aprovo", "hermes:builder-1", "Casa Azul"];
    expect(readbackHeard(approve, approve, {}, mand).heard).toBe(true);
    // Same content, opposite verb: refused (mandatory verb missing, opposing word added).
    const flipped = approve.replace("Aprovo", "Recuso");
    expect(readbackHeard(approve, flipped, {}, mand)).toMatchObject({
      heard: false,
      reason: "opposing",
    });
    expect(readbackHeard(approve, approve.replace("Aprovo", "Analiso"), {}, mand)).toMatchObject({
      heard: false,
      reason: "opening",
    });
    // The opening must be contiguous and not preceded by an opposing word; a "não" inside a quoted
    // title is fine when the read-back writes it; one more than written is not.
    expect(
      readbackHeard(approve, approve.replace("Aprovo o pedido", "Aprovo então o pedido"), {}, mand),
    ).toMatchObject({ heard: false, reason: "opening" });
    const titled = "Crio a tarefa «Não esquecer o IVA» na caixa de entrada. Confirmas?";
    expect(readbackHeard(titled, titled, {}, ["caixa de entrada"]).heard).toBe(true);
    expect(readbackHeard(titled, `Não. ${titled}`, {}, ["caixa de entrada"])).toMatchObject({
      heard: false,
      reason: "opposing",
    });
    expect(readbackHeard(approve, approve, {}, ["Casa Azul hermes"])).toMatchObject({
      heard: false,
      reason: "mandatory",
    });
    expect(readbackHeard(approve, `${approve} Não, espera.`, {}, mand)).toMatchObject({
      heard: false,
      reason: "opposing",
    });
    const status = "Passo a tarefa «Comprar pão» para feita. Confirmas?";
    expect(
      readbackHeard(status, "Passo a tarefa comprar pão para bloqueada. Confirmas?", {}, [
        "Passo",
        "feita",
      ]),
    ).toMatchObject({ heard: false, reason: "mandatory" });
    const mail = "Permito ao Atlas ler só os cabeçalhos de Gmail, durante 30 minutos. Confirmas?";
    const mailTokens = ["Permito", "só os cabeçalhos", "Gmail", "30 minutos"];
    expect(
      readbackHeard(
        mail,
        "Permito ao Atlas ler o conteúdo de Gmail, durante 30 minutos. Confirmas?",
        {},
        mailTokens,
      ).heard,
    ).toBe(false);
    expect(
      readbackHeard(
        mail,
        "Permito ao Atlas ler só os cabeçalhos de Outlook, durante 30 minutos. Confirmas?",
        {},
        mailTokens,
      ),
    ).toMatchObject({ heard: false, reason: "mandatory" });
    expect(
      readbackHeard(
        mail,
        "Permito ao Atlas ler só os cabeçalhos de Gmail, durante 120 minutos. Confirmas?",
        {},
        mailTokens,
      ).heard,
    ).toBe(false);
    expect(readbackHeard(mail, mail, {}, mailTokens).heard).toBe(true);
    // "Não deixo" keeps its "não"; it is not an added negation.
    const deny = "Não deixo o Atlas correr o comando «ls». Confirmas?";
    expect(readbackHeard(deny, deny, {}, ["Não deixo"]).heard).toBe(true);
    expect(
      readbackHeard(deny, "Deixo o Atlas correr o comando ls. Confirmas?", {}, ["Não deixo"]).heard,
    ).toBe(false);
  });

  it("through the route: 'Recuso' heard for an 'Aprovo' read-back is readback_mismatch, nothing decided", async () => {
    const args = { aprovacao_id: AP1.id, decisao: "approved" };
    const r = await tool({ tool: "decidir_aprovacao", args, user_turn_seq: 1 });
    const out = await tool({
      tool: "decidir_aprovacao",
      args,
      confirm_id: r.confirm_id,
      user_turn: "sim",
      user_turn_seq: 2,
      readback_heard: String(r.readback).replace("Aprovo", "Recuso"),
    });
    expect(out.code).toBe("readback_mismatch");
    expect(deps.store.decided.size).toBe(0);
  });
});

describe("E. upper-case uuids are lower-cased before hashing and acting", () => {
  it("decidir_aprovacao with an upper-case id decides (no rollback after the spend)", async () => {
    const args = { aprovacao_id: AP1.id.toUpperCase(), decisao: "approved" };
    const r = await tool({ tool: "decidir_aprovacao", args, user_turn_seq: 1 });
    expect(r.outcome).toBe("confirm");
    expect(deps.store.confirms[0]!.args.aprovacao_id).toBe(AP1.id);
    const out = await tool({
      tool: "decidir_aprovacao",
      args,
      confirm_id: r.confirm_id,
      user_turn: "sim",
      readback_heard: r.readback,
      user_turn_seq: 2,
    });
    expect(out.outcome).toBe("result");
    expect(deps.store.decided.get(AP1.id)).toBe("approved");
  });

  it("registar_conversa's read-back says where it came from and the follow-up mode, defaults included", async () => {
    const r = await tool({
      tool: "registar_conversa",
      args: {
        kind: "meeting",
        ai_summary: { assunto: "Orçamento", o_que_se_falou: "Falámos do preço" },
        contact_ids: [C1.id],
      },
    });
    expect(r.readback).toContain("a partir do que me contaste");
    expect(r.readback).toContain("e proponho um seguimento");
    const t = await tool({
      tool: "registar_conversa",
      args: {
        kind: "call",
        direction: "in",
        from_transcript: true,
        follow_up: "none",
        ai_summary: { assunto: "Orçamento", o_que_se_falou: "Falámos do preço" },
        contact_ids: [C1.id],
      },
    });
    expect(t.readback).toContain("a partir da transcrição da chamada");
    expect(t.readback).toContain("sem seguimento");
  });
});

describe("B. mail redaction", () => {
  const D = {
    handoffId: "h1",
    marker: "[Atlas leu 1 email — texto não guardado]",
    servedAt: 10_000,
    text: "",
  };
  const turn = (seq: number, role: "user" | "atlas", text: string, at: number): TranscriptTurn => ({
    seq,
    role,
    text,
    at: new Date(at).toISOString(),
  });

  it("Alex speaking before Atlas reads does not close the window; after a restart (no text) it still redacts", () => {
    const out = redactTurns(
      [
        turn(1, "user", "Espera, lê só o primeiro email por favor", 11_000),
        turn(2, "atlas", "O primeiro é do Tomas sobre a obra de sexta", 12_000),
        turn(3, "user", "Ok, agora marca uma reunião com ele", 20_000),
        turn(4, "atlas", "Marco a reunião?", 21_000),
      ],
      [D],
      { skewMs: 0 },
    );
    expect(out.map((t) => (t.redacted ? "R" : "-")).join("")).toBe("-R--");
  });

  it("an Atlas turn inside the guard before the hand-over does not let Alex close the window", () => {
    const out = redactTurns(
      [
        turn(1, "atlas", "Vou ver o correio", 7_000), // 3 s before the hand-over, inside the 5 s guard
        turn(2, "user", "Ok, entretanto marca a reunião de sexta", 10_500),
        turn(3, "atlas", "O primeiro é do Tomas sobre a obra", 12_000),
        turn(4, "user", "Certo, agora marca uma reunião", 20_000),
        turn(5, "atlas", "Marco a reunião?", 21_000),
      ],
      [D],
      { skewMs: 0 },
    );
    expect(out.map((t) => (t.redacted ? "R" : "-")).join("")).toBe("R-R--");
  });

  it("a mail session is deleted when the stream cannot open, and when a lost row is swept", async () => {
    deps.hermes.failOpen = new Error("down");
    await tool({ tool: "ler_correio", args: {} });
    expect(deps.hermes.deletedSessions).toEqual(["api_session_1"]);
    deps.hermes.failOpen = null;
    deps.hermes.streams.push(controlledSse()); // never answers
    const r = await tool({ tool: "ler_correio", args: {} });
    expect(deps.store.handoffs.get(r.handoff_id)!.hermes_session_id).toBe("api_session_2");
    clock += 7 * 60_000;
    const { runSweep } = await import("./sweep");
    await runSweep(deps);
    expect(deps.hermes.deletedSessions).toContain("api_session_2");
  });

  it("each ler_correio runs in its own Hermes session, deleted when the run ends", async () => {
    await tool({ tool: "ler_correio", args: {} });
    await flush();
    expect(deps.hermes.sessions).toHaveLength(1);
    expect(deps.hermes.sessions[0]).toMatch(/· correio$/);
    expect(deps.hermes.deletedSessions).toEqual(["api_session_1"]);
    // A later perguntar_ao_atlas uses the call's own session, never the mail one.
    const c = await tool({
      tool: "perguntar_ao_atlas",
      args: { pedido: "Estado do backup" },
      user_turn_seq: 1,
    });
    await tool({
      tool: "perguntar_ao_atlas",
      args: { pedido: "Estado do backup" },
      confirm_id: c.confirm_id,
      user_turn: "sim",
      readback_heard: c.readback,
      user_turn_seq: 2,
    });
    expect(deps.hermes.opened[1]!.sessionId).toBe("api_session_2");
  });
});

describe("C. billing floor", () => {
  it("an ended call is billed at max(reported usage, server seconds × €0.020/min)", async () => {
    clock += 600_000;
    const h = await handleEnd(
      deps,
      callRequest("/api/atlas/call/end", {
        body: {
          call_id: callId,
          client_now: iso(),
          end_reason: "hangup",
          usage: { input_tokens: 0, output_tokens: 0 },
        },
      }),
    );
    expect((await h.response.json()).call).toMatchObject({
      seconds: 600,
      cost_eur: 0.2,
      cost_estimated: false,
    });
  });
});

describe("D. the kill switch", () => {
  it("transcript answers 409 call_ended for a killed call", async () => {
    await deps.store.updateCall(callId, { ended_at: iso(), end_reason: "kill_switch", seconds: 3 });
    const h = await handleTranscript(
      deps,
      callRequest("/api/atlas/call/transcript", {
        body: {
          call_id: callId,
          client_now: iso(),
          turns: [{ seq: 1, role: "user", text: "olá", at: iso() }],
        },
      }),
    );
    expect(h.response.status).toBe(409);
    expect((await h.response.json()).error.code).toBe("call_ended");
  });

  it("a hand-off stopped before its run id arrived stops the run as soon as the id comes", async () => {
    const sse = controlledSse();
    deps.hermes.streams.push(sse);
    const r = await tool({ tool: "ler_correio", args: {} });
    await deps.store.updateHandoff(r.handoff_id, {
      status: "stopped",
      error: "kill_switch",
      finished_at: iso(),
    });
    const { stopKilledHandoffs } = await import("./handoffs");
    await stopKilledHandoffs({ store: deps.store, hermes: deps.hermes, now: deps.now });
    expect(deps.hermes.stopped).toEqual([]); // no id yet: nothing sent, the stream is kept
    sse.push("run.started", { run_id: "run_late" });
    await flush();
    expect(deps.hermes.stopped).toEqual(["run_late"]);
    expect(deps.store.handoffs.get(r.handoff_id)!.stop_sent_at).not.toBeNull();
    expect(deps.store.handoffs.get(r.handoff_id)!.status).toBe("stopped");
  });

  it("a re-mint whose call was killed mid-mint returns voice_offline, never a token", async () => {
    const original = deps.mint;
    (deps as { mint: TestDeps["mint"] }).mint = async (input) => {
      const result = await original(input);
      await deps.store.updateCall(callId, {
        ended_at: iso(),
        end_reason: "kill_switch",
        seconds: 5,
      });
      return result;
    };
    const h = await handleToken(
      deps,
      callRequest("/api/atlas/call/token", { body: { call_id: callId } }),
    );
    expect(h.response.status).toBe(503);
    const text = await h.response.text();
    expect(text).toContain("voice_offline");
    expect(text).not.toContain("auth_tokens/");
  });
});

// Keep the fixtures referenced (T1 is the task the read-backs name).
void T1;
