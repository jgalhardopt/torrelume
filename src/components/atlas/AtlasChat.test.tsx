/**
 * `/atlas` in the browser, with `fetch` stubbed: no network, no Hermes. The chat
 * stream is a `ReadableStream` the test pushes frames into one at a time, so "deltas render" means
 * they render as they arrive, not only once the stream is over.
 */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AtlasChatEvent } from "@/lib/atlas/chat-contract";

const recognizer = vi.hoisted(() => ({
  handlers: null as {
    onChunk?: (chunk: { final: string; interim: string }) => void;
    onEnd?: () => void;
  } | null,
  supported: false,
}));

vi.mock("@/lib/speech/recognition", () => ({
  isDictationSupported: () => recognizer.supported,
  createRecognizer: () =>
    recognizer.supported
      ? {
          start: (handlers: Record<string, unknown>) => {
            recognizer.handlers = handlers;
          },
          stop: () => recognizer.handlers?.onEnd?.(),
        }
      : null,
}));

const { AtlasChat } = await import("./AtlasChat");

/* ---------------------------------------------------------------------------------------------- */

interface Call {
  readonly url: string;
  readonly method: string;
  readonly body: unknown;
  readonly signal: AbortSignal | undefined;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const EMPTY_SESSIONS = { sessions: [], has_more: false, next_offset: null };

/** A chat stream the test feeds. */
function openStream() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(ctrl) {
      controller = ctrl;
    },
  });
  return {
    response: new Response(body, {
      status: 200,
      headers: { "content-type": "text/event-stream; charset=utf-8" },
    }),
    async push(event: AtlasChatEvent) {
      await act(async () => {
        controller.enqueue(
          encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`),
        );
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    },
    fail() {
      try {
        controller.error(new DOMException("aborted", "AbortError"));
      } catch {
        // already closed
      }
    },
  };
}

type Handler = (call: Call) => Response | Promise<Response>;

function stubFetch(handler: Handler) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
      const call: Call = {
        url: String(input),
        method: init.method ?? "GET",
        body: typeof init.body === "string" ? (JSON.parse(init.body) as unknown) : undefined,
        signal: init.signal ?? undefined,
      };
      calls.push(call);
      return handler(call);
    }),
  );
  return calls;
}

async function sendMessage(text: string) {
  const user = userEvent.setup();
  const field = await screen.findByTestId("atlas-composer");
  await waitFor(() => expect(field).toBeEnabled());
  await user.type(field, text);
  await user.keyboard("{Enter}");
  return user;
}

beforeEach(() => {
  recognizer.supported = false;
  recognizer.handlers = null;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/* ---------------------------------------------------------------------------------------------- */

describe("AtlasChat", () => {
  it("streams deltas into the reply as they arrive, then goes idle (teal)", async () => {
    const stream = openStream();
    const calls = stubFetch((call) =>
      call.url === "/api/atlas/chat" ? stream.response : json(EMPTY_SESSIONS),
    );
    render(<AtlasChat />);
    await waitFor(() =>
      expect(screen.getByTestId("atlas-status")).toHaveAttribute("data-state", "ok"),
    );

    await sendMessage("Olá Atlas");
    const chat = calls.find((call) => call.url === "/api/atlas/chat");
    expect(chat?.method).toBe("POST");
    expect(chat?.body).toEqual({ message: "Olá Atlas" });
    expect(screen.getByTestId("atlas-composer")).toHaveValue("");
    // Stop shows from the moment of sending, before the first byte.
    expect(screen.getByTestId("atlas-stop")).toBeInTheDocument();
    expect(screen.getByTestId("atlas-status")).toHaveAttribute("data-state", "working");

    await stream.push({
      type: "session",
      id: "api_1_a",
      title: "7 dez 2026, 23:50",
      created: true,
    });
    await stream.push({ type: "run", run_id: "run_1" });
    await stream.push({ type: "delta", text: "Bom ", message_id: "m1" });
    const reply = () =>
      screen.getAllByTestId("atlas-message").find((el) => el.dataset.role === "assistant")!;
    expect(reply()).toHaveTextContent("Bom");
    expect(reply()).toHaveAttribute("data-pending", "true");

    await stream.push({ type: "tool", name: "web_search", status: "started", id: "t1" });
    expect(within(reply()).getByTestId("atlas-tool")).toHaveAttribute("data-status", "started");
    await stream.push({ type: "tool", name: "web_search", status: "completed", id: "t1" });
    expect(within(reply()).getAllByTestId("atlas-tool")).toHaveLength(1);
    expect(within(reply()).getByTestId("atlas-tool")).toHaveAttribute("data-status", "completed");

    await stream.push({ type: "delta", text: "**dia**", message_id: "m1" });
    expect(reply()).toHaveTextContent("Bom dia");
    await stream.push({ type: "done", status: "completed" });

    await waitFor(() => expect(screen.getByTestId("atlas-send")).toBeInTheDocument());
    expect(reply()).toHaveAttribute("data-pending", "false");
    expect(screen.getByTestId("atlas-status")).toHaveAttribute("data-state", "ok");
    // The new conversation is in the list and is the heading.
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("7 dez 2026, 23:50");
    expect(
      within(screen.getByRole("list", { name: "Conversas" })).getByText("7 dez 2026, 23:50"),
    ).toBeInTheDocument();
  });

  it("Shift+Enter is a new line, not a send", async () => {
    const calls = stubFetch(() => json(EMPTY_SESSIONS));
    render(<AtlasChat />);
    const user = userEvent.setup();
    const field = await screen.findByTestId("atlas-composer");
    await user.type(field, "linha 1{Shift>}{Enter}{/Shift}linha 2");
    expect(field).toHaveValue("linha 1\nlinha 2");
    expect(calls.some((call) => call.url === "/api/atlas/chat")).toBe(false);
  });

  it("Stop aborts the stream and calls the stop route for the known run", async () => {
    const stream = openStream();
    const calls = stubFetch((call) => {
      if (call.url === "/api/atlas/chat") {
        call.signal?.addEventListener("abort", () => stream.fail());
        return stream.response;
      }
      if (call.url.endsWith("/stop")) return json({ ok: true });
      return json(EMPTY_SESSIONS);
    });
    render(<AtlasChat />);
    const user = await sendMessage("Faz uma coisa longa");
    await stream.push({ type: "session", id: "api_1_a", title: "x", created: true });
    await stream.push({ type: "run", run_id: "run_9" });
    await stream.push({ type: "delta", text: "A começar" });

    await user.click(screen.getByTestId("atlas-stop"));

    const chat = calls.find((call) => call.url === "/api/atlas/chat");
    expect(chat?.signal?.aborted).toBe(true);
    const stop = calls.find((call) => call.url === "/api/atlas/runs/run_9/stop");
    expect(stop?.method).toBe("POST");
    expect(await screen.findByText("Parado.")).toBeInTheDocument();
    expect(screen.getByText("A começar")).toBeInTheDocument();
    expect(screen.getByTestId("atlas-send")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    // Atlas had answered: the conversation is kept, so nothing is read back or deleted.
    expect(calls.some((call) => call.url.includes("/messages"))).toBe(false);
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  describe("an early Stop in a new conversation", () => {
    const NEW_ID = "api_1_new";
    const conversations = () => screen.getByRole("list", { name: "Conversas" });

    /** A chat that stays open until aborted; `messages` answers the history read. */
    function setup(messages: () => Response) {
      const streams: ReturnType<typeof openStream>[] = [];
      const calls = stubFetch((call) => {
        if (call.url === "/api/atlas/chat") {
          const stream = openStream();
          streams.push(stream);
          call.signal?.addEventListener("abort", () => stream.fail());
          return stream.response;
        }
        if (call.url.endsWith("/stop")) return json({ ok: true });
        if (call.url.includes("/messages")) return messages();
        if (call.method === "DELETE") return json({ ok: true });
        return json(EMPTY_SESSIONS);
      });
      return { calls, streams };
    }

    it("deletes the conversation it just made when Hermes holds no message", async () => {
      const { calls, streams } = setup(() =>
        json({ messages: [], has_more: false, next_offset: null }),
      );
      render(<AtlasChat />);
      const user = await sendMessage("Olá");
      await streams[0]!.push({ type: "session", id: NEW_ID, title: "8 dez, 10:00", created: true });
      expect(within(conversations()).getByText("8 dez, 10:00")).toBeInTheDocument();

      await user.click(screen.getByTestId("atlas-stop"));

      expect(await screen.findByText("Parado.")).toBeInTheDocument();
      await waitFor(() =>
        expect(calls.find((call) => call.method === "DELETE")?.url).toBe(
          `/api/atlas/sessions/${NEW_ID}`,
        ),
      );
      await waitFor(() =>
        expect(within(conversations()).queryByText("8 dez, 10:00")).not.toBeInTheDocument(),
      );
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Atlas");
      expect(
        calls.some((call) => call.url === `/api/atlas/sessions/${NEW_ID}/messages?offset=0`),
      ).toBe(true);
      // No run id was known: there was no run to stop from here.
      expect(calls.some((call) => call.url.endsWith("/stop"))).toBe(false);

      // The next message starts a new conversation instead of writing to the deleted one.
      await user.type(screen.getByTestId("atlas-composer"), "De novo");
      await user.keyboard("{Enter}");
      const chats = calls.filter((call) => call.url === "/api/atlas/chat");
      expect(chats).toHaveLength(2);
      expect(chats[1]!.body).toEqual({ message: "De novo" });
    });

    it("waits for the stop call of a known run before reading the conversation", async () => {
      let releaseStop!: () => void;
      const stopDone = new Promise<void>((resolve) => {
        releaseStop = resolve;
      });
      const streams: ReturnType<typeof openStream>[] = [];
      const calls = stubFetch(async (call) => {
        if (call.url === "/api/atlas/chat") {
          const stream = openStream();
          streams.push(stream);
          call.signal?.addEventListener("abort", () => stream.fail());
          return stream.response;
        }
        if (call.url.endsWith("/stop")) {
          await stopDone;
          return json({ ok: true });
        }
        if (call.url.includes("/messages"))
          return json({ messages: [], has_more: false, next_offset: null });
        if (call.method === "DELETE") return json({ ok: true });
        return json(EMPTY_SESSIONS);
      });
      render(<AtlasChat />);
      const user = await sendMessage("Olá");
      await streams[0]!.push({ type: "session", id: NEW_ID, title: "Nova", created: true });
      await streams[0]!.push({ type: "run", run_id: "run_7" });

      await user.click(screen.getByTestId("atlas-stop"));
      expect(await screen.findByText("Parado.")).toBeInTheDocument();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(calls.some((call) => call.url.includes("/messages"))).toBe(false);
      // Held as running meanwhile, so nothing can be sent to a conversation about to go.
      expect(screen.getByTestId("atlas-stop")).toBeInTheDocument();

      await act(async () => releaseStop());
      await waitFor(() => expect(calls.some((call) => call.method === "DELETE")).toBe(true));
      await waitFor(() => expect(screen.getByTestId("atlas-send")).toBeInTheDocument());
    });

    it("keeps the conversation when Hermes already holds a message", async () => {
      const { calls, streams } = setup(() =>
        json({
          messages: [{ id: "1", role: "user", content: "Olá", created_at: null }],
          has_more: false,
          next_offset: null,
        }),
      );
      render(<AtlasChat />);
      const user = await sendMessage("Olá");
      await streams[0]!.push({ type: "session", id: NEW_ID, title: "Fica", created: true });
      await user.click(screen.getByTestId("atlas-stop"));

      await waitFor(() => expect(screen.getByTestId("atlas-send")).toBeInTheDocument());
      expect(calls.some((call) => call.url.includes("/messages"))).toBe(true);
      expect(calls.some((call) => call.method === "DELETE")).toBe(false);
      expect(within(conversations()).getByText("Fica")).toBeInTheDocument();
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Fica");
    });

    it("keeps the conversation when its messages cannot be read", async () => {
      const { calls, streams } = setup(() =>
        json({ error: { code: "atlas_offline", message: "Atlas offline." } }, 503),
      );
      render(<AtlasChat />);
      const user = await sendMessage("Olá");
      await streams[0]!.push({ type: "session", id: NEW_ID, title: "Fica", created: true });
      await user.click(screen.getByTestId("atlas-stop"));

      await waitFor(() => expect(screen.getByTestId("atlas-send")).toBeInTheDocument());
      expect(calls.some((call) => call.url.includes("/messages"))).toBe(true);
      expect(calls.some((call) => call.method === "DELETE")).toBe(false);
      expect(within(conversations()).getByText("Fica")).toBeInTheDocument();
    });

    it("never deletes a conversation opened from the list, even an empty one", async () => {
      const calls = stubFetch((call) => {
        if (call.url === "/api/atlas/chat") {
          const stream = openStream();
          call.signal?.addEventListener("abort", () => stream.fail());
          return stream.response;
        }
        if (call.url.includes("/messages"))
          return json({ messages: [], has_more: false, next_offset: null });
        if (call.method === "DELETE") return json({ ok: true });
        return json({
          sessions: [
            {
              id: "api_1_old",
              title: "Vazia",
              created_at: null,
              updated_at: null,
              message_count: 0,
            },
          ],
          has_more: false,
          next_offset: null,
        });
      });
      render(<AtlasChat />);
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: /^Vazia/ }));
      expect(await screen.findByText("Esta conversa ainda não tem mensagens.")).toBeInTheDocument();
      const reads = calls.filter((call) => call.url.includes("/messages")).length;

      await sendMessage("Olá");
      await user.click(screen.getByTestId("atlas-stop"));

      await waitFor(() => expect(screen.getByTestId("atlas-send")).toBeInTheDocument());
      expect(calls.find((call) => call.url === "/api/atlas/chat")?.body).toEqual({
        session_id: "api_1_old",
        message: "Olá",
      });
      expect(calls.filter((call) => call.url.includes("/messages"))).toHaveLength(reads);
      expect(calls.some((call) => call.method === "DELETE")).toBe(false);
      expect(within(conversations()).getByText("Vazia")).toBeInTheDocument();
    });
  });

  it("shows the approval card and posts the choice", async () => {
    const stream = openStream();
    const calls = stubFetch((call) => {
      if (call.url === "/api/atlas/chat") return stream.response;
      if (call.url.endsWith("/approval")) return json({ ok: true });
      return json(EMPTY_SESSIONS);
    });
    render(<AtlasChat />);
    const user = await sendMessage("Limpa o disco");
    await stream.push({ type: "session", id: "api_1_a", title: "x", created: true });
    await stream.push({ type: "run", run_id: "run_2" });
    await stream.push({
      type: "approval",
      run_id: "run_2",
      request_id: "req_1",
      command: "rm -rf /tmp/cache <b>",
      description: "Apagar a cache **antiga**",
      choices: ["once", "deny"],
    });

    const card = screen.getByTestId("atlas-approval");
    expect(within(card).getByTestId("atlas-approval-command")).toHaveTextContent(
      "rm -rf /tmp/cache <b>",
    );
    // Plain text, not markdown.
    expect(within(card).getByText("Apagar a cache **antiga**")).toBeInTheDocument();
    expect(screen.getByTestId("atlas-status")).toHaveAttribute("data-state", "waiting");

    await user.click(within(card).getByRole("button", { name: "Permitir uma vez" }));
    const posted = calls.find((call) => call.url === "/api/atlas/runs/run_2/approval");
    expect(posted?.method).toBe("POST");
    expect(posted?.body).toEqual({ choice: "once", request_id: "req_1" });
    await waitFor(() => expect(screen.queryByTestId("atlas-approval")).not.toBeInTheDocument());

    await stream.push({ type: "delta", text: "Feito." });
    await stream.push({ type: "done", status: "completed" });
    expect(await screen.findByText("Feito.")).toBeInTheDocument();
  });

  it("a second approval of the same run survives the answer to the first", async () => {
    const stream = openStream();
    let answer: (response: Response) => void = () => undefined;
    stubFetch((call) => {
      if (call.url === "/api/atlas/chat") return stream.response;
      if (call.url.endsWith("/approval"))
        return new Promise<Response>((resolve) => {
          answer = resolve;
        });
      return json(EMPTY_SESSIONS);
    });
    render(<AtlasChat />);
    const user = await sendMessage("x");
    await stream.push({ type: "run", run_id: "run_5" });
    await stream.push({
      type: "approval",
      run_id: "run_5",
      request_id: "req_1",
      command: "rm a",
      description: "",
      choices: ["once", "deny"],
    });
    await user.click(screen.getByRole("button", { name: "Permitir uma vez" }));
    // Hermes moves on and asks again before the first answer's response is back.
    await stream.push({
      type: "approval",
      run_id: "run_5",
      request_id: "req_2",
      command: "rm b",
      description: "",
      choices: ["once", "deny"],
    });
    await act(async () => {
      answer(json({ ok: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const card = screen.getByTestId("atlas-approval");
    expect(within(card).getByTestId("atlas-approval-command")).toHaveTextContent("rm b");
    expect(within(card).getByRole("button", { name: "Permitir uma vez" })).toBeEnabled();
  });

  it("posts deny too, and keeps the card with an error when the post fails", async () => {
    const stream = openStream();
    const calls = stubFetch((call) => {
      if (call.url === "/api/atlas/chat") return stream.response;
      if (call.url.endsWith("/approval"))
        return json({ error: { code: "not_found", message: "Conversa não encontrada." } }, 404);
      return json(EMPTY_SESSIONS);
    });
    render(<AtlasChat />);
    const user = await sendMessage("x");
    await stream.push({ type: "run", run_id: "run_3" });
    await stream.push({
      type: "approval",
      run_id: "run_3",
      command: "ls",
      description: "",
      choices: ["deny"],
    });
    const card = screen.getByTestId("atlas-approval");
    expect(within(card).queryByRole("button", { name: "Permitir uma vez" })).toBeNull();
    await user.click(within(card).getByRole("button", { name: "Recusar" }));
    expect(calls.find((call) => call.url.endsWith("/approval"))?.body).toEqual({ choice: "deny" });
    expect(await within(card).findByRole("alert")).toHaveTextContent("Conversa não encontrada.");
  });

  it("a command that is not shown whole can only be denied, and the card says why", async () => {
    const stream = openStream();
    stubFetch((call) => (call.url === "/api/atlas/chat" ? stream.response : json(EMPTY_SESSIONS)));
    render(<AtlasChat />);
    await sendMessage("Corre o script");
    await stream.push({ type: "run", run_id: "run_4" });
    await stream.push({
      type: "approval",
      run_id: "run_4",
      command: `echo ${"x".repeat(100)}…`,
      description: "",
      // Even if a server offered it, the card does not.
      choices: ["once", "deny"],
      withheld: "clipped",
    });
    const card = screen.getByTestId("atlas-approval");
    expect(within(card).queryByRole("button", { name: "Permitir uma vez" })).toBeNull();
    expect(within(card).getByRole("button", { name: "Recusar" })).toBeEnabled();
    expect(within(card).getByTestId("atlas-approval-withheld")).toHaveTextContent(
      "O comando é longo demais para o mostrar inteiro, por isso aqui só o podes recusar.",
    );
  });

  it("no Atlas on this server: says what to set, calls nothing, and is no error", async () => {
    const calls = stubFetch(() => json(EMPTY_SESSIONS));
    render(<AtlasChat setup={{ chat: false, voice: false }} />);
    const panel = screen.getByTestId("atlas-not-set-up");
    expect(panel).toHaveTextContent("O Atlas não está configurado");
    expect(panel).toHaveTextContent("ATLAS_API_URL e ATLAS_API_KEY");
    expect(screen.getByTestId("atlas-voice-not-set-up")).toHaveTextContent("GEMINI_VOICE_API_KEY");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByTestId("atlas-unavailable")).toBeNull();
    expect(screen.queryByTestId("atlas-call-open")).toBeNull();
    expect(screen.getByTestId("atlas-status")).toHaveTextContent("Por configurar");
    expect(screen.getByTestId("atlas-composer")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Nova conversa" })).toBeDisabled();
    expect(calls).toHaveLength(0);
  });

  it("the chat without a voice key: no call button, and no notice nobody asked for", async () => {
    stubFetch(() => json(EMPTY_SESSIONS));
    render(<AtlasChat setup={{ chat: true, voice: false }} />);
    expect(await screen.findByTestId("atlas-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("atlas-call-open")).toBeNull();
    expect(screen.queryByTestId("atlas-voice-not-set-up")).toBeNull();
  });

  it("the voice without the chat: the call button is there", async () => {
    stubFetch(() => json(EMPTY_SESSIONS));
    render(<AtlasChat setup={{ chat: false, voice: true }} />);
    expect(screen.getByTestId("atlas-call-open")).toBeInTheDocument();
    expect(screen.getByTestId("atlas-not-set-up")).toBeInTheDocument();
    expect(screen.queryByTestId("atlas-voice-not-set-up")).toBeNull();
  });

  it("shows Atlas offline (503) and disables the composer", async () => {
    stubFetch(() => json({ error: { code: "atlas_offline", message: "Atlas offline." } }, 503));
    render(<AtlasChat />);
    expect(await screen.findByTestId("atlas-unavailable")).toHaveTextContent("Atlas offline.");
    expect(screen.getByTestId("atlas-status")).toHaveAttribute("data-state", "offline");
    expect(screen.getByTestId("atlas-composer")).toBeDisabled();
  });

  it("shows mal configurado (502)", async () => {
    stubFetch(() =>
      json({ error: { code: "atlas_misconfigured", message: "Atlas mal configurado." } }, 502),
    );
    render(<AtlasChat />);
    expect(await screen.findByTestId("atlas-unavailable")).toHaveTextContent(
      "Atlas mal configurado.",
    );
  });

  it("a failed turn offers Tentar de novo without a second user bubble", async () => {
    let turn = 0;
    const streams = [openStream(), openStream()];
    const calls = stubFetch((call) =>
      call.url === "/api/atlas/chat" ? streams[turn++]!.response : json(EMPTY_SESSIONS),
    );
    render(<AtlasChat />);
    const user = await sendMessage("Olá");
    await streams[0]!.push({ type: "session", id: "api_1_a", title: "x", created: true });
    await streams[0]!.push({
      type: "error",
      code: "run_failed",
      message: "O Atlas não conseguiu concluir o pedido.",
    });
    const retry = await screen.findByRole("button", { name: "Tentar de novo" });
    await user.click(retry);

    const chats = calls.filter((call) => call.url === "/api/atlas/chat");
    expect(chats).toHaveLength(2);
    // The retry continues the session the first attempt created.
    expect(chats[1]?.body).toEqual({ session_id: "api_1_a", message: "Olá" });
    await streams[1]!.push({ type: "delta", text: "Agora sim." });
    await streams[1]!.push({ type: "done", status: "completed" });
    expect(await screen.findByText("Agora sim.")).toBeInTheDocument();
    const roles = screen.getAllByTestId("atlas-message").map((el) => el.dataset.role);
    expect(roles).toEqual(["user", "assistant"]);
  });

  it("a stream that ends without done or error is an error, not a silent stop", async () => {
    const encoder = new TextEncoder();
    stubFetch((call) =>
      call.url === "/api/atlas/chat"
        ? new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(
                  encoder.encode('event: delta\ndata: {"type":"delta","text":"meio"}\n\n'),
                );
                controller.close();
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          )
        : json(EMPTY_SESSIONS),
    );
    render(<AtlasChat />);
    await sendMessage("Olá");
    expect(await screen.findByText("A ligação ao Atlas caiu a meio.")).toBeInTheDocument();
  });

  it("opens a past conversation, reads every history page and puts older pages first", async () => {
    const calls = stubFetch((call) => {
      if (call.url.startsWith("/api/atlas/sessions?"))
        return json({
          sessions: [
            {
              id: "api_1_a",
              title: "Plano da semana",
              created_at: "2026-12-07T22:00:00.000Z",
              updated_at: "2026-12-07T22:05:00.000Z",
              message_count: 3,
            },
          ],
          has_more: false,
          next_offset: null,
        });
      // Newest page first (offset counts back from the newest row).
      if (call.url.endsWith("messages?offset=0"))
        return json({
          messages: [{ id: "2", role: "assistant", content: "Último", created_at: null }],
          has_more: true,
          next_offset: 200,
        });
      return json({
        messages: [{ id: "1", role: "user", content: "Primeiro", created_at: null }],
        has_more: false,
        next_offset: null,
      });
    });
    render(<AtlasChat />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Plano da semana/ }));
    expect(await screen.findByText("Último")).toBeInTheDocument();
    const first = screen.getByText("Primeiro");
    expect(
      first.compareDocumentPosition(screen.getByText("Último")) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(calls.map((call) => call.url)).toContain(
      "/api/atlas/sessions/api_1_a/messages?offset=200",
    );
  });

  it("does not send while a conversation's history is still loading", async () => {
    let release!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const calls = stubFetch((call) => {
      if (call.url.startsWith("/api/atlas/sessions?"))
        return json({
          sessions: [
            { id: "api_1_a", title: "Lenta", created_at: null, updated_at: null, message_count: 1 },
          ],
          has_more: false,
          next_offset: null,
        });
      if (call.url.includes("/messages")) return pending;
      return json({});
    });
    render(<AtlasChat />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Lenta/ }));
    const field = screen.getByTestId("atlas-composer");
    await user.type(field, "Já?");
    expect(screen.getByTestId("atlas-send")).toBeDisabled();
    await user.keyboard("{Enter}");
    expect(calls.some((call) => call.url === "/api/atlas/chat")).toBe(false);

    await act(async () => {
      release(
        json({
          messages: [{ id: "1", role: "assistant", content: "Antiga", created_at: null }],
          has_more: false,
          next_offset: null,
        }),
      );
    });
    expect(await screen.findByText("Antiga")).toBeInTheDocument();
    expect(field).toHaveValue("Já?");
    expect(screen.getByTestId("atlas-send")).toBeEnabled();
  });

  it("a second click on the loading conversation: only the last read counts", async () => {
    const releases: ((response: Response) => void)[] = [];
    const calls = stubFetch((call) => {
      if (call.url.startsWith("/api/atlas/sessions?"))
        return json({
          sessions: [
            { id: "api_1_a", title: "Lenta", created_at: null, updated_at: null, message_count: 1 },
          ],
          has_more: false,
          next_offset: null,
        });
      if (call.url.includes("/messages"))
        return new Promise<Response>((resolve) => releases.push(resolve));
      return json({});
    });
    render(<AtlasChat />);
    const user = userEvent.setup();
    const row = await screen.findByRole("button", { name: /^Lenta/ });
    await user.click(row);
    await user.click(row);
    await waitFor(() => expect(releases).toHaveLength(2));
    const page = (content: string) =>
      json({
        messages: [{ id: "1", role: "assistant", content, created_at: null }],
        has_more: false,
        next_offset: null,
      });
    await act(async () => releases[0]!(page("Antiga")));

    // The second read is still out: a message sent now would be wiped when it lands.
    await user.type(screen.getByTestId("atlas-composer"), "Já?{Enter}");
    expect(calls.some((call) => call.url === "/api/atlas/chat")).toBe(false);
    await act(async () => releases[1]!(page("Antiga")));
    expect(await screen.findByText("Antiga")).toBeInTheDocument();
    expect(screen.getByTestId("atlas-send")).toBeEnabled();
  });

  it("deletes a conversation only after the confirm dialog", async () => {
    const calls = stubFetch((call) => {
      if (call.method === "DELETE") return json({ ok: true });
      return json({
        sessions: [
          {
            id: "api_1_a",
            title: "Velha",
            created_at: null,
            updated_at: null,
            message_count: null,
          },
        ],
        has_more: false,
        next_offset: null,
      });
    });
    render(<AtlasChat />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Apagar «Velha»" }));
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
    const dialog = await screen.findByTestId("atlas-delete-dialog");
    await user.click(within(dialog).getByRole("button", { name: "Apagar conversa" }));
    expect(calls.find((call) => call.method === "DELETE")?.url).toBe("/api/atlas/sessions/api_1_a");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Velha/ })).not.toBeInTheDocument(),
    );
  });

  it("hides the microphone when the browser cannot dictate", async () => {
    stubFetch(() => json(EMPTY_SESSIONS));
    render(<AtlasChat />);
    await screen.findByTestId("atlas-composer");
    await waitFor(() =>
      expect(screen.getByTestId("atlas-status")).toHaveAttribute("data-state", "ok"),
    );
    expect(screen.queryByTestId("dictation-button")).not.toBeInTheDocument();
    expect(screen.queryByTestId("dictation-unsupported")).not.toBeInTheDocument();
  });

  it("dictates pt-PT words into the field without sending", async () => {
    recognizer.supported = true;
    const calls = stubFetch(() => json(EMPTY_SESSIONS));
    render(<AtlasChat />);
    const user = userEvent.setup();
    const field = await screen.findByTestId("atlas-composer");
    await user.type(field, "Nota:");
    const mic = await screen.findByRole("button", { name: "Ditar mensagem" });
    await user.click(mic);
    act(() => recognizer.handlers?.onChunk?.({ final: "olá ", interim: "mund" }));
    expect(field).toHaveValue("Nota: olá mund");
    act(() => recognizer.handlers?.onChunk?.({ final: "olá mundo", interim: "" }));
    expect(field).toHaveValue("Nota: olá mundo");
    act(() => recognizer.handlers?.onEnd?.());
    expect(calls.some((call) => call.url === "/api/atlas/chat")).toBe(false);
  });

  it("a dictation can still be stopped when Atlas goes offline while it records", async () => {
    recognizer.supported = true;
    stubFetch((call) => {
      if (call.url.startsWith("/api/atlas/sessions?"))
        return json({
          sessions: [
            {
              id: "api_1_a",
              title: "Plano",
              created_at: null,
              updated_at: null,
              message_count: 1,
            },
          ],
          has_more: false,
          next_offset: null,
        });
      return json({ error: { code: "atlas_offline", message: "Atlas offline." } }, 503);
    });
    render(<AtlasChat />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Ditar mensagem" }));
    await user.click(await screen.findByText("Plano")); // its history answers 503
    expect(await screen.findByTestId("atlas-unavailable")).toBeInTheDocument();
    expect(screen.getByTestId("atlas-composer")).toBeDisabled();

    const mic = screen.getByRole("button", { name: "Parar ditado" });
    expect(mic).toBeEnabled();
    await user.click(mic);
    expect(screen.getByTestId("dictation-button")).toHaveAttribute("data-recording", "false");
  });
});
