import { describe, expect, it } from "vitest";

import { READBACK_HEARD_MAX } from "@/lib/voice/call-contract";

import { CONFIRM_TTL_MS, RelayGate } from "./relay-gate";

/**
 * Gate layer 2 on its own (ADR-0029 D4, docs/02 §11.2). The offline
 * cases, plus the tap rule.
 */
function gateAt(start = 1_000): { gate: RelayGate; clock: { now: number } } {
  const clock = { now: start };
  return { gate: new RelayGate(() => clock.now), clock };
}

const CONFIRM = {
  confirmId: "cf_1",
  tool: "criar_tarefa",
  args: { titulo: "Comprar pão" },
  fcId: "fc1",
  readback: "Crio a tarefa «Comprar pão»? Confirmas?",
};

describe("RelayGate", () => {
  it("lets every first call through", () => {
    const { gate } = gateAt();
    expect(gate.check(undefined)).toEqual({ forward: true });
  });

  it("blocks a second call before the read-back finished", () => {
    const { gate } = gateAt();
    gate.onConfirm(CONFIRM);
    gate.onModelAudio();
    expect(gate.check("cf_1")).toMatchObject({
      forward: false,
      code: "no_user_turn",
      reason: "readback_not_finished",
    });
  });

  it("blocks a second call after the read-back with no user text", () => {
    const { gate } = gateAt();
    gate.onConfirm(CONFIRM);
    gate.onModelAudio();
    gate.onTurnComplete();
    expect(gate.check("cf_1")).toMatchObject({ forward: false, code: "no_user_turn" });
  });

  it("ignores user text that arrived before the read-back ended", () => {
    const { gate } = gateAt();
    gate.onConfirm(CONFIRM);
    gate.onModelAudio();
    gate.onInputTranscript("sim");
    gate.onTurnComplete();
    expect(gate.check("cf_1")).toMatchObject({ forward: false });
  });

  it("a turnComplete before any model output is not a read-back", () => {
    const { gate } = gateAt();
    gate.onConfirm(CONFIRM);
    gate.onTurnComplete();
    gate.onInputTranscript("sim");
    expect(gate.check("cf_1")).toMatchObject({ forward: false, reason: "readback_not_finished" });
  });

  it("forwards “sim” after the read-back with the trimmed turn, once", () => {
    const { gate } = gateAt();
    gate.onConfirm(CONFIRM);
    gate.onModelAudio();
    gate.onTurnComplete();
    gate.onInputTranscript(" Sim,");
    gate.onInputTranscript(" confirmo. ");
    expect(gate.check("cf_1")).toMatchObject({ forward: true, userTurn: "Sim, confirmo." });
    expect(gate.check("cf_1")).toMatchObject({ forward: false, code: "confirm_invalid" });
  });

  it("forwards “não” too: the server classifies the turn, not the relay", () => {
    const { gate } = gateAt();
    gate.onConfirm(CONFIRM);
    gate.onModelAudio();
    gate.onTurnComplete();
    gate.onInputTranscript("Não, deixa estar.");
    expect(gate.check("cf_1")).toMatchObject({ forward: true, userTurn: "Não, deixa estar." });
  });

  it("refuses an id it never saw", () => {
    const { gate } = gateAt();
    expect(gate.check("cf_invented")).toMatchObject({ forward: false, code: "confirm_invalid" });
  });

  it("drops confirmations older than 60 s", () => {
    const { gate, clock } = gateAt();
    gate.onConfirm(CONFIRM);
    expect(gate.activeCount()).toBe(1);
    clock.now += CONFIRM_TTL_MS + 1;
    expect(gate.activeCount()).toBe(0);
  });

  it("caps the user turn at the contract's 2000 characters", () => {
    const { gate } = gateAt();
    gate.onConfirm(CONFIRM);
    gate.onModelAudio();
    gate.onTurnComplete();
    gate.onInputTranscript("sim ".repeat(800));
    const decision = gate.check("cf_1");
    expect(decision.forward && decision.userTurn?.length).toBe(2000);
  });

  describe("one confirmation at a time", () => {
    it("two confirms open and one “sim”: at most the newest is forwarded", () => {
      const { gate } = gateAt();
      gate.onConfirm({ ...CONFIRM, confirmId: "cf_old" });
      gate.onConfirm({ ...CONFIRM, confirmId: "cf_new", tool: "mudar_estado" });
      gate.onModelAudio();
      gate.onTurnComplete();
      gate.onInputTranscript("sim");
      expect(gate.check("cf_old")).toMatchObject({ forward: false, code: "confirm_invalid" });
      expect(gate.check("cf_new")).toMatchObject({ forward: true, userTurn: "sim" });
      expect(gate.activeCount()).toBe(0);
    });

    it("a read-back that started before its confirm outcome was delivered is refused", () => {
      const { gate } = gateAt();
      gate.onConfirm({ ...CONFIRM, delivered: false });
      gate.onModelAudio(); // the model talking before it had the read-back text
      gate.onTurnComplete();
      gate.onInputTranscript("sim");
      expect(gate.check("cf_1")).toMatchObject({
        forward: false,
        code: "no_user_turn",
        reason: "readback_not_finished",
      });
    });

    it("once delivered, the read-back counts from the next model output", () => {
      const { gate } = gateAt();
      gate.onConfirm({ ...CONFIRM, delivered: false });
      gate.onModelAudio();
      gate.markDelivered("cf_1");
      gate.onTurnComplete(); // ends the pre-delivery turn: not a read-back
      gate.onInputTranscript("sim");
      expect(gate.check("cf_1")).toMatchObject({ forward: false });
      gate.onModelAudio();
      gate.onTurnComplete();
      gate.onInputTranscript("sim");
      expect(gate.check("cf_1")).toMatchObject({ forward: true, userTurn: "sim" });
    });
  });

  describe("a confirm delivered mid-turn", () => {
    it("the rest of the turn under way is not the read-back; a later turn is", () => {
      const { gate } = gateAt();
      gate.onConfirm({ ...CONFIRM, delivered: false });
      gate.onModelAudio(); // the model is already talking
      gate.markDelivered("cf_1");
      gate.onModelAudio(); // more of that same turn
      gate.onTurnComplete();
      gate.onInputTranscript("sim");
      expect(gate.check("cf_1")).toMatchObject({
        forward: false,
        code: "no_user_turn",
        reason: "readback_not_finished",
      });

      gate.onModelAudio(); // a fresh turn: the read-back
      gate.onTurnComplete();
      gate.onInputTranscript("sim");
      expect(gate.check("cf_1")).toMatchObject({ forward: true, userTurn: "sim" });
    });

    it("a confirm registered while a turn is under way waits for that turn to end too", () => {
      const { gate } = gateAt();
      gate.onModelAudio();
      gate.onConfirm(CONFIRM); // delivered at once, mid-turn
      gate.onModelAudio();
      gate.onTurnComplete();
      gate.onInputTranscript("sim");
      expect(gate.check("cf_1")).toMatchObject({ forward: false, reason: "readback_not_finished" });
    });

    it("the real API order: toolCall → generationComplete → deliver → read-back → generationComplete → turnComplete → “sim” is forwarded", () => {
      const { gate } = gateAt();
      gate.onModelAudio(); // the tool call's turn had output
      gate.onGenerationComplete(); // after the toolCall
      gate.onConfirm({ ...CONFIRM, delivered: false });
      gate.markDelivered("cf_1");
      gate.onModelAudio(); // the read-back
      gate.onGenerationComplete();
      gate.onTurnComplete();
      gate.onInputTranscript("sim");
      expect(gate.check("cf_1")).toMatchObject({ forward: true, userTurn: "sim" });
    });

    it("generationComplete alone does not finish a read-back", () => {
      const { gate } = gateAt();
      gate.onConfirm(CONFIRM);
      gate.onModelAudio();
      gate.onGenerationComplete();
      gate.onInputTranscript("sim");
      expect(gate.check("cf_1")).toMatchObject({ forward: false, reason: "readback_not_finished" });
    });

    it("the reviewer's case stays blocked even when a generationComplete precedes turnComplete", () => {
      const { gate } = gateAt();
      gate.onConfirm({ ...CONFIRM, delivered: false });
      gate.onModelAudio();
      gate.markDelivered("cf_1");
      gate.onModelAudio(); // the same generation, still streaming
      gate.onGenerationComplete();
      gate.onTurnComplete();
      gate.onInputTranscript("sim");
      expect(gate.check("cf_1")).toMatchObject({ forward: false, reason: "readback_not_finished" });
    });

    it("a read-back cut off by a barge-in does not count: it needs a complete later turn", () => {
      const { gate } = gateAt();
      gate.onConfirm(CONFIRM);
      gate.onModelAudio(); // the read-back starts
      gate.onInterrupted(); // The owner talks over it
      gate.onTurnComplete();
      gate.onInputTranscript("sim");
      expect(gate.check("cf_1")).toMatchObject({ forward: false, reason: "readback_not_finished" });
      gate.onModelAudio(); // read back again, in full
      gate.onTurnComplete();
      gate.onInputTranscript("sim");
      expect(gate.check("cf_1")).toMatchObject({ forward: true, userTurn: "sim" });
    });

    it("a toolCall opens the turn: a confirm delivered before its generation ended waits", () => {
      const { gate } = gateAt();
      gate.onToolCall(); // no spoken output before the call
      gate.onConfirm({ ...CONFIRM, delivered: false });
      gate.markDelivered("cf_1"); // the generation that carried the call is still open
      gate.onModelAudio();
      gate.onTurnComplete();
      gate.onInputTranscript("sim");
      expect(gate.check("cf_1")).toMatchObject({ forward: false, reason: "readback_not_finished" });
    });

    it("a toolCall's generation closed by generationComplete: the next output is the read-back", () => {
      const { gate } = gateAt();
      gate.onToolCall();
      gate.onGenerationComplete();
      gate.onConfirm({ ...CONFIRM, delivered: false });
      gate.markDelivered("cf_1");
      gate.onModelAudio();
      gate.onGenerationComplete();
      gate.onTurnComplete();
      gate.onInputTranscript("sim");
      expect(gate.check("cf_1")).toMatchObject({ forward: true, userTurn: "sim" });
    });

    it("an interruption closes the turn under way: the next turn can be the read-back", () => {
      const { gate } = gateAt();
      gate.onConfirm({ ...CONFIRM, delivered: false });
      gate.onModelAudio();
      gate.markDelivered("cf_1");
      gate.onInterrupted();
      gate.onModelAudio();
      gate.onTurnComplete();
      gate.onInputTranscript("sim");
      expect(gate.check("cf_1")).toMatchObject({ forward: true, userTurn: "sim" });
    });
  });

  describe("readback_heard (consent binding)", () => {
    it("is the output transcript from delivery to the owner's answer, late pieces included", () => {
      const { gate } = gateAt();
      gate.onConfirm(CONFIRM);
      gate.onModelAudio();
      gate.onOutputTranscript("Crio a tarefa ");
      gate.onOutputTranscript("«Comprar pão»? Confirmas?");
      gate.onTurnComplete();
      // The transcript lags the audio: a question the owner heard before answering must reach the
      // server, which refuses a read-back that did not come last.
      gate.onOutputTranscript(" Queres que leia o email?");
      gate.onInputTranscript("sim");
      gate.onOutputTranscript(" (what comes after the answer does not count)");
      expect(gate.check("cf_1")).toMatchObject({
        forward: true,
        readbackHeard: "Crio a tarefa «Comprar pão»? Confirmas? Queres que leia o email?",
      });
    });

    it("keeps the end of a long speech, never only its start", () => {
      const { gate } = gateAt();
      gate.onConfirm(CONFIRM);
      gate.onModelAudio();
      gate.onOutputTranscript("a".repeat(5000));
      gate.onOutputTranscript(" Confirmas? Leio o email?");
      gate.onTurnComplete();
      gate.onInputTranscript("sim");
      const decision = gate.check("cf_1");
      const heard = decision.forward ? (decision.readbackHeard ?? "") : "";
      expect(heard).toHaveLength(READBACK_HEARD_MAX);
      expect(heard.endsWith("Confirmas? Leio o email?")).toBe(true);
      // Its start is gone, which only the relay knows.
      expect(decision).toMatchObject({ readbackCut: true });
    });

    it("drops text from before the delivery, from a turn without read-back audio, and from a cut-off read-back", () => {
      const { gate } = gateAt();
      gate.onConfirm({ ...CONFIRM, delivered: false });
      gate.onOutputTranscript("antes da entrega ");
      gate.markDelivered("cf_1");
      gate.onOutputTranscript("transcrito atrasado ");
      gate.onTurnComplete(); // no audio: not the read-back
      gate.onModelAudio();
      gate.onOutputTranscript("Crio a tar");
      gate.onInterrupted(); // cut off
      gate.onModelAudio();
      gate.onOutputTranscript("Crio a tarefa «Comprar pão»?");
      gate.onTurnComplete();
      gate.onInputTranscript("sim");
      expect(gate.check("cf_1")).toMatchObject({ readbackHeard: "Crio a tarefa «Comprar pão»?" });
    });

    it("says so when it was cut, until a new read-back starts", () => {
      const { gate } = gateAt();
      gate.onConfirm(CONFIRM);
      gate.onModelAudio();
      gate.onOutputTranscript("a".repeat(5000));
      gate.onInterrupted();
      gate.onModelAudio();
      gate.onOutputTranscript("b".repeat(READBACK_HEARD_MAX - 1));
      gate.onTurnComplete();
      gate.onInputTranscript("sim");
      const decision = gate.check("cf_1");
      expect(decision.forward && decision.readbackHeard?.length).toBe(READBACK_HEARD_MAX - 1);
      expect(decision).not.toHaveProperty("readbackCut");
    });
  });

  describe("the model speaks again after its read-back", () => {
    it("before Alex answered: the read-back starts over, and that turn is not one", () => {
      const { gate } = gateAt();
      gate.onConfirm(CONFIRM);
      gate.onModelAudio();
      gate.onTurnComplete(); // read-back done
      gate.onModelAudio(); // the model talks again (a new turn)
      gate.onOutputTranscript("Mais alguma coisa?");
      gate.onTurnComplete();
      gate.onInputTranscript("sim");
      expect(gate.check("cf_1")).toMatchObject({ forward: false, reason: "readback_not_finished" });

      gate.onModelAudio(); // read back again, in full
      gate.onOutputTranscript("Crio a tarefa «Comprar pão»?");
      gate.onTurnComplete();
      gate.onInputTranscript("sim");
      expect(gate.check("cf_1")).toMatchObject({
        forward: true,
        userTurn: "sim",
        readbackHeard: "Crio a tarefa «Comprar pão»?",
      });
    });

    it("a toolCall that opened the turn does not hide the new speech", () => {
      const { gate } = gateAt();
      gate.onConfirm(CONFIRM);
      gate.onModelAudio();
      gate.onTurnComplete(); // read-back done
      gate.onToolCall();
      gate.onModelAudio(); // new speech, in the turn the toolCall opened
      gate.onTurnComplete();
      gate.onInputTranscript("sim");
      expect(gate.check("cf_1")).toMatchObject({ forward: false, reason: "readback_not_finished" });
    });

    it("a whitespace-only transcript is not an answer and does not stop the reset", () => {
      const { gate } = gateAt();
      gate.onConfirm(CONFIRM);
      gate.onModelAudio();
      gate.onTurnComplete();
      gate.onInputTranscript(" ");
      gate.onModelAudio(); // the model speaks again
      gate.onTurnComplete();
      gate.onInputTranscript("sim");
      expect(gate.check("cf_1")).toMatchObject({ forward: false, reason: "readback_not_finished" });
    });

    it.each([".", "…", "\u200b"])(
      "%j is no answer: it does not stop the reset, and alone it is no user turn",
      (blank) => {
        const { gate } = gateAt();
        gate.onConfirm(CONFIRM);
        gate.onModelAudio();
        gate.onTurnComplete();
        gate.onInputTranscript(blank);
        expect(gate.check("cf_1")).toMatchObject({
          forward: false,
          code: "no_user_turn",
          reason: "no_user_turn_after_readback",
        });
        gate.onModelAudio(); // the model speaks again: the read-back starts over
        gate.onTurnComplete();
        gate.onInputTranscript("sim");
        expect(gate.check("cf_1")).toMatchObject({
          forward: false,
          reason: "readback_not_finished",
        });
      },
    );

    it("after Alex's answer started: the model's audio with the second call does not block it", () => {
      const { gate } = gateAt();
      gate.onConfirm(CONFIRM);
      gate.onModelAudio();
      gate.onTurnComplete();
      gate.onInputTranscript("sim");
      gate.onModelAudio(); // "Ok, vou criar…"
      gate.onToolCall();
      expect(gate.check("cf_1")).toMatchObject({ forward: true, userTurn: "sim" });
    });

    it("more audio in the same read-back turn is not “speaking again”", () => {
      const { gate } = gateAt();
      gate.onConfirm(CONFIRM);
      gate.onModelAudio();
      gate.onModelAudio();
      gate.onTurnComplete();
      gate.onInputTranscript("sim");
      expect(gate.check("cf_1")).toMatchObject({ forward: true });
    });
  });

  describe("tap_required decisions", () => {
    const DECISION = {
      ...CONFIRM,
      confirmId: "cf_d",
      tool: "decidir_aprovacao",
      uiNonce: "n_1",
      tapRequired: true,
    };

    it("never forwards the model's second call (it would spend the id the tap needs)", () => {
      const { gate } = gateAt();
      gate.onConfirm(DECISION);
      gate.onModelAudio();
      gate.onTurnComplete();
      gate.onInputTranscript("sim");
      expect(gate.check("cf_d")).toMatchObject({ forward: false, code: "tap_required" });
      expect(gate.tapPending()?.confirmId).toBe("cf_d");
    });

    it("hands the kept decision to the tap once, with the nonce and any turn", () => {
      const { gate } = gateAt();
      gate.onConfirm(DECISION);
      gate.onModelAudio();
      gate.onTurnComplete();
      gate.onInputTranscript("sim");
      const taken = gate.takeForTap("cf_d");
      expect(taken).toMatchObject({ tool: "decidir_aprovacao", uiNonce: "n_1" });
      // The tap alone decides (A1 (5)): a tap decision collects no spoken turn.
      expect(taken?.userText).toBe("");
      expect(gate.takeForTap("cf_d")).toBeNull();
    });

    it("a decision without a nonce is not a tap decision", () => {
      const { gate } = gateAt();
      gate.onConfirm({ ...DECISION, uiNonce: undefined });
      expect(gate.tapPending()).toBeNull();
      expect(gate.takeForTap("cf_d")).toBeNull();
    });
  });
});
