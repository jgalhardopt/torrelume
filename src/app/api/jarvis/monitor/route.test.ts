/**
 * @vitest-environment node
 *
 * The route wrapper: real `handleMonitor`, mocked dependency factory.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createRateLimiter } from "@/lib/ratelimit";
import { createMemoryAtlasRepository } from "@/lib/atlas/memory-repository";
import type { MonitorDeps } from "@/lib/atlas/service";
import type { TaskRecord } from "@/lib/contracts/monitor";

const state = vi.hoisted(() => ({ deps: null as MonitorDeps | null, throwOnBuild: false }));

vi.mock("@/lib/atlas/deps", () => ({
  createMonitorDeps: (): MonitorDeps => {
    if (state.throwOnBuild) throw new Error("Missing environment variable SUPABASE_WEBHOOK_SECRET");
    if (!state.deps) throw new Error("test deps not set");
    return state.deps;
  },
}));

const { POST } = await import("./route");

const TASK_ID = "11111111-1111-4111-8111-111111111111";
const SECRET = "webhook-secret";
const NOW = new Date("2026-01-15T12:00:00.000Z");

const record: TaskRecord = {
  id: TASK_ID,
  project_id: null,
  parent_task_id: null,
  title: "Aprovar deploy",
  description_md: "",
  status: "blocked",
  priority: "urgent",
  is_ai_blocker: true,
  assignee_type: "admin",
  assignee_id: null,
  repo_id: null,
  created_by: null,
  edited_by: null,
  origin: "hermes",
  source: "hermes:dev",
  external_ref: null,
  idempotency_key: null,
  deadline_at: null,
  started_at: null,
  completed_at: null,
  sort_order: 0,
  metadata: {},
  result_md: null,
  archived_at: null,
  deleted_at: null,
  created_at: "2026-01-15 11:00:00+00",
  updated_at: "2026-01-15 11:00:00+00",
};

let repo: ReturnType<typeof createMemoryAtlasRepository>;
let logs: string[];
let errorLogs: string[];

beforeEach(() => {
  repo = createMemoryAtlasRepository({
    tasks: [{ id: TASK_ID, project_id: null, project_name: null }],
    now: () => NOW,
  });
  state.throwOnBuild = false;
  state.deps = {
    repo,
    now: () => NOW,
    triage: async () => ({
      verdict: "critical",
      summary: "Agente bloqueado.",
      action: "Aprovar",
      usage: { input: 100, output: 20 },
      model: "gemini-3.5-flash",
      provider: "gemini",
    }),
    fetch: (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch,
    limiter: createRateLimiter(),
    config: {
      alertChannel: "hermes",
      dailyTriageLimit: 200,
      webhookSecret: SECRET,
      siteUrl: "https://app.example.com",
      hermesBaseUrl: "https://hermes.example.com",
      hermesAlertSecret: "alert-secret",
      telegramBotToken: "bot-token",
      telegramChatId: "999",
      quietHours: "23:00-08:00",
    },
  };
  logs = [];
  errorLogs = [];
  vi.spyOn(console, "info").mockImplementation((line: unknown) => {
    logs.push(String(line));
  });
  vi.spyOn(console, "error").mockImplementation((line: unknown) => {
    errorLogs.push(String(line));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function request(body: unknown, secret: string | null = SECRET): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (secret !== null) headers.set("X-Torrelume-Secret", secret);
  return new Request("http://localhost/api/jarvis/monitor", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

describe("POST /api/jarvis/monitor", () => {
  it("triages a task and logs one structured line", async () => {
    const response = await POST(request({ type: "INSERT", table: "tasks", record }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      verdict: "critical",
      notified: true,
      channel: "hermes",
    });
    expect(repo.state.decisions).toHaveLength(1);

    expect(logs).toHaveLength(1);
    const line = JSON.parse(logs[0] ?? "{}") as Record<string, unknown>;
    expect(line).toMatchObject({
      route: "monitor",
      status: 200,
      event_type: "INSERT",
      task_id: TASK_ID,
      verdict: "critical",
      channel: "hermes",
      notified: true,
    });
    expect(typeof line["duration"]).toBe("number");
  });

  it("returns the error envelope when the secret is wrong", async () => {
    const response = await POST(request({ type: "INSERT", table: "tasks", record }, "nope"));

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: { code: "unauthorized", message: "Invalid webhook secret" },
    });
  });

  it("never leaks a stack trace when the dependencies cannot be built", async () => {
    state.throwOnBuild = true;
    const response = await POST(request({ type: "INSERT", table: "tasks", record }));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: "internal_error", message: "Internal error" },
    });
    // An unexpected throw logs once, to stderr only.
    expect(logs).toHaveLength(0);
    expect(errorLogs).toHaveLength(1);
    expect(errorLogs[0]).toContain("internal_error");
  });
});
