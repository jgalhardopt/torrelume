/**
 * Atlas in the demo: the few Hermes endpoints the chat uses, answered here. There is no model: each
 * reply is chosen by a word in the question and written ahead, with the visitor's own numbers in
 * it. Conversations are kept in the visitor's sandbox.
 */
import {
  isAssignedToOwner,
  ownerAgent,
  type AssignedTask,
  type OwnerCandidate,
} from "@/lib/agents/owner";
import { TORRELUME_SESSION_SOURCE, TORRELUME_TITLE_PREFIX } from "@/lib/atlas/chat-contract";
import { locale } from "@/i18n/config";
import { DAY, HOUR, seedId } from "./seed/context";
import { demoStore } from "./store/global";
import type { Json, Row } from "./store/types";
import { requestContext, type VisitorContext } from "./visitor";

type Text = readonly [en: string, pt: string];
type Message = { id: number; role: "user" | "assistant"; content: string; timestamp: number };
type Conversation = {
  id: string;
  title: string;
  started_at: number;
  last_active: number;
  messages: Message[];
};

const NOTE = "atlas";
const MAX_CONVERSATIONS = 20;
const MAX_MESSAGES = 60;
const say = ([en, pt]: Text): string => (locale() === "pt" ? pt : en);

/* ---------------------------------------- conversations ---------------------------------------- */

const EARLIER: readonly { key: string; ago: number; title: Text; turns: readonly Text[] }[] = [
  {
    key: "overnight",
    ago: 5 * HOUR,
    title: ["What happened overnight?", "O que aconteceu de noite?"],
    turns: [
      ["What happened overnight?", "O que aconteceu de noite?"],
      [
        "A quiet night.\n\n- **Bramble** checked 312 sailings and matched 42 bank lines. One transfer of €18.00 has no name.\n- **Wren** wrote seven more descriptions for the museum: 31 of 48.\n- **Fern** stopped at 23:40 with a question: may the winter timetable go online?\n\nThe night cost €0.31.",
        "Uma noite calma.\n\n- O **Bramble** conferiu 312 viagens e 42 movimentos do banco. Uma transferência de 18,00 € não tem nome.\n- A **Wren** escreveu mais sete descrições para o museu: 31 de 48.\n- A **Fern** parou às 23:40 com uma pergunta: o horário de inverno pode ir para o ar?\n\nA noite custou 0,31 €.",
      ],
    ],
  },
  {
    key: "price",
    ago: 2 * DAY,
    title: ["A price for the yearly plan", "Um preço para o plano anual"],
    turns: [
      ["What should a year of Tandem Timer cost?", "Quanto deve custar um ano de Tandem Timer?"],
      [
        "Moss asked 40 pairs. Most said between €20 and €30 a year, **for both people together**. Nobody liked paying per person.\n\nI would start at €24: two euros a month is easy to say out loud.",
        "O Moss perguntou a 40 pares. A maioria disse entre 20 € e 30 € por ano, **para as duas pessoas juntas**. Ninguém gostou de pagar por pessoa.\n\nEu começava nos 24 €: dois euros por mês é fácil de dizer em voz alta.",
      ],
    ],
  },
];

function seeded(anchor: number): Conversation[] {
  return EARLIER.map(({ key, ago, title, turns }) => {
    const start = Math.round(anchor / 1000) - ago * 60;
    return {
      id: `demo_${seedId(key).slice(0, 8)}`,
      title: `${TORRELUME_TITLE_PREFIX}${say(title)}`,
      started_at: start,
      last_active: start + turns.length * 30,
      messages: turns.map((turn, index) => ({
        id: index + 1,
        role: index % 2 === 0 ? "user" : "assistant",
        content: say(turn),
        timestamp: start + index * 30,
      })),
    };
  });
}

/** One visitor's conversations: read, changed and written back whole. */
class Conversations {
  readonly list: Conversation[];
  private readonly store = demoStore();

  constructor(private readonly context: VisitorContext) {
    const { visitor } = context;
    const sandbox = this.store.find(visitor);
    const { anchor } = sandbox?.baseline ?? this.store.baseline(visitor);
    this.list = structuredClone(
      (sandbox?.note<Json>(NOTE, null) as Conversation[] | null) ?? seeded(anchor),
    );
  }

  save(): void {
    this.list.sort((a, b) => b.last_active - a.last_active);
    const kept = this.list
      .slice(0, MAX_CONVERSATIONS)
      .map((c) => ({ ...c, messages: c.messages.slice(-MAX_MESSAGES) }));
    this.store.open(this.context.visitor, this.context.ip).setNote(NOTE, kept as unknown as Json);
  }

  rows(table: string): readonly Row[] {
    const { visitor } = this.context;
    return (
      this.store.find(visitor)?.rows(table) ?? this.store.baseline(visitor).tables[table] ?? []
    );
  }
}

/* ---------------------------------------- replies ---------------------------------------- */

type Reply = { readonly text: string; readonly tool?: string };

const quote = (text: unknown): string => `**${String(text).replace(/\*/g, "")}**`;

function waiting(state: Conversations): Reply {
  const pending = state
    .rows("approvals")
    .filter((row) => row.decision === "pending")
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  if (pending.length === 0) {
    return {
      tool: "approvals",
      text: say([
        "Nothing is waiting for you. Every question has an answer.",
        "Nada está à tua espera. Todas as perguntas têm resposta.",
      ]),
    };
  }
  const list = pending.map((row) => `- ${String(row.question)}`).join("\n");
  const count = pending.length;
  const head =
    count === 1
      ? say(["One question is waiting:", "Há uma pergunta à tua espera:"])
      : say([
          `${count} questions are waiting, oldest first:`,
          `Há ${count} perguntas à tua espera, da mais antiga para a mais recente:`,
        ]);
  return {
    tool: "approvals",
    text: `${head}\n\n${list}\n\n${say(["You can answer them in **Approvals**.", "Podes responder em **Aprovações**."])}`,
  };
}

function today(state: Conversations): Reply {
  const now = Date.now();
  const owner = ownerAgent(state.rows("agents") as unknown as OwnerCandidate[])?.id ?? null;
  const mine = state
    .rows("tasks")
    .filter(
      (row) =>
        isAssignedToOwner(row as unknown as AssignedTask, owner) &&
        !["done", "cancelled"].includes(String(row.status)) &&
        row.deleted_at === null &&
        row.deadline_at !== null &&
        Date.parse(String(row.deadline_at)) < now + DAY * 60_000,
    )
    .sort((a, b) => Date.parse(String(a.deadline_at)) - Date.parse(String(b.deadline_at)));
  const list = mine.map((row) => `- ${quote(row.title)}`).join("\n");
  return {
    tool: "calendar",
    text:
      mine.length === 0
        ? say([
            "Nothing of yours is due in the next day. A good moment for the museum recordings.",
            "Nada teu tem prazo nas próximas 24 horas. Bom momento para as gravações do museu.",
          ])
        : `${say(["Due within a day, soonest first:", "Com prazo nas próximas 24 horas, por ordem:"])}\n\n${list}\n\n${say(["I would begin with the first and leave the rest until after lunch.", "Eu começava pela primeira e deixava o resto para depois do almoço."])}`,
  };
}

const TOPICS: readonly {
  readonly words: RegExp;
  readonly reply: (state: Conversations) => Reply;
}[] = [
  { words: /approv|decid|question|waiting|aprova|decis|pergunta|espera|pendente/i, reply: waiting },
  {
    words:
      /today|tomorrow|morning|\bday\b|\bdue\b|deadline|calendar|hoje|amanh|\bdia\b|prazo|agenda/i,
    reply: today,
  },
  {
    words: /spend|spent|cost|budget|money|euro|gast|custo|orçament|dinheiro/i,
    reply: () => ({
      tool: "ledger",
      text: say([
        "The fleet has a budget of €80 a month and is well inside it.\n\n- **Fern** builds the most, so she spends the most.\n- **Juniper** is close to today's limit after two long reviews.\n- **Bramble** costs a few cents a night.\n\nThe details are in **Sentinel**.",
        "Os agentes têm um orçamento de 80 € por mês e estão bem dentro dele.\n\n- A **Fern** é quem mais constrói, por isso é quem mais gasta.\n- A **Juniper** está perto do limite de hoje, depois de duas revisões longas.\n- O **Bramble** custa uns cêntimos por noite.\n\nOs detalhes estão na **Sentinela**.",
      ]),
    }),
  },
  {
    words: /ferr(y|ies)|timetable|delay|maud|horário|atraso|barco/i,
    reply: () => ({
      tool: "projects",
      text: say([
        "**Fennimoor Ferries** is nearly there.\n\n- The winter timetable is checked and waits for your yes.\n- Live delays work; Fern is placing the new time next to the old one.\n- Maud's printed timetable reaches the piers on Friday.\n\nIf you approve the release now, the site is ahead of the paper.",
        "O **Fennimoor Ferries** está quase.\n\n- O horário de inverno está conferido e espera pelo teu sim.\n- Os atrasos em direto funcionam; a Fern está a pôr a hora nova ao lado da antiga.\n- O horário impresso da Maud chega aos cais na sexta.\n\nSe aprovares agora, o site chega antes do papel.",
      ]),
    }),
  },
  {
    words: /who are you|what can you|help|quem és|o que (sabes|podes)|ajuda/i,
    reply: () => ({
      text: say([
        "I am Atlas. I keep an eye on the projects, sort what arrives and tell you what cannot wait.\n\nIn a real install I run on a model you choose, and I can create tasks, move deadlines and hand work to an agent. **Here in the demo my answers are written ahead**, so nothing you type leaves this page.\n\nTry: *What is waiting for me?* or *What is due today?*",
        "Sou o Atlas. Vigio os projetos, ordeno o que chega e digo-te o que não pode esperar.\n\nNuma instalação real corro num modelo à tua escolha e posso criar tarefas, mudar prazos e entregar trabalho a um agente. **Aqui na demonstração as respostas estão escritas de antemão**, por isso nada do que escreves sai desta página.\n\nExperimenta: *O que está à minha espera?* ou *O que tem prazo hoje?*",
      ]),
    }),
  },
];

const FALLBACK: Text = [
  "In this demo I only know a few answers, all written ahead. Ask me what is waiting for you, what is due today, how the ferries are going or what the agents have spent.\n\nIn a real install the same question goes to the model you chose.",
  "Nesta demonstração só conheço algumas respostas, todas escritas de antemão. Pergunta-me o que está à tua espera, o que tem prazo hoje, como vão os ferries ou quanto gastaram os agentes.\n\nNuma instalação real, a mesma pergunta vai para o modelo que escolheste.",
];

export const replyTo = (message: string, state: Conversations): Reply =>
  TOPICS.find((topic) => topic.words.test(message))?.reply(state) ?? { text: say(FALLBACK) };

/* ---------------------------------------- the API ---------------------------------------- */

const json = (body: unknown, status = 200): Response => Response.json(body, { status });
const summary = ({ messages, ...conversation }: Conversation) => ({
  ...conversation,
  source: TORRELUME_SESSION_SOURCE,
  message_count: messages.length,
});

/** Hermes' answers to the requests of `src/lib/atlas/client.ts`. Same signature as `fetch`. */
export const demoAtlasFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<
    string,
    unknown
  >;
  const state = new Conversations(await requestContext());
  const [, area, collection, id, action] = url.pathname.split("/").map(decodeURIComponent);
  const page = {
    limit: Number(url.searchParams.get("limit") ?? 50),
    offset: Number(url.searchParams.get("offset") ?? 0),
  };

  // Stop and approval: the stream ends by itself when its reader goes away.
  if (area === "v1" && collection === "runs" && method === "POST") return json({ ok: true });
  if (area !== "api" || collection !== "sessions") return json({ error: "not found" }, 404);

  if (id === undefined) {
    if (method === "GET") {
      const items = state.list.slice(page.offset, page.offset + page.limit).map(summary);
      return json({
        object: "list",
        data: items,
        ...page,
        has_more: page.offset + page.limit < state.list.length,
      });
    }
    const now = Date.now() / 1000;
    const conversation: Conversation = {
      id: `demo_${crypto.randomUUID().slice(0, 13)}`,
      title: String(body.title ?? "").slice(0, 200),
      started_at: now,
      last_active: now,
      messages: [],
    };
    state.list.unshift(conversation);
    state.save();
    return json({ object: "hermes.session", session: summary(conversation) }, 201);
  }

  const conversation = state.list.find((c) => c.id === id);
  if (conversation === undefined) return json({ error: "not found" }, 404);
  if (action === "messages") {
    const end = conversation.messages.length - page.offset;
    const data = conversation.messages.slice(Math.max(0, end - page.limit), Math.max(0, end));
    return json({ data, pagination: { ...page, order: "latest", returned: data.length } });
  }
  if (action === "chat") {
    const message = String(body.message ?? "");
    const reply = replyTo(message, state);
    remember(conversation, "user", message);
    state.save();
    return stream(reply, conversation, state, init?.signal ?? undefined);
  }
  if (method === "PATCH") {
    conversation.title = String(body.title ?? conversation.title).slice(0, 200);
    state.save();
    return json({ session: summary(conversation) });
  }
  if (method === "DELETE") {
    state.list.splice(state.list.indexOf(conversation), 1);
    state.save();
    return json({ ok: true });
  }
  return json({ error: "not found" }, 404);
};

function remember(conversation: Conversation, role: Message["role"], content: string): void {
  const timestamp = Date.now() / 1000;
  const id = (conversation.messages.at(-1)?.id ?? 0) + 1;
  conversation.messages.push({ id, role, content, timestamp });
  conversation.last_active = timestamp;
}

const WORD_MS = 28;

/** The reply as Hermes streams it, a few words at a time. */
function stream(
  reply: Reply,
  conversation: Conversation,
  state: Conversations,
  signal: AbortSignal | undefined,
): Response {
  const encoder = new TextEncoder();
  const runId = `demo_run_${crypto.randomUUID().slice(0, 13)}`;
  const messageId = `demo_msg_${crypto.randomUUID().slice(0, 13)}`;
  let stopped = signal?.aborted ?? false;
  signal?.addEventListener("abort", () => (stopped = true), { once: true });
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  return new Response(
    new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: string, data: object): void => {
          if (stopped) return;
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        };
        send("run.started", { run_id: runId });
        if (reply.tool !== undefined) {
          const tool = { tool_name: reply.tool, tool_call_id: `${runId}_1` };
          await pause(250);
          send("tool.started", tool);
          await pause(650);
          send("tool.completed", tool);
        }
        send("message.started", { message: { id: messageId, role: "assistant" } });
        for (const delta of reply.text.match(/\S+\s*/g) ?? []) {
          if (stopped) break;
          send("assistant.delta", { message_id: messageId, delta });
          await pause(WORD_MS);
        }
        if (!stopped) {
          remember(conversation, "assistant", reply.text);
          state.save();
          send("assistant.completed", { message_id: messageId, content: reply.text });
          send("run.completed", {});
          send("done", {});
          controller.close();
        }
      },
      cancel() {
        stopped = true;
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}
