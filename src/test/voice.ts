/**
 * Fixtures for the call routes' tests: `CallDeps` over the in-memory store, a fake Atlas
 * agent (the Agent API as `atlas`), a controllable fake Hermes, a Telegram spy and a fake Gemini
 * mint. Nothing here talks to a network.
 */
import { vi } from "vitest";

import type { AgentInvocation, AgentOp, AgentReply, AtlasAgent } from "@/lib/voice/atlas-agent";
import type { CallConfig } from "@/lib/voice/config";
import type { HermesPort } from "@/lib/voice/handoffs";
import {
  createMemoryCallStore,
  type MemoryCallStore,
  type MemoryWorld,
} from "@/lib/voice/memory-store";
import type { CallDeps } from "@/lib/voice/service";
import type { MintInput, MintResult } from "@/lib/voice/token";
import { OTP_COOKIE_NAME } from "@/lib/supabase/routing";
import { randomBytes } from "node:crypto";

export const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@torrelume.test" };

export const P1 = {
  id: "10000000-0000-4000-8000-000000000005",
  slug: "casa-azul",
  name: "Casa Azul",
  archived: false,
};
export const T1 = {
  id: "20000000-0000-4000-8000-000000000001",
  title: "Comprar pão",
  project_name: "Casa Azul",
  status: "todo",
};
export const AP1 = {
  id: "30000000-0000-4000-8000-000000000001",
  decision: "pending",
  question: "Posso fazer deploy do site?",
  options: ["approve", "reject"],
  task_id: "20000000-0000-4000-8000-000000000009",
  asked_by: "hermes:builder-1",
  project_name: "Casa Azul",
  created_at: "2026-12-11T09:00:00.000Z",
};
export const G1 = {
  id: "40000000-0000-4000-8000-000000000001",
  status: "pending",
  scope: "headers" as const,
  minutes: 30,
  pending_until: "2099-01-01T00:00:00.000Z",
  accounts: ["Gmail"],
  reason: "Ver faturas",
  requested_at: "2026-12-11T09:00:00.000Z",
};
export const C1 = {
  id: "50000000-0000-4000-8000-000000000001",
  name: "Ines Silva",
  archived: false,
};
export const E1 = {
  id: "60000000-0000-4000-8000-000000000001",
  title: "Reunião com o contabilista",
  starts_at: "2026-12-12T10:00:00.000Z",
  all_day: false,
  status: "confirmed",
};
export const I1 = {
  id: "70000000-0000-4000-8000-000000000001",
  subject: "Orçamento",
  project_name: "Casa Azul",
};

export function defaultWorld(): Partial<MemoryWorld> {
  return {
    projects: [P1],
    organizations: ["Quillfern Press"],
    agents: ["atlas", "builder-1"],
    tasks: [T1],
    events: [E1],
    approvals: [AP1],
    mailGrants: [G1],
    contacts: [C1],
    interactions: [I1],
  };
}

export interface FakeAgent extends AtlasAgent {
  readonly calls: { op: AgentOp; input: AgentInvocation }[];
  reply: (op: AgentOp, input: AgentInvocation) => AgentReply;
}

export function fakeAgent(): FakeAgent {
  const agent: FakeAgent = {
    calls: [],
    reply: (op) => {
      switch (op) {
        case "ingest":
          return { status: 201, body: { task_id: "20000000-0000-4000-8000-0000000000aa" } };
        case "briefing":
          return {
            status: 200,
            body: { text_pt: "Tens 1 aprovação.", approvals: [], urgent_tasks: [], due_soon: [] },
          };
        case "calendar.list":
          return { status: 200, body: { events: [] } };
        case "tasks.list":
          return { status: 200, body: { tasks: [], count: 0 } };
        case "projects.list":
          return { status: 200, body: { projects: [{ ...P1, status: "active" }] } };
        case "contacts.search":
          return { status: 200, body: { notice: "n", contacts: [] } };
        case "contacts.create":
          return { status: 201, body: { contact: { id: C1.id, name: "Ines" } } };
        default:
          return { status: 200, body: {} };
      }
    },
    async invoke(op, input = {}) {
      agent.calls.push({ op, input });
      return agent.reply(op, input);
    },
  };
  return agent;
}

/** An SSE body the test writes into frame by frame. */
export function controlledSse() {
  const enc = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    stream,
    push(event: string, data: unknown) {
      controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
    },
    close() {
      try {
        controller.close();
      } catch {
        // closed already
      }
    },
  };
}

export interface FakeHermes extends HermesPort {
  readonly opened: { sessionId: string; message: string; signal: AbortSignal }[];
  readonly stopped: string[];
  readonly answers: { runId: string; choice: string; request_id?: string }[];
  readonly sessions: string[];
  readonly deletedSessions: string[];
  /** Next streams to hand out (FIFO); default: an empty answer that completes. */
  readonly streams: ReturnType<typeof controlledSse>[];
  failOpen: Error | null;
}

export function fakeHermes(): FakeHermes {
  const hermes: FakeHermes = {
    timeoutMs: 300_000,
    opened: [],
    stopped: [],
    answers: [],
    sessions: [],
    deletedSessions: [],
    streams: [],
    failOpen: null,
    async createSession(title) {
      hermes.sessions.push(title);
      return `api_session_${hermes.sessions.length}`;
    },
    async openStream(sessionId, message, signal) {
      if (hermes.failOpen !== null) throw hermes.failOpen;
      hermes.opened.push({ sessionId, message, signal });
      const next = hermes.streams.shift();
      if (next !== undefined) return next.stream;
      const done = controlledSse();
      done.push("run.started", { run_id: "run_auto" });
      done.push("assistant.delta", { message_id: "m", delta: "Feito." });
      done.push("run.completed", {});
      done.close();
      return done.stream;
    },
    async stopRun(runId) {
      hermes.stopped.push(runId);
    },
    async deleteSession(sessionId) {
      hermes.deletedSessions.push(sessionId);
    },
    async answer(runId, answer) {
      hermes.answers.push({ runId, ...answer });
    },
    failureOf() {
      return "atlas_offline";
    },
  };
  return hermes;
}

export const CONFIG: CallConfig = {
  apiKey: "AIzaFAKE_KEY_never_logged",
  maxMinutes: 30,
  dayMinutes: 120,
  monthEur: 30,
  requireTap: false,
  vocabulary: [],
  voiceName: "pt-pt-techagent-8",
};

export interface TestDeps extends CallDeps {
  readonly store: MemoryCallStore;
  readonly agent: FakeAgent;
  readonly hermes: FakeHermes;
  readonly sent: string[];
  readonly mints: Omit<MintInput, "apiKey" | "fetch">[];
  readonly resumed: unknown[];
  readonly settled: string[];
  mintResult: MintResult | null;
  summary: string | null;
}

export function makeDeps(
  overrides: { config?: Partial<CallConfig>; world?: Partial<MemoryWorld>; now?: () => Date } = {},
): TestDeps {
  const now = overrides.now ?? (() => new Date());
  const store = createMemoryCallStore({
    world: overrides.world ?? defaultWorld(),
    clock: () => now().getTime(),
  });
  const deps: TestDeps = {
    store,
    config: { ...CONFIG, ...overrides.config },
    now,
    agent: fakeAgent(),
    hermes: fakeHermes(),
    sent: [],
    mints: [],
    resumed: [],
    settled: [],
    mintResult: null,
    summary: "Falámos da agenda e criei uma tarefa.",
    async mint(input) {
      deps.mints.push(input);
      return (
        deps.mintResult ?? {
          ok: true,
          token: "auth_tokens/eph-123",
          newSessionExpiresAt: new Date(now().getTime() + 60_000).toISOString(),
          expiresAt: input.expiresAt.toISOString(),
          vocabularyDropped: false,
        }
      );
    },
    async notify(text) {
      deps.sent.push(text);
      return true;
    },
    async summarise() {
      return deps.summary;
    },
    async resumeApproval(input) {
      deps.resumed.push(input);
    },
    async settleMailMessage(id) {
      deps.settled.push(id);
    },
    randomId: () => randomBytes(32).toString("base64url"),
    log: vi.fn(),
    detach: false,
  };
  return deps;
}

/** A request with a fresh OTP mark and the admin's cookie (the session itself is mocked). */
export function callRequest(
  path: string,
  init: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    otpAt?: number | null;
  } = {},
): Request {
  const otpAt = init.otpAt === undefined ? Date.now() : init.otpAt;
  const headers: Record<string, string> = {
    ...(otpAt === null ? {} : { cookie: `sb-x=1; ${OTP_COOKIE_NAME}=${otpAt}` }),
    ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
    "sec-fetch-site": "same-origin",
    ...init.headers,
  };
  return new Request(`http://localhost${path}`, {
    method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
    headers,
    ...(init.body !== undefined
      ? { body: typeof init.body === "string" ? init.body : JSON.stringify(init.body) }
      : {}),
  });
}

/** Lets detached promises (the hand-off runner) settle. */
export async function flush(times = 10): Promise<void> {
  for (let i = 0; i < times; i += 1) await new Promise((r) => setTimeout(r, 0));
}
