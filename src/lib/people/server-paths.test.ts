/** @vitest-environment node */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Person } from "@/lib/supabase/session";
import { OPEN } from "@/test/open-actions";

const createClient = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient }));
const { mayUseTask } = await import("./task-gate");
const { recordTaskEvents } = await import("@/lib/tasks/history");

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? files(join(dir, entry.name))
      : /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
        ? [join(dir, entry.name)]
        : [],
  );

/**
 * Before there is a session: they check a code, a limit and an address, and give nothing back. Everything else
 * is reachable from any page a person may open, so its own question is the only thing in front of it.
 */
const BEFORE_SIGN_IN = ["requestLoginCode", "verifyLoginCode"];

describe("server actions (ADR-0032 D7)", () => {
  const found: Record<string, string[]> = {};
  const unchecked: string[] = [];
  const modules = files("src").filter((file) => /^"use server";/m.test(readFileSync(file, "utf8")));
  for (const file of modules) {
    const name = file.replace(/^.*\/|\.tsx?$/g, "");
    for (const part of readFileSync(file, "utf8")
      .split(/\nexport async function /)
      .slice(1)) {
      const action = /^\w+/.exec(part)![0];
      const body = part.split(/\n}\n/)[0]!;
      if (body.includes("getPerson()")) (found[name] ??= []).push(action);
      else if (!/getAdminUser\(\)|requireFreshAdmin\(/.test(body)) unchecked.push(action);
    }
  }

  it("are looked for in every file that has some", () => {
    expect(modules.length).toBeGreaterThan(35);
    expect(modules).toContain("src/app/(app)/(admin)/manual/actions.ts");
  });

  it("are open to other people only when they are listed here", () => {
    const wanted = Object.fromEntries(
      Object.entries(OPEN).map(([name, list]) => [name, list.split(" ").sort()]),
    );
    const got = Object.fromEntries(Object.entries(found).map(([name, l]) => [name, l.sort()]));
    expect(got).toEqual(wanted);
  });

  it("all ask who is calling", () => {
    expect(unchecked.filter((action) => !BEFORE_SIGN_IN.includes(action))).toEqual([]);
  });
});

/** Who may use the key that no row rule stops, and why it is safe there. */
const SERVICE_ROLE: Readonly<Record<string, string>> = {
  "src/actions/attachments.ts": "after mayUseTask() asked in the person's session",
  "src/app/(app)/calendario/page.tsx":
    "asks how the reminders are doing, only after getAdminUser()",
  "src/lib/data/loaders.ts": "signs covers of rows the person's session returned",
  "src/lib/people/account.ts": "the owner lets people in and blocks accounts",
  "src/lib/people/sign-in.ts": "before there is a session; the answer stays on the server",
};
const OWNER_OR_MACHINE = [
  "src/actions/approvals.ts",
  "src/actions/archive.ts",
  "src/actions/boards.ts",
  "src/actions/covers.ts",
  "src/actions/mail-access.ts",
  "src/actions/mail-outbox.ts",
  "src/actions/mail-rules.ts",
  "src/app/(app)/(admin)/sentinela/data.ts",
  "src/app/(app)/(admin)/sentinela/voice.ts",
  "src/app/api/cron/calendar-remind/route.ts",
  "src/app/api/cron/mail-digest/route.ts",
  "src/app/api/cron/mail-outbox/route.ts",
  "src/app/api/cron/mail-rules/route.ts",
  "src/app/api/cron/mail-windows/route.ts",
  "src/app/api/internal/torrelume-bot/poll/route.ts",
  "src/app/api/mail/send/route.ts",
  "src/lib/agent-api/deps.ts",
  "src/lib/archive/deps.ts",
  "src/lib/atlas/deps.ts",
  "src/lib/calendar/service.ts",
  "src/lib/claude-hooks/deps.ts",
  "src/lib/hermes/resume.ts",
  "src/lib/ingest/deps.ts",
  "src/lib/mail/accounts.ts",
  "src/lib/mcp/deps.ts",
  "src/lib/sentinel/deps.ts",
  "src/lib/settings/store.ts",
  "src/lib/share/deps.ts",
  "src/lib/voice/deps.ts",
  "src/lib/voice/kill.ts",
];

it("the service role is used only where this list says", () => {
  const users = files("src").filter(
    (file) =>
      file !== "src/lib/supabase/service.ts" &&
      readFileSync(file, "utf8").includes("createServiceClient()"),
  );
  expect(users.sort()).toEqual([...Object.keys(SERVICE_ROLE), ...OWNER_OR_MACHINE].sort());
});

const ANA: Person = { id: "ana", email: "ana@example.com", role: "member", name: "Ana" };
const OWNER: Person = { id: "o", email: "o@example.com", role: "owner", name: null };
let row: unknown;
let allowed: unknown;
const rpc = vi.fn();
const insert = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  row = null;
  allowed = false;
  rpc.mockImplementation(async () => ({ data: allowed, error: null }));
  insert.mockResolvedValue({ error: null });
  const read = { select: () => read, eq: () => read, maybeSingle: async () => ({ data: row }) };
  createClient.mockResolvedValue({ from: () => ({ ...read, insert }), rpc });
});

describe("mayUseTask", () => {
  it("asks nothing for the owner", async () => {
    expect(await mayUseTask(OWNER, { task: "t" }, "write")).toBe(true);
    expect(createClient).not.toHaveBeenCalled();
  });

  it("is no for what the person's session does not return", async () => {
    expect(await mayUseTask(ANA, { task: "t" }, "read")).toBe(false);
    expect(await mayUseTask(ANA, { attachment: "a" }, "read")).toBe(false);
    expect(await mayUseTask(ANA, { attachment: "a" }, "write")).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("asks the database before a change, also when the person can read", async () => {
    row = { id: "t", task_id: "t", created_by: "person:ana" };
    expect(await mayUseTask(ANA, { attachment: "a" }, "read")).toBe(true);
    expect(await mayUseTask(ANA, { attachment: "a" }, "write")).toBe(false);
    allowed = true;
    expect(await mayUseTask(ANA, { task: "t" }, "write")).toBe(true);
    expect(rpc).toHaveBeenLastCalledWith("may_write_task", { p_task_id: "t" });
    expect(await mayUseTask(ANA, { attachment: "a" }, "write")).toBe(true);
  });

  it("lets a person change or remove only the files they added", async () => {
    allowed = true;
    for (const maker of ["admin", "person:rui", null]) {
      row = { id: "t", task_id: "t", created_by: maker };
      expect(await mayUseTask(ANA, { attachment: "a" }, "read")).toBe(true);
      expect(await mayUseTask(ANA, { attachment: "a" }, "write")).toBe(false);
    }
  });
});

describe("recordTaskEvents", () => {
  it("writes the owner's rows, and lets the database sign another person's", async () => {
    const client = (await createClient()) as Parameters<typeof recordTaskEvents>[0];
    const events = [
      { taskId: "t", type: "update", payload: { fields: ["title"] } },
      { taskId: "t", type: "status", payload: { status: "done" } },
    ];
    await recordTaskEvents(client, OWNER, events);
    expect(insert.mock.calls[0]![0]).toHaveLength(2);
    await recordTaskEvents(client, ANA, events);
    expect(insert).toHaveBeenCalledTimes(1);
    // The change of status is the trigger's to write.
    expect(rpc.mock.calls).toEqual([
      ["person_task_event", { p_task_id: "t", p_type: "update", p_payload: { fields: ["title"] } }],
    ]);
  });
});

/** Where words from the app become a worker's or the assistant's turn, and what stops a colleague's there. */
const SPEAKS_TO_AN_AGENT: Readonly<Record<string, string>> = {
  "src/actions/delegate.ts": "takes a hand-off back; no words go with it",
  "src/lib/atlas/service.ts":
    "an alert about a colleague's task goes to the owner as a plain message",
  "src/lib/hermes/delegate-core.ts":
    "refuses a task with a colleague's words until the owner accepts them",
  "src/lib/hermes/resume.ts": "the owner's own answer to an agent's question",
};

describe("a colleague's words and the agents (ADR-0032 D7)", () => {
  it("only these files speak to an agent, each with its answer to that", () => {
    const callers = files("src").filter(
      (file) =>
        !/hermes\/client\.ts$|atlas\/alert\.ts$/.test(file) &&
        /\b(?:postKanbanAction|sendHermesAlert)\(/.test(readFileSync(file, "utf8")),
    );
    expect(callers.sort()).toEqual(Object.keys(SPEAKS_TO_AN_AGENT));
  });
});
