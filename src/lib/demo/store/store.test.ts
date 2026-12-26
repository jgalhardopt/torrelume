// @vitest-environment node
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/db/types";
import {
  MAX_SANDBOX_BYTES,
  MAX_SANDBOXES,
  MAX_TOTAL_BYTES,
  NEW_SANDBOX_LIMIT,
  SANDBOX_IDLE_MS,
} from "../constants";
import { DEMO_SUPABASE_URL } from "../flag";
import { DEMO_REFUSED_CODE } from "../refusal";
import { createBaseline } from "../seed";
import { DEMO_ACCESS_TOKEN } from "../session";
import { mintVisitor, parseVisitor, type Visitor } from "../visitor";
import { handleDemoRequest, REFUSED_HEADER } from "./fetch";
import { cachedBaselines } from "./global";
import { Sandbox, SandboxStore } from "./sandbox";
import { likeMatcher } from "./values";
import { MAX_ANSWER_BYTES, MAX_STEPS, Work } from "./work";

/** Real supabase-js against the store: what is tested is what the app gets. */
const START = Date.UTC(2026, 5, 17, 9, 30);

function world() {
  const clock = { now: START };
  const store = new SandboxStore({
    baseline: cachedBaselines((anchor) => createBaseline(anchor, "en")),
    now: () => clock.now,
  });
  const visitor = (): Visitor => parseVisitor(mintVisitor(clock.now), clock.now) as Visitor;
  const connect = (
    who: Visitor | null = visitor(),
    ip: string | null = null,
    token: string = DEMO_ACCESS_TOKEN,
  ): SupabaseClient<Database> =>
    createClient<Database>(DEMO_SUPABASE_URL, "demo-publishable", {
      auth: { persistSession: false, autoRefreshToken: false },
      accessToken: async () => token,
      global: {
        fetch: (input, init) =>
          handleDemoRequest(new Request(input, init), {
            store,
            context: { visitor: who, ip },
            now: clock.now,
          }),
      },
    });
  return { clock, store, visitor, connect };
}

const project = async (db: SupabaseClient<Database>, name = "Fennimoor Ferries") => {
  const { data } = await db.from("projects").select("*").eq("name", name).single();
  return data!;
};

let quiet: ReturnType<typeof vi.spyOn>[];
beforeEach(() => {
  quiet = [
    vi.spyOn(console, "error").mockImplementation(() => undefined),
    vi.spyOn(console, "info").mockImplementation(() => undefined),
  ];
});
afterEach(() => quiet.forEach((spy) => spy.mockRestore()));

describe("reading", () => {
  const { connect } = world();
  const db = connect();

  it("filters, orders and pages", async () => {
    const { data, error } = await db
      .from("tasks")
      .select("title, priority, deadline_at")
      .is("archived_at", null)
      .not("deadline_at", "is", null)
      .in("status", ["todo", "blocked"])
      .order("priority", { ascending: true })
      .order("deadline_at", { ascending: true })
      .limit(3);
    expect(error).toBeNull();
    // Enums sort by their declared order: urgent before high, not alphabetically.
    expect(data?.map((row) => row.priority)).toEqual(["urgent", "urgent", "high"]);
    const times = data!.slice(0, 2).map((row) => Date.parse(row.deadline_at!));
    expect(times[0]).toBeLessThan(times[1]!);
  });

  it("answers or=(…) with nested groups and negation", async () => {
    const since = new Date(START - 60 * 60_000).toISOString();
    const { data } = await db
      .from("tasks")
      .select("status, updated_at")
      .or(`status.not.in.(done,cancelled),and(status.eq.done,updated_at.gte.${since})`);
    expect(data!.length).toBeGreaterThan(30);
    expect(
      data!.every(
        (row) =>
          !["done", "cancelled"].includes(row.status) || row.updated_at >= since.slice(0, 19),
      ),
    ).toBe(true);
  });

  it("treats null as unknown: neq leaves rows without a value out", async () => {
    const { data: all } = await db.from("tasks").select("id, source");
    const { data: others } = await db.from("tasks").select("id, source").neq("source", "atlas");
    expect(all!.some((row) => row.source === null)).toBe(true);
    expect(others!.every((row) => row.source !== null && row.source !== "atlas")).toBe(true);
  });

  it("embeds one, many and a count", async () => {
    const { data: contact } = await db
      .from("contacts")
      .select("name, organizations(name), contact_emails(email, is_primary)")
      .eq("name", "Maud Ellery")
      .single();
    expect(contact).toEqual({
      name: "Maud Ellery",
      organizations: { name: "Fennimoor Ferries" },
      contact_emails: [{ email: "maud@ferries.example.com", is_primary: true }],
    });
    const { data: tags } = await db.from("mail_tags").select("name, mail_message_tags(count)");
    expect(tags!.find((tag) => tag.name === "Answer today")?.mail_message_tags).toEqual([
      { count: 2 },
    ]);
  });

  it("embeds a one-to-one relation as a row or null, like PostgREST", async () => {
    const { data } = await db
      .from("interactions")
      .select("subject, interaction_transcripts(interaction_id)")
      .in("subject", ["Winter timetable and the printed signs", "First meeting"])
      .order("subject");
    expect(data!.map((row) => row.interaction_transcripts)).toEqual([
      null,
      { interaction_id: expect.any(String) },
    ]);
  });

  it("says when a counted page is past the end", async () => {
    const { error } = await db.from("tasks").select("id", { count: "exact" }).range(700, 710);
    expect(error?.code).toBe("PGRST103");
  });

  it("reads into json, and names the result", async () => {
    const { data } = await db
      .from("sentinel_events")
      .select("id, summary:detail->>summary")
      .eq("id", 1)
      .single();
    expect(data).toMatchObject({ id: 1, summary: expect.stringContaining("Juniper") });
  });

  it("counts without rows, and matches arrays and patterns", async () => {
    const { count, data } = await db
      .from("approvals")
      .select("id", { count: "exact", head: true })
      .eq("decision", "pending");
    expect([count, data]).toEqual([5, null]);
    const { data: keys } = await db
      .from("api_keys")
      .select("name")
      .contains("scopes", ["mail:read"]);
    expect(keys).toEqual([{ name: "atlas" }]);
    const { data: found } = await db
      .from("tasks")
      .select("title")
      .ilike("title", "%TIMETABLE online%");
    expect(found).toEqual([{ title: "Put the winter timetable online" }]);
  });

  it("tells one row from none", async () => {
    const none = await db.from("projects").select("id").eq("slug", "nothing").maybeSingle();
    expect([none.data, none.error]).toEqual([null, null]);
    const { error } = await db.from("projects").select("id").eq("slug", "nothing").single();
    expect(error?.code).toBe("PGRST116");
  });

  it("prints timestamps the way PostgREST does", async () => {
    expect((await project(db)).created_at).toMatch(
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?\+00:00$/,
    );
  });

  it("matches LIKE patterns in linear time", () => {
    expect(likeMatcher("%a_c%", false, new Work())("xxabcxx")).toBe(true);
    expect(likeMatcher("100\\%", false, new Work())("100%")).toBe(true);
    expect(likeMatcher("100\\%", false, new Work())("1000")).toBe(false);
    const started = performance.now();
    expect(likeMatcher(`${"%a".repeat(40)}%b`, true, new Work())("a".repeat(20_000))).toBe(false);
    // An emoji is one character, for `_` and as itself.
    expect(likeMatcher("a_b", false, new Work())("a🚲b")).toBe(true);
    expect(likeMatcher("a__b", false, new Work())("a🚲b")).toBe(false);
    expect(likeMatcher("%🚲%", true, new Work())("Ride 🚲 home")).toBe(true);
    expect(likeMatcher("%ÇÃO", true, new Work())("Atenção")).toBe(true);
    // One search over all the text a visitor may keep is within the budget.
    expect(likeMatcher("%ferry%", true, new Work())("Fern ".repeat(MAX_SANDBOX_BYTES / 5))).toBe(
      false,
    );
    const slow = likeMatcher(`%${"a".repeat(400)}b`, false, new Work());
    expect(() => slow("a".repeat((2 * MAX_STEPS) / 400))).toThrow("takes too long");
    expect(performance.now() - started).toBeLessThan(1500);
  });
});

describe("what the store does not know is an error, never an empty answer", () => {
  const { connect } = world();
  const db = connect() as unknown as SupabaseClient;

  it.each([
    ["a table", () => db.from("nonsense").select("*"), "42P01"],
    ["a column", () => db.from("tasks").select("nonsense"), "42703"],
    ["a filter column", () => db.from("tasks").select("id").eq("nonsense", 1), "42703"],
    [
      "an operator",
      () => db.from("tasks").select("id").textSearch("title", "ferry"),
      "DEMO_UNSUPPORTED",
    ],
    [
      "an operator in or()",
      () => db.from("tasks").select("id").or("title.fts.x"),
      "DEMO_UNSUPPORTED",
    ],
    [
      "a filter on an embed",
      () => db.from("tasks").select("id, projects(name)").eq("projects.name", "x"),
      "DEMO_UNSUPPORTED",
    ],
    ["a relation", () => db.from("tasks").select("id, contacts(name)"), "PGRST200"],
    ["a function", () => db.rpc("nonsense"), "DEMO_UNSUPPORTED"],
  ])("%s", async (_what, run, code) => {
    const { data, error } = await run();
    expect(data).toBeNull();
    expect(error?.code).toBe(code);
    expect(console.error).toHaveBeenCalled();
  });

  it("answers nobody without the demo session", async () => {
    const { data, error } = await world()
      .connect(null, null, "eyJ.someone.else")
      .from("tasks")
      .select("id");
    expect(data).toBeNull();
    expect(error?.code).toBe("42501");
  });
});

describe("hostile questions", () => {
  const ask = async (path: string) => {
    const { store, visitor } = world();
    const response = await handleDemoRequest(
      new Request(`${DEMO_SUPABASE_URL}/rest/v1/${path}`, {
        headers: { authorization: `Bearer ${DEMO_ACCESS_TOKEN}` },
      }),
      { store, context: { visitor: visitor(), ip: null }, now: START },
    );
    return { status: response.status, body: (await response.json()) as { message?: string } };
  };
  const nested = (depth: number): string =>
    depth === 0 ? "id" : `*,${depth % 2 ? "tasks" : "projects"}(${nested(depth - 1)})`;

  it("refuses embeds nested deeper than the app nests them", async () => {
    // Eight deep, this one request took a process with 512 MB down.
    const { status, body } = await ask(`tasks?select=${nested(8)}`);
    expect(status).toBe(400);
    expect(body.message).toContain("nested too deep");
    expect((await ask(`tasks?select=${nested(4)}`)).status).toBe(400);
    expect((await ask("projects?select=id,tasks(id,task_events(id))")).status).toBe(200);
  });

  it("refuses more embeds or columns than any screen asks for", async () => {
    const embeds = Array.from({ length: 9 }, (_, i) => `a${i}:tasks(id)`).join(",");
    expect((await ask(`projects?select=${embeds}`)).body.message).toContain("too many embedded");
    const columns = Array.from({ length: 151 }, (_, i) => `a${i}:name`).join(",");
    expect((await ask(`projects?select=${columns}`)).body.message).toContain("too many columns");
  });

  it("stops an answer that grows too large, whatever the question looked like", async () => {
    const { store, visitor } = world();
    const context = { visitor: visitor(), ip: null };
    const call = (path: string, body?: unknown) =>
      handleDemoRequest(
        new Request(`${DEMO_SUPABASE_URL}/rest/v1/${path}`, {
          method: body === undefined ? "GET" : "POST",
          headers: { authorization: `Bearer ${DEMO_ACCESS_TOKEN}` },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
        { store, context, now: START },
      );
    const [{ id }] = (await (await call("projects?select=id&limit=1")).json()) as [{ id: string }];
    const tasks = Array.from({ length: 200 }, (_, i) => ({ title: `t${i}`, project_id: id }));
    expect((await call("tasks", tasks)).status).toBe(201);

    // Within the depth: 200 tasks, each with its project, each with its 200 tasks.
    for (const path of [
      `tasks?project_id=eq.${id}&select=id,projects(id,tasks(id))`,
      // The rows an `!inner` embed builds and a page then leaves out count too.
      `tasks?project_id=eq.${id}&limit=1&select=id,projects!inner(id,tasks(id))`,
    ]) {
      const response = await call(path);
      expect(response.status).toBe(400);
      expect(await response.text()).toMatch(/too large|too many rows/);
    }
    expect((await call(`tasks?project_id=eq.${id}&select=*,projects(*)`)).status).toBe(200);
  });

  it("answers every table whole, with room to spare", async () => {
    for (const table of Object.keys(createBaseline(START, "en").tables)) {
      const { status, body } = await ask(`${table}?select=*`);
      expect(status, table).toBe(200);
      expect(JSON.stringify(body).length, table).toBeLessThan(MAX_ANSWER_BYTES / 2);
    }
  });

  it("has one budget for a request, however many patterns share it", async () => {
    const { store, visitor } = world();
    const context = { visitor: visitor(), ip: null };
    const headers = { authorization: `Bearer ${DEMO_ACCESS_TOKEN}` };
    const url = `${DEMO_SUPABASE_URL}/rest/v1/tasks`;
    const rows = Array.from({ length: 8 }, () => ({
      title: "x",
      description_md: "a".repeat(30_000),
    }));
    const body = JSON.stringify(rows);
    const write = new Request(url, { method: "POST", headers, body });
    expect((await handleDemoRequest(write, { store, context, now: START })).status).toBe(201);

    const pattern = `*${"a".repeat(12)}b*`;
    const one = `description_md.like.${pattern}`;
    const ask = async (query: string) => {
      const request = new Request(`${url}?select=id&${query}`, { headers });
      const response = await handleDemoRequest(request, { store, context, now: START });
      return { status: response.status, text: await response.text() };
    };
    // One such pattern is an ordinary search; each of these forms of many is not.
    expect((await ask(`or=(${one})`)).status).toBe(200);
    const many = (separator: string, text: string) => Array(40).fill(text).join(separator);
    for (const query of [
      `or=(${many(",", one)})`,
      many("&", `not.or=(${one})`),
      many("&", `description_md=not.like.${pattern}`),
      `or=(and(${many(",", `description_md.not.like.${pattern}`)}))`,
    ]) {
      const { status, text } = await ask(query);
      expect(status, query.slice(0, 60)).toBe(400);
      expect(text).toContain("takes too long");
    }
  });

  it("counts the conditions of all parameters together", async () => {
    const some = Array(70).fill("title.eq.a").join(",");
    expect((await ask(`tasks?or=(${some})`)).status).toBe(200);
    for (const query of [
      `or=(${some})&and=(${some})&or=(${some})`,
      `or=(and(${some}),or(${some}),and(${some}))`,
      Array(201).fill("title=eq.a").join("&"),
    ]) {
      expect((await ask(`tasks?${query}`)).body.message).toContain("too many conditions");
    }
  });

  it("refuses a change to so many rows that checking them would hold everybody up", async () => {
    const db = world().connect();
    let count = 0;
    for (let i = 0; i < 10; i += 1) {
      const batch = Array.from({ length: 100 }, (_, n) => ({
        name: `tag ${i}-${n}`,
        slug: `tag-${i}-${n}`,
      }));
      const { error } = await db.from("tags").insert(batch);
      if (error === null) count += batch.length;
    }
    expect(count).toBeGreaterThan(400);
    const all = await db.from("tags").update({ colour: "orange" }).like("name", "tag %");
    expect(all.error?.message).toContain("takes too long");
    expect(
      (await db.from("tags").update({ colour: "orange" }).eq("name", "tag 0-1")).error,
    ).toBeNull();
    const { data } = await db
      .from("tags")
      .select("name")
      .eq("colour", "orange")
      .like("name", "tag %");
    expect(data).toEqual([{ name: "tag 0-1" }]);
  });

  it("refuses conditions nested without end, and a list of them without end", async () => {
    const deep = `${"and(".repeat(2000)}id.eq.1${")".repeat(2000)}`;
    expect((await ask(`tasks?or=(${deep})`)).body.message).toContain("conditions nested too deep");
    const long = Array.from({ length: 201 }, () => "title.eq.a").join(",");
    expect((await ask(`tasks?or=(${long})`)).body.message).toContain("too many conditions");
    const order = Array.from({ length: 9 }, () => "title").join(",");
    expect((await ask(`tasks?order=${order}`)).body.message).toContain("too many columns to sort");
  });
});

describe("writing", () => {
  it("fills in defaults and gives the row back", async () => {
    const db = world().connect();
    const { id } = await project(db);
    const { data, error } = await db
      .from("tasks")
      .insert({ title: "Hello", project_id: id })
      .select("*")
      .single();
    expect(error).toBeNull();
    expect(data).toMatchObject({
      title: "Hello",
      status: "todo",
      priority: "medium",
      origin: "ui",
      metadata: {},
      deadline_at: null,
    });
    expect(data!.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(Date.parse(data!.created_at)).toBe(START);
  });

  it("updates every row the filter names, by any column", async () => {
    const db = world().connect();
    const { data } = await db
      .from("tasks")
      .update({ priority: "low" })
      .eq("priority", "urgent")
      .select("id");
    expect(data!.length).toBeGreaterThan(1);
    const { count } = await db
      .from("tasks")
      .select("id", { count: "exact", head: true })
      .eq("priority", "urgent");
    expect(count).toBe(0);
  });

  it("runs the task triggers: finished, reopened, and an event for each", async () => {
    const { clock, connect } = world();
    const db = connect();
    const { data: task } = await db
      .from("tasks")
      .select("id")
      .eq("title", "Walk the pier and scan every QR sign")
      .single();
    clock.now += 60_000;
    const { data: done } = await db
      .from("tasks")
      .update({ status: "done" })
      .eq("id", task!.id)
      .select("*")
      .single();
    expect(Date.parse(done!.completed_at!)).toBe(clock.now);
    expect(Date.parse(done!.updated_at)).toBe(clock.now);
    const { data: open } = await db
      .from("tasks")
      .update({ status: "todo" })
      .eq("id", task!.id)
      .select("*")
      .single();
    expect(open!.completed_at).toBeNull();
    const { data: events } = await db
      .from("task_events")
      .select("payload")
      .eq("task_id", task!.id)
      .order("id", { ascending: false })
      .limit(2);
    expect(events!.map((event) => event.payload)).toEqual([
      { from: "done", to: "todo" },
      { from: "todo", to: "done" },
    ]);
  });

  it("records a phase change", async () => {
    const db = world().connect();
    const { id } = await project(db);
    await db.from("projects").update({ phase: "review" }).eq("id", id);
    const { data } = await db
      .from("project_phase_history")
      .select("*")
      .eq("project_id", id)
      .order("id", { ascending: false })
      .limit(1)
      .single();
    expect(data).toMatchObject({ from_phase: "build", to_phase: "review", actor: "owner" });
  });

  it("deletes, and takes along or unlinks what pointed at the row", async () => {
    const db = world().connect();
    const { id } = await project(db);
    const { error } = await db.from("projects").delete().eq("id", id);
    expect(error).toBeNull();
    for (const table of ["tasks", "project_notes", "board_projects", "project_tags"] as const) {
      const { count } = await db
        .from(table)
        .select("*", { count: "exact", head: true })
        .eq("project_id", id);
      expect(count, table).toBe(0);
    }
    const { data: event } = await db
      .from("calendar_events")
      .select("project_id")
      .eq("title", "Call: Maud, winter timetable")
      .single();
    expect(event!.project_id).toBeNull();
    const { count } = await db
      .from("approvals")
      .select("id", { count: "exact", head: true })
      .eq("decision", "pending");
    expect(count).toBe(4);
  });

  it("merges or ignores on conflict", async () => {
    const db = world().connect();
    const { id } = await project(db);
    const { data: link } = await db
      .from("project_contacts")
      .select("*")
      .eq("project_id", id)
      .eq("is_primary", true)
      .single();
    const merged = await db
      .from("project_contacts")
      .upsert({ ...link!, role: "boss" }, { onConflict: "project_id,contact_id" })
      .select("role");
    expect(merged.data).toEqual([{ role: "boss" }]);
    const ignored = await db
      .from("project_contacts")
      .upsert(
        { ...link!, role: "other" },
        { onConflict: "project_id,contact_id", ignoreDuplicates: true },
      )
      .select("role");
    expect(ignored.data).toEqual([]);
    const { data } = await db
      .from("project_contacts")
      .select("role")
      .eq("project_id", id)
      .eq("contact_id", link!.contact_id);
    expect(data).toEqual([{ role: "boss" }]);
  });

  it.each([
    ["23505", { name: "Twice", slug: "fennimoor-ferries" }],
    ["22P02", { name: "Odd", slug: "odd", phase: "someday" }],
    ["23502", { name: "No slug" }],
  ])("refuses with %s what Postgres would refuse", async (code, row) => {
    const db = world().connect() as unknown as SupabaseClient;
    expect((await db.from("projects").insert(row)).error?.code).toBe(code);
  });

  it("refuses a link to nothing, and leaves nothing half done", async () => {
    const db = world().connect();
    const before = await db.from("tasks").select("id", { count: "exact", head: true });
    const { error } = await db
      .from("tasks")
      .insert([
        { title: "Fine" },
        { title: "Lost", project_id: "00000000-0000-4000-8000-000000000000" },
      ]);
    expect(error?.code).toBe("23503");
    const after = await db.from("tasks").select("id", { count: "exact", head: true });
    expect(after.count).toBe(before.count);
  });

  it("will not update or delete a whole table", async () => {
    const db = world().connect() as unknown as SupabaseClient;
    expect((await db.from("tasks").delete()).error?.code).toBe("21000");
    expect((await db.from("tasks").update({ title: "x" })).error?.code).toBe("21000");
  });

  it("decides an approval once, and unblocks its task", async () => {
    const db = world().connect();
    const { data: approval } = await db
      .from("approvals")
      .select("id, task_id")
      .eq("decision", "pending")
      .limit(1)
      .single();
    const args = {
      p_approval_id: approval!.id,
      p_decision: "approved",
      p_answer_md: null,
      p_decided_via: "web",
      p_decided_at: new Date(START).toISOString(),
      p_actor: "admin",
      p_payload: { via: "ui" },
    } as never;
    expect((await db.rpc("decide_approval", args)).data).toMatchObject({ decided: true });
    expect((await db.rpc("decide_approval", args)).data).toEqual({ decided: false });
    const { data: task } = await db
      .from("tasks")
      .select("status, is_ai_blocker")
      .eq("id", approval!.task_id)
      .single();
    expect(task).toEqual({ status: "todo", is_ai_blocker: false });
    const { data: event } = await db
      .from("task_events")
      .select("type, payload")
      .eq("task_id", approval!.task_id)
      .order("id", { ascending: false })
      .limit(1)
      .single();
    expect(event).toMatchObject({
      type: "approval.decided",
      payload: { via: "ui", approval_id: approval!.id },
    });
  });
});

describe("what the demo refuses", () => {
  const { connect, store, visitor } = world();
  const db = connect(visitor()) as unknown as SupabaseClient;

  it.each([
    ["a key", () => db.from("api_keys").insert({ name: "x" })],
    ["a guest link", () => db.from("share_links").insert({ label: "x" })],
    ["a mail account", () => db.from("mail_accounts").update({ label: "x" }).eq("sort_order", 0)],
    ["a setting", () => db.from("app_settings").upsert({ key: "llm.triage", value: {} })],
    ["a scheduled message", () => db.from("mail_outbox").insert({})],
    ["a mandate key", () => db.rpc("mint_mandate_key", {})],
    ["stopping everything", () => db.rpc("kill_switch", {})],
  ])("%s, with one sentence", async (_what, run) => {
    const { error } = await run();
    expect(error).toMatchObject({
      code: DEMO_REFUSED_CODE,
      message: "Não disponível na demonstração.",
    });
    expect(store.size).toBe(0);
  });

  it("an upload", async () => {
    const { error } = await db.storage
      .from("project-covers")
      .createSignedUploadUrl("projects/x/cover.webp");
    expect(error?.message).toBe("Não disponível na demonstração.");
  });

  it("marks the answer, so the browser can say why", async () => {
    const { store: other, visitor: who } = world();
    const response = await handleDemoRequest(
      new Request(`${DEMO_SUPABASE_URL}/rest/v1/api_keys`, {
        method: "POST",
        headers: { authorization: `Bearer ${DEMO_ACCESS_TOKEN}` },
        body: "{}",
      }),
      { store: other, context: { visitor: who(), ip: null } },
    );
    expect(response.status).toBe(403);
    expect(response.headers.get(REFUSED_HEADER)).toBe("feature");
  });

  it("signs the seeded pictures, and only for reading", async () => {
    const { data } = await db.storage
      .from("project-covers")
      .createSignedUrls(["covers/ferries.svg"], 60);
    expect(data?.[0]?.signedUrl).toBe(
      `${DEMO_SUPABASE_URL}/storage/v1/object/sign/project-covers/covers/ferries.svg?token=demo`,
    );
  });
});

describe("sandboxes", () => {
  it("keeps one visitor's text from every other", async () => {
    const { connect, visitor } = world();
    const [mine, theirs] = [connect(visitor()), connect(visitor())];
    const { id } = await project(mine);
    await mine.from("projects").update({ name: "Only for me", position_x: 1 }).eq("id", id);
    await mine.from("tasks").insert({ title: "My secret", project_id: id });
    expect((await mine.from("tasks").select("id").eq("title", "My secret")).data).toHaveLength(1);
    expect((await theirs.from("tasks").select("id").eq("title", "My secret")).data).toHaveLength(0);
    expect((await project(theirs)).position_x).not.toBe(1);
    expect(
      (await connect(null).from("projects").select("name").eq("id", id).single()).data?.name,
    ).toBe("Fennimoor Ferries");
  });

  it("never lets a change reach the shared baseline, nested values included", () => {
    const { tables } = createBaseline(START, "en");
    expect(() => ((tables.tasks as unknown[])[0] = null)).toThrow();
    const settings = tables.app_settings![0]!.value as Record<string, unknown>;
    expect(() => (settings.primary = null)).toThrow();
  });

  it("counts what a value costs in memory, not only its text", () => {
    const sandbox = new Sandbox(createBaseline(START, "en"));
    const hollow = Array.from({ length: 5_000 }, () => [] as never[]);
    expect(JSON.stringify(hollow).length).toBeLessThan(16_000);
    sandbox.setNote("hollow", hollow);
    expect(sandbox.bytes).toBeGreaterThan(200_000);
  });

  it("lets the oldest sandboxes go when all of them together hold too much", async () => {
    const { store, visitor } = world();
    const first = visitor();
    store.open(first, null);
    const size = MAX_SANDBOX_BYTES - 1024;
    const count = Math.ceil(MAX_TOTAL_BYTES / size) + 5;
    expect(count).toBeLessThan(MAX_SANDBOXES);
    for (let i = 0; i < count; i += 1) {
      store.open(visitor(), null).setNote("text", "x".repeat(size - 100));
    }
    const last = visitor();
    store.open(last, null);
    expect(store.find(first)).toBeNull();
    expect(store.find(last)).not.toBeNull();
    expect(store.size * size).toBeLessThanOrEqual(MAX_TOTAL_BYTES + 2 * size);
  });

  it("answers a refusal made by another bundle's copy of the class as a refusal", async () => {
    const { store, visitor } = world();
    // The store on `globalThis` was made by the pages' bundle; the route handler has its own classes.
    vi.spyOn(store, "open").mockImplementation(() => {
      throw Object.assign(new Error("busy"), { code: DEMO_REFUSED_CODE, reason: "busy" });
    });
    const response = await handleDemoRequest(
      new Request(`${DEMO_SUPABASE_URL}/rest/v1/tasks`, {
        method: "POST",
        headers: { authorization: `Bearer ${DEMO_ACCESS_TOKEN}` },
        body: JSON.stringify({ title: "x" }),
      }),
      { store, context: { visitor: visitor(), ip: "203.0.113.7" }, now: START },
    );
    expect(response.status).toBe(403);
    expect(response.headers.get(REFUSED_HEADER)).toBe("busy");
  });

  it("makes none for a visitor who only looks, and refuses a writer without a cookie", async () => {
    const { connect, store, visitor } = world();
    await project(connect(visitor()));
    expect(store.size).toBe(0);
    const { error } = await connect(null).from("tasks").insert({ title: "x" });
    expect(error?.code).toBe(DEMO_REFUSED_CODE);
  });

  it("starts again after thirty idle minutes; reading counts as use", async () => {
    const { clock, connect, visitor } = world();
    const db = connect(visitor());
    const count = async () =>
      (await db.from("tasks").select("id").eq("title", "Mine")).data!.length;
    await db.from("tasks").insert({ title: "Mine" });
    clock.now += SANDBOX_IDLE_MS - 1000;
    expect(await count()).toBe(1);
    clock.now += SANDBOX_IDLE_MS - 1000;
    expect(await count()).toBe(1);
    clock.now += SANDBOX_IDLE_MS;
    expect(await count()).toBe(0);
  });

  it("drops the least recently used when there are too many", async () => {
    const { clock, connect, store, visitor } = world();
    const first = connect(visitor());
    const second = connect(visitor());
    await first.from("tasks").insert({ title: "Mine" });
    await second.from("tasks").insert({ title: "Mine" });
    clock.now += 1000;
    await first.from("tasks").select("id");
    for (let i = 0; i < MAX_SANDBOXES - 1; i += 1)
      await connect(visitor()).from("tags").delete().eq("slug", "client");
    expect(store.size).toBe(MAX_SANDBOXES);
    expect((await first.from("tasks").select("id").eq("title", "Mine")).data).toHaveLength(1);
    expect((await second.from("tasks").select("id").eq("title", "Mine")).data).toHaveLength(0);
  });

  it("opens five per network in ten minutes, then says so", async () => {
    const { clock, connect, visitor } = world();
    const write = (ip: string | null) =>
      connect(visitor(), ip).from("tasks").insert({ title: "x" });
    for (let i = 0; i < NEW_SANDBOX_LIMIT.limit; i += 1)
      expect((await write("203.0.113.9")).error).toBeNull();
    expect((await write("203.0.113.9")).error).toMatchObject({
      code: DEMO_REFUSED_CODE,
      message: expect.stringContaining("Demasiadas"),
    });
    expect((await write("203.0.113.10")).error).toBeNull();
    expect((await write(null)).error).toBeNull();
    clock.now += NEW_SANDBOX_LIMIT.windowMs + 1;
    expect((await write("203.0.113.9")).error).toBeNull();
  });

  it("holds one megabyte per visitor; making room works", async () => {
    const { connect, store, visitor } = world();
    const who = visitor();
    const db = connect(who);
    const text = "x".repeat(60_000);
    let written = 0;
    let refusal = null;
    while (refusal === null && written < 40) {
      refusal = (await db.from("tasks").insert({ title: `Big ${written}`, description_md: text }))
        .error;
      if (refusal === null) written += 1;
    }
    expect(written).toBe(17);
    expect(refusal).toMatchObject({
      code: DEMO_REFUSED_CODE,
      message: expect.stringContaining("cheia"),
    });
    expect(store.find(who)!.bytes).toBeLessThanOrEqual(MAX_SANDBOX_BYTES);
    expect((await db.from("tasks").delete().eq("title", "Big 0")).error).toBeNull();
    expect(
      (await db.from("tasks").insert({ title: "Again", description_md: text })).error,
    ).toBeNull();
    // The same row saved again and again does not add up.
    for (let i = 0; i < 40; i += 1) {
      expect(
        (await db.from("tasks").update({ sort_order: i }).eq("title", "Again")).error,
      ).toBeNull();
    }
    expect(
      (await db.from("tasks").insert({ title: "Too long", description_md: "x".repeat(70_000) }))
        .error?.code,
    ).toBe(DEMO_REFUSED_CODE);
  });
});

type Sums = { readonly today_eur: number; readonly month_eur: number };
type Overview = {
  readonly spend: Sums &
    Readonly<Record<"by_provider" | "by_agent" | "by_project" | "by_mandate", readonly Sums[]>>;
  readonly heartbeats: readonly { readonly beat_at: string }[];
};

describe("the sentinel's numbers", () => {
  it("adds up the ledger like the database function, and keeps the services alive", async () => {
    const { clock, connect } = world();
    const db = connect();
    clock.now += 3 * 60 * 60_000;
    const now = new Date(clock.now).toISOString();
    const { data } = (await db.rpc("sentinela_overview", { p_now: now })) as unknown as {
      data: Overview;
    };
    const sum = (rows: readonly Sums[]) => rows.reduce((total, row) => total + row.month_eur, 0);
    expect(data.spend.month_eur).toBeGreaterThan(data.spend.today_eur);
    expect(data.spend.today_eur).toBeGreaterThan(3);
    for (const group of ["by_provider", "by_agent", "by_project", "by_mandate"] as const) {
      expect(sum(data.spend[group])).toBeCloseTo(data.spend.month_eur, 6);
    }
    for (const beat of data.heartbeats)
      expect(clock.now - Date.parse(beat.beat_at)).toBeLessThan(5 * 60_000);
  });
});
