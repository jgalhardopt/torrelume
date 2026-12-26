// @vitest-environment node
/** The chat's own client and stream mapper, on the demo's Atlas. */
import type { VisitorContext } from "./visitor";

const context = vi.hoisted(() => ({ current: { visitor: null, ip: null } as VisitorContext }));
vi.mock("./flag", async (original) => ({ ...(await original<object>()), DEMO_MODE: true }));
vi.mock("./visitor", async (original) => ({
  ...(await original<object>()),
  requestContext: async () => context.current,
}));

import { toAtlasMessages, toTorrelumeSessions } from "../atlas/chat-map";
import {
  createAtlasSession,
  deleteAtlasSession,
  getAtlasMessages,
  listAtlasSessions,
  openAtlasChatStream,
  renameAtlasSession,
  stopAtlasRun,
} from "../atlas/client";
import { mintVisitor, parseVisitor } from "./visitor";

const enter = () => {
  context.current = { visitor: parseVisitor(mintVisitor(), Date.now()), ip: null };
};
const sessions = async () =>
  toTorrelumeSessions((await listAtlasSessions({ limit: 20, offset: 0 })).items);
const messages = async (id: string) =>
  toAtlasMessages((await getAtlasMessages(id, { limit: 50, offset: 0 })).items);
/** Reads a whole reply with the clock running fast. */
async function ask(id: string, question: string): Promise<string> {
  const text = new Response(await openAtlasChatStream(id, question)).text();
  await vi.runAllTimersAsync();
  return text;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  enter();
});
afterEach(() => vi.useRealTimers());

describe("the demo's Atlas", () => {
  it("shows earlier conversations", async () => {
    const list = await sessions();
    expect(list.map((session) => session.title)).toEqual([
      "O que aconteceu de noite?",
      "Um preço para o plano anual",
    ]);
    expect((await messages(list[0]!.id)).map((message) => message.role)).toEqual([
      "user",
      "assistant",
    ]);
  });

  it("streams an answer with the visitor's own numbers, and keeps it", async () => {
    const { id } = await createAtlasSession("Hoje");
    const stream = await ask(id, "O que está à minha espera?");
    expect(stream).toMatch(/^event: run\.started/);
    expect(stream).toContain("event: tool.completed");
    expect(stream).toMatch(/event: done\ndata: \{\}\n\n$/);
    const [question, answer] = await messages(id);
    expect(question?.content).toBe("O que está à minha espera?");
    expect(answer?.content).toContain("Há 5 perguntas à tua espera");
    // What was streamed word by word is what was kept.
    const deltas = [...stream.matchAll(/event: assistant\.delta\ndata: (.*)\n/g)].map(
      (match) => (JSON.parse(match[1] as string) as { delta: string }).delta,
    );
    expect(deltas.join("").trim()).toBe(answer?.content);
  });

  it("says that it is a demo when it does not know", async () => {
    const { id } = await createAtlasSession("x");
    await ask(id, "Qual é a capital da Mongólia?");
    expect((await messages(id))[1]?.content).toContain("Nesta demonstração");
  });

  it("keeps conversations to their visitor", async () => {
    const { id } = await createAtlasSession("Segredo");
    await renameAtlasSession(id, "Só meu");
    expect((await sessions()).map((session) => session.title)).toContain("Só meu");
    enter();
    expect((await sessions()).map((session) => session.title)).not.toContain("Só meu");
    await expect(getAtlasMessages(id, { limit: 1, offset: 0 })).rejects.toMatchObject({
      kind: "not_found",
    });
  });

  it("deletes, and stops without complaint", async () => {
    const [first] = await sessions();
    await deleteAtlasSession(first!.id);
    expect(await sessions()).toHaveLength(1);
    await expect(stopAtlasRun("demo_run_1")).resolves.toBeUndefined();
  });

  it("stops writing when the reader goes away", async () => {
    const { id } = await createAtlasSession("x");
    const abort = new AbortController();
    const reader = (await openAtlasChatStream(id, "ajuda", { signal: abort.signal })).getReader();
    await reader.read();
    abort.abort();
    await vi.runAllTimersAsync();
    expect(await messages(id)).toHaveLength(1);
  });
});
