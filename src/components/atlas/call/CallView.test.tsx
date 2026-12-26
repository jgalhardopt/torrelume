import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CALL_ID,
  FakeSocket,
  fail,
  fakeApi,
  fakeAudio,
  flush,
  ok,
  type FakeApi,
  type FakeAudio,
} from "@/test/atlas-call";

import { AtlasChat } from "../AtlasChat";
import { AudioStartError } from "./audio";
import { AtlasCallButton, type CallDepsFactory } from "./CallView";
import { CALL_MESSAGES, CallSession } from "./session";

let search = new URLSearchParams();
vi.mock("next/navigation", () => ({ useSearchParams: () => search }));

/**
 * The call view with a real `CallSession` over a fake socket, fake audio and the §11
 * routes answered in memory.
 */

let api: FakeApi;
let audios: FakeAudio[];
let sessions: CallSession[];
let deps: CallDepsFactory;

beforeEach(() => {
  search = new URLSearchParams();
  FakeSocket.all = [];
  api = fakeApi();
  audios = [];
  sessions = [];
  deps = {
    api,
    createSession: () => {
      const audio = fakeAudio();
      audios.push(audio);
      const session = new CallSession({
        api,
        audio,
        createSocket: (url) => new FakeSocket(url),
        wakeLock: async () => null,
      });
      sessions.push(session);
      return session;
    },
  };
});

afterEach(async () => {
  // No interval outlives a test.
  for (const session of sessions) await session.hangUp();
});

async function settle(): Promise<void> {
  await act(async () => {
    await flush(10);
  });
}

async function openLiveCall(): Promise<FakeSocket> {
  render(<AtlasCallButton deps={deps} />);
  fireEvent.click(screen.getByRole("button", { name: /ligar/i }));
  await settle();
  const ws = FakeSocket.last();
  act(() => ws.handshake());
  await settle();
  return ws;
}

describe("AtlasCallButton / CallOverlay", () => {
  it("“Ligar” opens the full-screen view and starts the call inside the tap", async () => {
    const ws = await openLiveCall();
    const dialog = screen.getByRole("dialog", { name: "Chamada com o Atlas" });
    expect(dialog).toHaveAttribute("data-phase", "live");
    expect(api.tokenCalls).toEqual([undefined]);
    expect(within(dialog).getByTestId("atlas-call-ring")).toHaveAttribute(
      "data-state",
      "listening",
    );
    expect(within(dialog).getByText("A ouvir")).toBeInTheDocument();
    expect(
      within(dialog).getByText(/bloquear o ecrã ou mudar de app desliga o microfone/),
    ).toBeInTheDocument();
    expect(within(dialog).getByTestId("atlas-call-timer")).toHaveTextContent(
      /faltam (29:5\d|30:00)/,
    );
    expect(ws.of("setup")).toHaveLength(1);
  });

  it("shows Alex's words in teal, Atlas's in neutral, and an orange chip while a tool runs", async () => {
    api.toolAnswer = () => new Promise(() => undefined);
    const ws = await openLiveCall();
    act(() => {
      ws.receive({ serverContent: { inputTranscription: { text: "O que tenho hoje?" } } });
      ws.receive({ serverContent: { outputTranscription: { text: "Vou ver." } } });
      ws.receive({ toolCall: { functionCalls: [{ id: "fc1", name: "agenda", args: {} }] } });
    });
    await settle();

    const captions = screen.getAllByTestId("atlas-call-caption");
    expect(captions[0]).toHaveAttribute("data-role", "user");
    expect(captions[0]).toHaveClass("text-teal");
    expect(captions[1]).toHaveAttribute("data-role", "atlas");
    expect(captions[1]).toHaveClass("text-text");
    const chip = screen.getByTestId("atlas-call-tool");
    expect(chip).toHaveTextContent("A ver a agenda…");
    expect(chip).toHaveAttribute("data-state", "working");
    expect(screen.getByTestId("atlas-call-ring")).toHaveAttribute("data-state", "working");
  });

  it("“Desligar” ends the call, posts end and shows what it cost", async () => {
    await openLiveCall();
    fireEvent.click(screen.getByTestId("atlas-call-hangup"));
    await settle();
    expect(api.endCalls).toEqual([
      expect.objectContaining({ call_id: CALL_ID, end_reason: "hangup" }),
    ]);
    expect(audios[0]?.stopped).toBe(true);
    expect(screen.getByTestId("atlas-call-summary")).toHaveTextContent(
      "Chamada de 2 min 5 s · 0,04 €",
    );
    expect(screen.getByRole("button", { name: "Fechar" })).toBeInTheDocument();
    expect(screen.getByTestId("atlas-call-again")).toBeInTheDocument();
  });

  it("mute toggles and says so", async () => {
    await openLiveCall();
    const mute = screen.getByTestId("atlas-call-mute");
    expect(mute).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(mute);
    expect(mute).toHaveAttribute("aria-pressed", "true");
    expect(mute).toHaveTextContent("Ligar o micro");
  });

  it("Escape does not close a running call", async () => {
    await openLiveCall();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Chamada com o Atlas" })).toBeInTheDocument();
  });

  it("⌘K (?ligar=1) opens the view waiting for the tap; nothing is minted before it", async () => {
    render(<AtlasCallButton deps={deps} autoOpen />);
    expect(screen.getByRole("dialog", { name: "Chamada com o Atlas" })).toHaveAttribute(
      "data-phase",
      "idle",
    );
    expect(api.tokenCalls).toEqual([]);
    fireEvent.click(screen.getByTestId("atlas-call-start"));
    await settle();
    expect(api.tokenCalls).toEqual([undefined]);
  });

  it("409 call_active: offers to end the other call, ends it, then calls", async () => {
    api.tokenAnswers.push(
      fail(409, "call_active", "Já há uma chamada aberta.", { call_id: "other-call" }),
    );
    render(<AtlasCallButton deps={deps} />);
    fireEvent.click(screen.getByRole("button", { name: /ligar/i }));
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent("Já há uma chamada aberta.");

    fireEvent.click(screen.getByTestId("atlas-call-end-other"));
    await settle();
    expect(api.endCalls[0]).toMatchObject({ call_id: "other-call", end_reason: "connection_lost" });
    expect(api.tokenCalls).toEqual([undefined, undefined]);
    expect(sessions).toHaveLength(2);
  });

  it("429 call_limit: says when calls are available again, and offers no retry", async () => {
    api.tokenAnswers.push(
      fail(429, "call_limit", "Já usaste os 120 minutos de chamadas de hoje.", {
        limit: "day",
        resets_at: "2026-12-12T00:00:00Z",
      }),
    );
    render(<AtlasCallButton deps={deps} />);
    fireEvent.click(screen.getByRole("button", { name: /ligar/i }));
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Já usaste os 120 minutos de chamadas de hoje. Disponível de novo: 12 dez 2026, 00:00.",
    );
    expect(screen.queryByTestId("atlas-call-again")).toBeNull();
  });

  it("mic refused: a visible pt-PT sentence, and nothing minted", async () => {
    const original = deps.createSession;
    deps = {
      ...deps,
      createSession: () => {
        const session = original();
        const audio = audios.at(-1);
        if (audio !== undefined) audio.failWith = new AudioStartError("mic_denied");
        return session;
      },
    };
    render(<AtlasCallButton deps={deps} />);
    fireEvent.click(screen.getByRole("button", { name: /ligar/i }));
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent(CALL_MESSAGES.micDenied);
    expect(api.tokenCalls).toEqual([]);
  });

  it("every gated call shows the server's read-back in an orange card until its outcome", async () => {
    let n = 0;
    api.toolAnswer = (request) =>
      (n += 1) === 1
        ? ok({
            tool: request.tool,
            outcome: "confirm",
            readback: "Crio a tarefa «Comprar pão» na Casa Azul, para amanhã às 10h30?",
            confirm_id: "cf_AAAAAAAAAAAAAAAAAAAAAAAA",
            expires_at: new Date(Date.now() + 60_000).toISOString(),
          })
        : ok({ tool: request.tool, outcome: "result", result: { id: "t1" } });
    const ws = await openLiveCall();
    act(() => {
      ws.receive({
        toolCall: {
          functionCalls: [{ id: "fc1", name: "criar_tarefa", args: { titulo: "Comprar pão" } }],
        },
      });
      ws.receive({ serverContent: { generationComplete: true } });
    });
    await settle();
    const card = screen.getByTestId("atlas-call-readback");
    expect(card).toHaveTextContent(
      "Crio a tarefa «Comprar pão» na Casa Azul, para amanhã às 10h30?",
    );
    expect(card).toHaveClass("border-orange/60");
    expect(screen.queryByTestId("atlas-call-confirm")).toBeNull();

    act(() => {
      ws.receive({
        serverContent: {
          modelTurn: { parts: [{ inlineData: { data: "AAAA", mimeType: "audio/pcm" } }] },
        },
      });
      ws.receive({ serverContent: { outputTranscription: { text: "Crio a tarefa…" } } });
      ws.receive({ serverContent: { generationComplete: true } });
      ws.receive({ serverContent: { turnComplete: true } });
      ws.receive({ serverContent: { inputTranscription: { text: "Sim." } } });
      ws.receive({
        toolCall: {
          functionCalls: [
            {
              id: "fc2",
              name: "criar_tarefa",
              args: { titulo: "Comprar pão", confirm_id: "cf_AAAAAAAAAAAAAAAAAAAAAAAA" },
            },
          ],
        },
      });
    });
    await settle();
    expect(api.toolCalls).toHaveLength(2);
    expect(screen.queryByTestId("atlas-call-readback")).toBeNull();
  });

  it("a decision with tap_required shows the read-back and “Confirmar”, which sends the nonce", async () => {
    let n = 0;
    api.toolAnswer = (request) =>
      (n += 1) === 1
        ? ok({
            tool: request.tool,
            outcome: "confirm",
            readback: "Aprovo o pedido «Publicar o site» do Hermes?",
            confirm_id: "cf_AAAAAAAAAAAAAAAAAAAAAAAA",
            expires_at: new Date(Date.now() + 60_000).toISOString(),
            ui_nonce: "nonce_BBBBBBBBBBBBBBBBBBBBBBBB",
            tap_required: true,
          })
        : ok({ tool: request.tool, outcome: "result", result: { decided: true } });
    const ws = await openLiveCall();
    act(() => {
      ws.receive({
        toolCall: {
          functionCalls: [
            {
              id: "fc1",
              name: "decidir_aprovacao",
              args: { aprovacao_id: "a1", decisao: "approved" },
            },
          ],
        },
      });
    });
    await settle();
    const panel = screen.getByTestId("atlas-call-confirm");
    expect(panel).toHaveTextContent("Aprovo o pedido «Publicar o site» do Hermes?");
    fireEvent.click(within(panel).getByRole("button", { name: "Confirmar" }));
    await settle();
    expect(api.toolCalls[1]).toMatchObject({
      confirm_id: "cf_AAAAAAAAAAAAAAAAAAAAAAAA",
      ui_nonce: "nonce_BBBBBBBBBBBBBBBBBBBBBBBB",
    });
    expect(screen.queryByTestId("atlas-call-confirm")).toBeNull();
  });

  it("a tap-only Hermes command shows the exact command on the confirm panel", async () => {
    api.toolAnswer = (request) =>
      ok({
        tool: request.tool,
        outcome: "confirm",
        readback: "Autorizo o Atlas a correr este comando?",
        confirm_id: "cf_AAAAAAAAAAAAAAAAAAAAAAAA",
        expires_at: new Date(Date.now() + 60_000).toISOString(),
        ui_nonce: "nonce_BBBBBBBBBBBBBBBBBBBBBBBB",
        tap_required: true,
        command: "rm -rf /tmp/build-cache",
      });
    const ws = await openLiveCall();
    act(() => {
      ws.receive({
        toolCall: {
          functionCalls: [
            {
              id: "fc1",
              name: "decidir_comando_atlas",
              args: { handoff_id: "h1", escolha: "once" },
            },
          ],
        },
      });
    });
    await settle();
    expect(screen.getByTestId("atlas-call-confirm-command")).toHaveTextContent(
      "rm -rf /tmp/build-cache",
    );
  });

  it("a hidden tab keeps the call (switching tabs on the Mac must not hang up)", async () => {
    await openLiveCall();
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    try {
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await settle();
    } finally {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    }
    expect(api.beacons).toEqual([]);
    expect(api.endCalls).toEqual([]);
    expect(screen.getByRole("dialog", { name: "Chamada com o Atlas" })).toHaveAttribute(
      "data-phase",
      "live",
    );
  });

  it("pagehide hangs up with a beacon and says why", async () => {
    await openLiveCall();
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    await settle();
    expect(api.beacons.map((b) => b.path)).toContain("/api/atlas/call/end");
    expect(screen.getByRole("alert")).toHaveTextContent(CALL_MESSAGES.pageClosed);
  });

  it("the system muting the mic (iOS screen lock) hangs up and says why", async () => {
    await openLiveCall();
    act(() => audios[0]?.events?.onMicLost());
    await settle();
    expect(api.endCalls).toEqual([expect.objectContaining({ end_reason: "error" })]);
    expect(screen.getByRole("alert")).toHaveTextContent(CALL_MESSAGES.micLost);
  });

  it("unmounting the page during a call ends it (client navigation fires no pagehide)", async () => {
    await openLiveCall();
    cleanup();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await flush(10);
    });
    expect(api.endCalls).toEqual([expect.objectContaining({ end_reason: "hangup" })]);
  });

  it("survives StrictMode's simulated unmount (npm run dev)", async () => {
    render(
      <StrictMode>
        <AtlasCallButton deps={deps} />
      </StrictMode>,
    );
    fireEvent.click(screen.getByRole("button", { name: /ligar/i }));
    await settle();
    act(() => FakeSocket.last().handshake());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await flush(10);
    });
    expect(screen.getByRole("dialog", { name: "Chamada com o Atlas" })).toHaveAttribute(
      "data-phase",
      "live",
    );
    expect(api.endCalls).toEqual([]);
  });

  it("⌘K twice on the same mounted page: ?ligar=1 opens the view each time", async () => {
    search = new URLSearchParams("ligar=1");
    const replace = vi.spyOn(window.history, "replaceState");
    window.history.pushState(null, "", "/atlas?ligar=1");
    const { rerender } = render(<AtlasCallButton deps={deps} />);
    expect(screen.getByRole("dialog", { name: "Chamada com o Atlas" })).toHaveAttribute(
      "data-phase",
      "idle",
    );

    fireEvent.click(screen.getByRole("button", { name: "Fechar" }));
    expect(replace.mock.calls.at(-1)?.[2]).toBe("/atlas");
    search = new URLSearchParams(); // Next's hooks follow replaceState
    rerender(<AtlasCallButton deps={deps} />);
    expect(screen.queryByRole("dialog", { name: "Chamada com o Atlas" })).toBeNull();

    search = new URLSearchParams("ligar=1"); // the second ⌘K
    rerender(<AtlasCallButton deps={deps} />);
    expect(screen.getByRole("dialog", { name: "Chamada com o Atlas" })).toBeInTheDocument();
    replace.mockRestore();
  });

  it("?ligar=1 on a server without a voice key: what to set, and no call view", async () => {
    search = new URLSearchParams("ligar=1");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ sessions: [], has_more: false, next_offset: null })),
    );
    render(<AtlasChat callDeps={deps} setup={{ chat: true, voice: false }} />);
    expect(await screen.findByTestId("atlas-voice-not-set-up")).toHaveTextContent(
      "define GEMINI_VOICE_API_KEY",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    vi.unstubAllGlobals();
  });
});
