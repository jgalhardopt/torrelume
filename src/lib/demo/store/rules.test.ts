// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/db/types";
import { DEMO_SERVICE_KEY } from "../constants";
import { DEMO_SUPABASE_URL } from "../flag";
import { createBaseline } from "../seed";
import { seedRow } from "../seed/context";
import { personId } from "../seed/studio";
import { DEMO_PEOPLE, type DemoPersonKey } from "../see-as";
import { DEMO_ACCESS_TOKEN } from "../session";
import { mintVisitor, parseVisitor, type Visitor } from "../visitor";
import { handleDemoRequest } from "./fetch";
import { cachedBaselines } from "./global";
import { TABLES } from "./meta.generated";
import { parseFilter, type Condition } from "./parse";
import { filterRows } from "./query";
import { PersonRules } from "./rules";
import { Sandbox, SandboxStore } from "./sandbox";
import { DEFAULTS, TABLE_ACCESS } from "./schema";
import { StoreError, type Json, type Row } from "./types";
import { deleteRows, insertRows, updateRows } from "./write";
import { Work } from "./work";

/**
 * The demo's rules against the matrix the database is tested with (ADR-0032 D14). The expectation is read
 * out of the database's own test, so the two cannot drift apart: the same roles, the same rows in a
 * project that was given (A), in one that was not (B) and in none, and the same attempts to write.
 */
const MATRIX_FILE = join(__dirname, "../../../../supabase/tests/160-access-matrix.test.sql");
type Levels = { lead: boolean; work: string; docs: string; clients: string; money: string };
type Matrix = {
  roles: Record<string, Levels>;
  tables: Record<string, { part: string; write: string[]; own?: boolean }>;
  special: Record<string, string>;
  owner_only: string[];
};
const matrix = JSON.parse(
  /\$matrix\$([\s\S]*?)\$matrix\$/.exec(readFileSync(MATRIX_FILE, "utf8"))?.[1] ?? "",
) as Matrix;

const NOW = Date.UTC(2026, 5, 17, 9, 30);
const LONG_AGO = "2026-01-05T10:00:00+00:00";
const uuid = (group: string, n: number): string =>
  `${group}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const A = uuid("aaaaaaaa", 1);
const A2 = uuid("aaaaaaaa", 2);
const B = uuid("bbbbbbbb", 1);
const SPOTS = { a: A, b: B, n: null } as const;
type Spot = keyof typeof SPOTS;
/** The row of table number `n` in a spot, as the database's test numbers them. */
const rid = (spot: Spot, n: number): string => uuid(`dddddd${spot}${spot}`.replace(/n/g, "0"), n);

const ROLES = Object.keys(matrix.roles);
/** As in the database's test: without a grant, never invited, access ended, and read on everything. */
const OTHERS = ["nobody", "viewer", "closed", "everywhere"] as const;
const PEOPLE = [...ROLES, ...OTHERS];
const person = (role: string): string => uuid("eeeeeeee", PEOPLE.indexOf(role) + 1);
const OWNER = uuid("eeeeeeee", 99);
/** What each person wrote: a note, a conversation, and a conversation with somebody in it. */
const own = (role: string, n: number): string => uuid("cccccccc", PEOPLE.indexOf(role) * 10 + n);

function world(): Record<string, Row[]> {
  const tables: Record<string, Row[]> = {};
  let made = 0;
  const add = (table: string, values: Record<string, Json>): void => {
    const stamps = Object.fromEntries(
      ["created_at", "updated_at"]
        .filter((name) => Object.hasOwn(TABLES[table]?.columns ?? {}, name))
        .map((name) => [name, LONG_AGO]),
    );
    const id = TABLES[table]?.columns.id;
    made += 1;
    const key =
      id === undefined ? {} : { id: id.kind === "number" ? made : uuid("77777777", made) };
    // Whatever else the table insists on and no rule looks at.
    const FILL: Record<string, Json> = {
      string: "x",
      number: 0,
      boolean: false,
      json: {},
      array: [],
      timestamp: LONG_AGO,
      date: "2026-01-05",
    };
    const rest = Object.fromEntries(
      Object.entries(TABLES[table]?.columns ?? {})
        .filter(([name, column]) => !column.nullable && !Object.hasOwn(DEFAULTS[table] ?? {}, name))
        .filter(([, column]) => Object.hasOwn(FILL, column.kind))
        .map(([name, column]) => [name, FILL[column.kind] as Json]),
    );
    (tables[table] ??= []).push(seedRow(table, { ...rest, ...stamps, ...key, ...values }));
  };
  const spots = Object.keys(SPOTS) as Spot[];
  const filed = spots.filter((spot) => SPOTS[spot] !== null);

  add("profiles", { id: OWNER, email: "owner@example.com", role: "admin" });
  for (const role of PEOPLE) {
    add("profiles", {
      id: person(role),
      email: `${role}@example.com`,
      role: role === "viewer" ? "viewer" : "member",
      name: role,
      closed_at: role === "closed" ? LONG_AGO : null,
    });
  }
  for (const [index, id] of [A, A2, B].entries()) {
    add("projects", { id, slug: `matrix-${index}`, name: `matrix ${index}`, phase: "discovery" });
  }
  for (const role of PEOPLE) {
    if (role === "nobody") continue;
    if (role === "everywhere") {
      add("access_grants", {
        profile_id: person(role),
        work: "read",
        docs: "read",
        clients: "read",
        money: "read",
      });
      continue;
    }
    const levels = matrix.roles[role] ?? (matrix.roles.lead as Levels);
    for (const project of [A, A2]) {
      add("access_grants", {
        profile_id: person(role),
        project_id: project,
        ...levels,
      });
    }
  }

  for (const spot of spots) {
    const project = SPOTS[spot];
    add("tasks", { id: rid(spot, 1), project_id: project, title: `matrix ${spot}` });
    add("task_events", {
      id: spots.indexOf(spot) + 1,
      task_id: rid(spot, 1),
      type: "comment",
      actor: "admin",
    });
    add("task_attachments", {
      id: rid(spot, 2),
      task_id: rid(spot, 1),
      kind: "url",
      url: "https://example.com/x",
    });
    add("tasks", { id: rid(spot, 3), project_id: project, title: `question ${spot}` });
    // Answered: an open question would make its task an agent's, which is another rule.
    add("approvals", {
      id: rid(spot, 4),
      task_id: rid(spot, 3),
      question: "?",
      decision: "approved",
    });
    add("calendar_events", {
      id: rid(spot, 5),
      uid: `matrix-${spot}@example.com`,
      title: "event",
      starts_at: LONG_AGO,
      ends_at: LONG_AGO,
      project_id: project,
      created_by: "owner",
    });
    add("organizations", { id: rid(spot, 10), name: `org ${spot}` });
    add("organization_domains", {
      domain: `matrix-${spot}.example`,
      organization_id: rid(spot, 10),
    });
    add("contacts", { id: rid(spot, 11), name: `contact ${spot}`, organization_id: rid(spot, 10) });
    add("contact_emails", { email: `${spot}@matrix.example`, contact_id: rid(spot, 11) });
    add("interactions", {
      id: rid(spot, 12),
      kind: "meeting",
      project_id: project,
      created_by: "owner",
      occurred_at: LONG_AGO,
    });
    add("interaction_contacts", { interaction_id: rid(spot, 12), contact_id: rid(spot, 11) });
    add("interaction_transcripts", { interaction_id: rid(spot, 12), body_md: "said" });
    add("calendar_event_contacts", { event_id: rid(spot, 5), contact_id: rid(spot, 11) });
    add("tags", { id: rid(spot, 13), name: `matrix ${spot}`, slug: `matrix-${spot}` });
    add("boards", { id: rid(spot, 14), title: `matrix ${spot}`, slug: `matrix-${spot}` });
  }
  for (const spot of filed) {
    const project = SPOTS[spot];
    add("project_notes", { id: rid(spot, 6), project_id: project, body_md: "note" });
    add("reports", {
      id: rid(spot, 7),
      series_id: rid(spot, 7),
      version: 1,
      project_id: project,
      title: "report",
      body_md: "text",
      author_kind: "owner",
      is_money: false,
    });
    add("project_links", {
      id: rid(spot, 8),
      project_id: project,
      url: `https://example.com/${spot}`,
    });
    add("project_repos", {
      id: rid(spot, 9),
      project_id: project,
      repo_url: `https://github.com/example/${spot}`,
      repo_name: `example/${spot}`,
      ordinal: 1,
    });
    add("project_contacts", { project_id: project, contact_id: rid(spot, 11), role: "client" });
    add("project_tags", { project_id: project, tag_id: rid(spot, 13) });
    add("board_projects", { board_id: rid(spot, 14), project_id: project });
    add("project_money", { project_id: project, agreed_value: 5000 });
    add("project_money_lines", {
      id: rid(spot, 17),
      project_id: project,
      kind: "income",
      label: "line",
      amount: 100,
    });
    add("project_phase_history", {
      id: filed.indexOf(spot) + 1,
      project_id: project,
      from_phase: "idea",
      to_phase: "discovery",
      actor: "owner",
      changed_at: LONG_AGO,
    });
  }
  // One end in B is enough to hide a line.
  add("project_edges", { id: rid("a", 15), source_id: A, target_id: A2 });
  add("project_edges", { id: rid("b", 15), source_id: A, target_id: B });
  add("regions", { id: rid("n", 16), title: "matrix", x: 0, y: 0, width: 200, height: 200 });
  for (const role of PEOPLE) {
    add("project_notes", {
      id: own(role, 1),
      project_id: A,
      body_md: "own",
      author_kind: "person",
      author_profile_id: person(role),
    });
    for (const [n, subject] of [
      [2, null],
      [3, "with people"],
    ] as const) {
      add("interactions", {
        id: own(role, n),
        kind: "visit",
        project_id: A,
        created_by: `person:${person(role)}`,
        subject,
        occurred_at: LONG_AGO,
      });
    }
    add("interaction_contacts", { interaction_id: own(role, 3), contact_id: rid("a", 11) });
  }
  // Something in every owner-only table, with the columns a careless rule might match.
  for (const table of matrix.owner_only) {
    if (tables[table] !== undefined) continue;
    const columns = TABLES[table]?.columns ?? {};
    tables[table] = PEOPLE.map((role) =>
      Object.fromEntries(
        Object.keys(columns).map((name) => [
          name,
          name === "project_id" ? A : name === "task_id" ? rid("a", 1) : person(role),
        ]),
      ),
    );
  }
  return tables;
}

const baseline = { anchor: NOW, tables: world() };
const eq = (column: string, value: Json): Condition =>
  parseFilter(column, value === null ? "is.null" : `eq.${String(value)}`);

type Probe = {
  /** The row of a spot. */
  readonly find: (spot: Spot) => readonly Condition[];
  /** For the tables where only what one wrote may be changed: that row. */
  readonly own?: (role: string) => readonly Condition[];
  readonly update: Record<string, Json>;
  readonly insert: (role: string) => Record<string, Json>;
};
const byId = (n: number) => (spot: Spot) => [eq("id", rid(spot, n))];
const byProject = (spot: Spot) => [eq("project_id", SPOTS[spot])];
const by = (column: string, n: number) => (spot: Spot) => [eq(column, rid(spot, n))];

const PROBES: Record<string, Probe> = {
  project_money: {
    find: byProject,
    update: { agreed_value: 1 },
    insert: () => ({ project_id: A2, agreed_value: 1 }),
  },
  project_money_lines: {
    find: byId(17),
    update: { amount: 1 },
    insert: () => ({ project_id: A, kind: "cost", label: "x", amount: 1 }),
  },
  projects: {
    find: (spot) => [eq("id", SPOTS[spot])],
    update: { summary: "x" },
    insert: () => ({ slug: "matrix-new", name: "x" }),
  },
  project_phase_history: {
    find: byProject,
    update: { note: "x" },
    insert: () => ({ project_id: A, from_phase: "idea", to_phase: "build", actor: "owner" }),
  },
  project_tags: {
    find: byProject,
    update: { created_at: "2026-06-01T00:00:00+00:00" },
    insert: () => ({ project_id: A, tag_id: rid("n", 13) }),
  },
  tags: {
    find: byId(13),
    update: { name: "x" },
    insert: () => ({ name: "new", slug: "matrix-new" }),
  },
  board_projects: {
    find: byProject,
    update: { label: "x" },
    insert: () => ({ board_id: rid("n", 14), project_id: A }),
  },
  boards: {
    find: byId(14),
    update: { title: "x" },
    insert: () => ({ title: "x", slug: "matrix-new" }),
  },
  project_edges: {
    find: byId(15),
    update: { label: "x" },
    insert: () => ({ source_id: A2, target_id: A }),
  },
  tasks: { find: byId(1), update: { title: "x" }, insert: () => ({ project_id: A, title: "x" }) },
  task_events: {
    find: by("task_id", 1),
    update: { actor: "x" },
    insert: () => ({ task_id: rid("a", 1), type: "comment", actor: "admin" }),
  },
  task_attachments: {
    find: byId(2),
    update: { label: "x" },
    insert: () => ({ task_id: rid("a", 1), kind: "image", storage_path: "somebody/else.png" }),
  },
  approvals: {
    find: byId(4),
    update: { decision: "rejected" },
    insert: () => ({ task_id: rid("a", 1), question: "?" }),
  },
  calendar_events: {
    find: byId(5),
    update: { title: "x" },
    insert: () => ({
      uid: "matrix-new@example.com",
      title: "x",
      starts_at: LONG_AGO,
      ends_at: LONG_AGO,
      project_id: A,
      created_by: "owner",
    }),
  },
  project_notes: {
    find: byId(6),
    own: (role) => [eq("author_profile_id", person(role))],
    update: { body_md: "x" },
    insert: () => ({ project_id: A, body_md: "x" }),
  },
  reports: {
    find: byId(7),
    update: { title: "x" },
    insert: () => ({ project_id: A, title: "x", body_md: "y", author_kind: "owner" }),
  },
  project_links: {
    find: byId(8),
    update: { label: "x" },
    insert: () => ({ project_id: A, url: "https://example.com/new" }),
  },
  project_repos: {
    find: byId(9),
    update: { repo_name: "x" },
    insert: () => ({
      project_id: A,
      repo_url: "https://github.com/example/new",
      repo_name: "example/new",
      ordinal: 2,
    }),
  },
  project_contacts: {
    find: by("contact_id", 11),
    update: { role: "x" },
    insert: () => ({ project_id: A2, contact_id: rid("a", 11), role: "x" }),
  },
  contacts: { find: byId(11), update: { notes_md: "x" }, insert: () => ({ name: "x" }) },
  contact_emails: {
    find: by("contact_id", 11),
    update: { is_primary: true },
    insert: () => ({ email: "new@matrix.example", contact_id: rid("a", 11) }),
  },
  organizations: { find: byId(10), update: { notes_md: "x" }, insert: () => ({ name: "x" }) },
  organization_domains: {
    find: by("organization_id", 10),
    update: { domain: "new.matrix.example" },
    insert: () => ({ domain: "new.matrix.example", organization_id: rid("a", 10) }),
  },
  interactions: {
    find: byId(12),
    own: (role) => [eq("id", own(role, 2))],
    update: { summary_md: "x" },
    insert: () => ({ kind: "visit", project_id: A }),
  },
  interaction_contacts: {
    find: by("interaction_id", 12),
    own: (role) => [eq("interaction_id", own(role, 3))],
    update: { contact_id: rid("a", 11) },
    insert: (role) => ({ interaction_id: own(role, 2), contact_id: rid("a", 11) }),
  },
  interaction_transcripts: {
    find: by("interaction_id", 12),
    update: { body_md: "x" },
    insert: (role) => ({ interaction_id: own(role, 2), body_md: "x" }),
  },
};

/** One attempt in a sandbox of its own, so nothing is left behind. The number of rows, or the refusal. */
function attempt(role: string, run: (sandbox: Sandbox, rules: PersonRules, work: Work) => number) {
  const sandbox = new Sandbox(baseline);
  const work = new Work();
  const rules = new PersonRules(person(role), (table) => sandbox.rows(table), NOW, work);
  try {
    return String(run(sandbox, rules, work));
  } catch (error) {
    if (error instanceof StoreError) {
      return error.code === "42501" ? "42501" : `${error.code} ${error.message}`;
    }
    throw error;
  }
}

const reads = (role: string, table: string, spot: Spot): string =>
  attempt(
    role,
    (_sandbox, rules, work) =>
      filterRows(table, rules.visible(table), (PROBES[table] as Probe).find(spot), work).length,
  );

const writes = (role: string, table: string, what: "insert" | "update" | "delete"): string => {
  const probe = PROBES[table] as Probe;
  const where = probe.own?.(role) ?? probe.find("a");
  return attempt(role, (sandbox, rules, work) =>
    what === "insert"
      ? insertRows(sandbox, table, [probe.insert(role)], {}, NOW, work, rules).length
      : what === "update"
        ? updateRows(sandbox, table, where, probe.update, NOW, work, rules).length
        : deleteRows(sandbox, table, where, NOW, work, rules).length,
  );
};

const level = (levels: Levels, part: string): string =>
  part === "base" ? (levels.lead ? "write" : "read") : (levels[part as keyof Levels] as string);
const refused = (got: string): boolean => got === "0" || got === "42501";
/** What got through, with its error when it failed for another reason than access. */
const through = (role: string, table: string): string[] =>
  (["delete", "insert", "update"] as const)
    .map((what) => [what, writes(role, table, what)] as const)
    .filter(([, got]) => !refused(got))
    .map(([what, got]) => (got === "1" ? what : `${what} ${got}`));

const TABLE_NAMES = Object.keys(matrix.tables);

describe("the matrix", () => {
  it("is the one the database is tested with, and every table in it can be tried here", () => {
    expect(ROLES).toEqual(["lead", "team", "accounts", "reader", "clients", "papers", "base"]);
    expect(TABLE_NAMES.filter((table) => PROBES[table] === undefined)).toEqual([]);
    expect(Object.keys(PROBES).filter((table) => matrix.tables[table] === undefined)).toEqual([]);
    for (const table of TABLE_NAMES) {
      for (const spot of ["a", "b"] as const) {
        const found = filterRows(
          table,
          baseline.tables[table] ?? [],
          PROBES[table]!.find(spot),
          new Work(),
        );
        expect(found.length, `${table} has a row in ${spot}`).toBeGreaterThan(0);
      }
    }
  });
});

describe.each(TABLE_NAMES)("%s", (table) => {
  const { part, write } = matrix.tables[table]!;

  it.each(ROLES)("%s reads it in its own project as the matrix says, and nowhere else", (role) => {
    const open = level(matrix.roles[role]!, part) !== "none";
    expect(reads(role, table, "a") !== "0", `${role} reads ${table} of A`).toBe(open);
    expect([reads(role, table, "b"), reads(role, table, "n")]).toEqual(["0", "0"]);
  });

  it.each(ROLES)("%s writes it exactly as the matrix says", (role) => {
    const may = level(matrix.roles[role]!, part) === "write" ? [...write].sort() : [];
    expect(through(role, table)).toEqual(may);
  });

  it.each(["nobody", "viewer", "closed"])("%s: nothing", (role) => {
    expect((["a", "b", "n"] as const).map((spot) => reads(role, table, spot))).toEqual([
      "0",
      "0",
      "0",
    ]);
    expect(through(role, table)).toEqual([]);
  });

  it("read on every project: A and B, nothing unfiled, no write", () => {
    const got = (["a", "b", "n"] as const).map((spot) => reads("everywhere", table, spot) !== "0");
    expect(got).toEqual([true, true, false]);
    expect(through("everywhere", table)).toEqual([]);
  });
});

// The matrix tries what a person wrote themselves; the same change on somebody else's row finds nothing.
describe.each(TABLE_NAMES.filter((table) => matrix.tables[table]!.own === true))("%s", (table) => {
  it("is changed and deleted only by whoever wrote it", () => {
    const where = PROBES[table]!.find("a");
    for (const role of ROLES) {
      const got = [
        attempt(
          role,
          (sandbox, rules, work) =>
            updateRows(sandbox, table, where, PROBES[table]!.update, NOW, work, rules).length,
        ),
        attempt(
          role,
          (sandbox, rules, work) => deleteRows(sandbox, table, where, NOW, work, rules).length,
        ),
      ];
      expect(got.every(refused), `${role}: ${got.join(", ")}`).toBe(true);
    }
  });
});

describe("the rest of the matrix", () => {
  const rules = (role: string): PersonRules =>
    new PersonRules(person(role), (table) => baseline.tables[table] ?? [], NOW, new Work());

  it("gives no person a row of an owner-only table", () => {
    for (const table of matrix.owner_only) {
      expect(baseline.tables[table]?.length, `${table} has rows`).toBeGreaterThan(0);
      for (const role of PEOPLE) expect(rules(role).visible(table), `${role} ${table}`).toEqual([]);
    }
  });

  it("opens the special ones as the database does", () => {
    const count = (role: string, table: string): number => rules(role).visible(table).length;
    expect(Object.keys(matrix.special).sort()).toEqual([
      "calendar_event_contacts",
      "profiles",
      "regions",
    ]);
    expect(["lead", "everywhere", "closed"].map((role) => count(role, "regions"))).toEqual([
      0, 1, 0,
    ]);
    expect(
      ["lead", "team", "clients", "everywhere"].map((role) =>
        count(role, "calendar_event_contacts"),
      ),
    ).toEqual([1, 0, 0, 2]);
    expect(["lead", "nobody", "viewer", "closed"].map((role) => count(role, "profiles"))).toEqual([
      1, 1, 0, 0,
    ]);
  });

  it("lets nobody promote themselves or give themselves access", () => {
    expect(
      attempt(
        "lead",
        (sandbox, own, work) =>
          updateRows(
            sandbox,
            "profiles",
            [eq("id", person("lead"))],
            { role: "admin" },
            NOW,
            work,
            own,
          ).length,
      ),
    ).toBe("0");
    expect(
      attempt(
        "lead",
        (sandbox, own, work) =>
          insertRows(
            sandbox,
            "access_grants",
            [{ profile_id: person("lead"), money: "write" }],
            {},
            NOW,
            work,
            own,
          ).length,
      ),
    ).toBe("42501");
  });

  it("says which of the matrix's tables the demo lets nobody write, the owner included", () => {
    expect(TABLE_NAMES.filter((table) => TABLE_ACCESS.get(table) !== "sandbox")).toEqual([
      "project_phase_history",
      "task_attachments",
      "reports",
    ]);
  });
});

describe("what a rule costs", () => {
  it("stays small when a visitor has hung thousands of tasks from each other", () => {
    const CHAIN = 3_000;
    const link = (n: number): string => uuid("12121212", n);
    const chain = Array.from({ length: CHAIN }, (_, n) =>
      seedRow("tasks", {
        id: link(n + 1),
        project_id: A,
        title: `link ${n + 1}`,
        parent_task_id: n === 0 ? null : link(n),
        created_at: LONG_AGO,
        updated_at: LONG_AGO,
      }),
    );
    const sandbox = new Sandbox({
      anchor: NOW,
      tables: { ...baseline.tables, tasks: [...(baseline.tables.tasks ?? []), ...chain] },
    });
    const work = new Work();
    const rules = new PersonRules(person("team"), (table) => sandbox.rows(table), NOW, work);
    // The top of the chain under its own last link: every task above the new parent is looked at once.
    expect(() =>
      updateRows(
        sandbox,
        "tasks",
        [eq("id", link(1))],
        { parent_task_id: link(CHAIN) },
        NOW,
        work,
        rules,
      ),
    ).toThrow(/parent_not_allowed/);
    expect(rules.below(link(1)).size).toBe(CHAIN - 1);
    // A pass per link would be nine million steps, more than a request may spend at all.
    expect(work.spent).toBeLessThan(100 * CHAIN);
  });
});

/* ---------------------------------------- the four seeded people, through the store ---------------------------------------- */

const START = Date.UTC(2026, 5, 17, 9, 30);

function demo() {
  const store = new SandboxStore({
    baseline: cachedBaselines((anchor) => createBaseline(anchor, "en")),
    now: () => START,
  });
  const visitor = parseVisitor(mintVisitor(START), START) as Visitor;
  const connect = (
    as: DemoPersonKey | null,
    token: string = DEMO_ACCESS_TOKEN,
  ): SupabaseClient<Database> =>
    createClient<Database>(DEMO_SUPABASE_URL, "demo-publishable", {
      auth: { persistSession: false, autoRefreshToken: false },
      accessToken: async () => token,
      global: {
        fetch: (input, init) =>
          handleDemoRequest(new Request(input, init), {
            store,
            context: { visitor, ip: null, as },
            now: START,
          }),
      },
    });
  return { connect };
}

describe("See as", () => {
  const names = async (db: SupabaseClient<Database>): Promise<string[]> =>
    ((await db.from("projects").select("name").order("name")).data ?? []).map((row) => row.name);

  it("shows each of the four what they were given, and the owner everything", async () => {
    const { connect } = demo();
    expect(await names(connect(null))).toHaveLength(10);
    expect(await names(connect("tamsin"))).toEqual(["Fennimoor Ferries", "Studio Site"]);
    expect(await names(connect("noor"))).toEqual(["Studio Site", "Tandem Timer"]);
    expect(await names(connect("maeve"))).toEqual(["Marrowby Museum"]);
    expect(await names(connect("idris"))).toHaveLength(10);
  });

  it("keeps Money for the one who has it, notes filed under it included", async () => {
    const { connect } = demo();
    const money = async (as: DemoPersonKey | null) => {
      const db = connect(as);
      const [worth, lines, notes] = await Promise.all([
        db.from("project_money").select("project_id"),
        db.from("project_money_lines").select("id"),
        db.from("project_notes").select("id").eq("is_money", true),
      ]);
      return [worth.data?.length, lines.data?.length, notes.data?.length];
    };
    expect(await money(null)).toEqual([3, 8, 1]);
    expect(await money("idris")).toEqual([3, 8, 1]);
    for (const as of ["tamsin", "noor", "maeve"] as const)
      expect(await money(as)).toEqual([0, 0, 0]);
  });

  it("answers who they are, and what they may do, as the database would", async () => {
    const { connect } = demo();
    const tamsin = connect("tamsin");
    const { data: profiles } = await tamsin.from("profiles").select("id, role, name");
    expect(profiles).toEqual([{ id: personId("tamsin"), role: "member", name: "Tamsin" }]);
    const { data: access } = await tamsin.rpc("my_access");
    expect(access?.map((row) => [row.lead, row.work, row.clients, row.money]).sort()).toEqual([
      [false, "write", "none", "none"],
      [true, "write", "write", "none"],
    ]);
    expect((await tamsin.rpc("agent_names")).data?.length).toBeGreaterThan(8);
    expect((await tamsin.from("agents").select("id")).data).toEqual([]);
    // The owner's functions are not hers.
    expect((await tamsin.rpc("sentinela_overview", {} as never)).error?.code).toBe("42501");
    expect((await connect(null).rpc("my_access")).data).toEqual([]);
  });

  it("does not let an embed, a count or a write reach round the rule", async () => {
    const { connect } = demo();
    const maeve = connect("maeve");
    const { data: tasks } = await maeve.from("tasks").select("title, projects(name)");
    expect(new Set(tasks?.map((task) => task.projects?.name))).toEqual(
      new Set(["Marrowby Museum"]),
    );
    const { data: projects } = await maeve
      .from("projects")
      .select("name, project_notes(id), tasks(id)");
    expect(projects).toHaveLength(1);
    const { count } = await maeve.from("tasks").select("id", { count: "exact", head: true });
    expect(count).toBe(tasks?.length);

    // A reader changes nothing: the row is not there for an update, and a new one is refused.
    const { data: task } = await maeve.from("tasks").select("id, project_id").limit(1).single();
    const changed = await maeve
      .from("tasks")
      .update({ title: "mine now" })
      .eq("id", task!.id)
      .select();
    expect(changed.data).toEqual([]);
    const added = await maeve.from("tasks").insert({ project_id: task!.project_id, title: "x" });
    expect(added.error?.code).toBe("42501");
    // The owner's change of the same row goes through.
    const owner = connect(null);
    expect(
      (await owner.from("tasks").update({ title: "seen" }).eq("id", task!.id).select()).data,
    ).toHaveLength(1);
  });

  it("lets a colleague work where they may, in their own name", async () => {
    const { connect } = demo();
    const noor = connect("noor");
    const { data: timer } = await noor
      .from("projects")
      .select("id")
      .eq("name", "Tandem Timer")
      .single();
    const made = await noor
      .from("tasks")
      .insert({ project_id: timer!.id, title: "Pick the paper" })
      .select("id, created_by, edited_by, origin")
      .single();
    expect(made.data).toMatchObject({ created_by: personId("noor"), edited_by: personId("noor") });
    expect((await noor.rpc("may_write_task", { p_task_id: made.data!.id })).data).toBe(true);
    const comment = await noor.rpc("person_task_event", {
      p_task_id: made.data!.id,
      p_type: "comment",
      p_payload: { note_md: " Laid, 120 g. " },
    });
    expect(comment.error).toBeNull();
    const { data: events } = await noor
      .from("task_events")
      .select("type, actor, payload")
      .eq("task_id", made.data!.id);
    expect(events).toEqual([
      {
        type: "comment",
        actor: `person:${personId("noor")}`,
        payload: { note_md: "Laid, 120 g.", via: "ui" },
      },
    ]);
    // What a person may not set is filled in for them on the way in, and refused afterwards.
    const forged = await noor
      .from("tasks")
      .insert({ project_id: timer!.id, title: "x", origin: "mcp" })
      .select("id, origin")
      .single();
    expect(forged.data?.origin).toBe("ui");
    const later = await noor.from("tasks").update({ origin: "mcp" }).eq("id", forged.data!.id);
    expect(later.error?.message).toContain("not_yours_to_set: tasks.origin");
    // A task an agent holds is read-only, comments included.
    const { data: held } = await noor
      .from("tasks")
      .select("id")
      .eq("project_id", timer!.id)
      .eq("assignee_type", "ai")
      .not("status", "in", "(done,cancelled)")
      .limit(1)
      .single();
    expect((await noor.rpc("may_write_task", { p_task_id: held!.id })).data).toBe(false);
    expect((await noor.from("tasks").update({ title: "x" }).eq("id", held!.id)).error?.code).toBe(
      "42501",
    );
  });

  it("sends a task to the bin with all below it or not at all, and the database writes it down", async () => {
    const { connect } = demo();
    const noor = connect("noor");
    const { data: timer } = await noor
      .from("projects")
      .select("id")
      .eq("name", "Tandem Timer")
      .single();
    const add = async (title: string, parent: string | null = null): Promise<string> =>
      (
        await noor
          .from("tasks")
          .insert({ project_id: timer!.id, title, parent_task_id: parent })
          .select("id")
          .single()
      ).data!.id;
    const top = await add("Cover");
    const under = await add("Back cover", top);
    const at = new Date(START).toISOString();
    const alone = await noor.from("tasks").update({ deleted_at: at }).eq("id", top);
    expect(alone.error?.message).toContain("branch_not_whole");
    const whole = await noor
      .from("tasks")
      .update({ deleted_at: at })
      .in("id", [top, under])
      .select("id");
    expect(whole.data).toHaveLength(2);
    const { data: events } = await noor.from("task_events").select("task_id, type, actor, payload");
    expect(events?.filter((event) => event.type === "deleted")).toEqual([
      {
        task_id: top,
        type: "deleted",
        actor: `person:${personId("noor")}`,
        payload: { via: "ui", children: [under] },
      },
    ]);
    // History is the database's to write: nobody says "deleted" for themselves.
    const said = await noor.rpc("person_task_event", { p_task_id: top, p_type: "deleted" });
    expect(said.error?.code).toBe("22023");
  });

  it("makes a contact, its address and its place in the project in one go, for whoever writes Clients", async () => {
    const { connect } = demo();
    const tamsin = connect("tamsin");
    const { data: ferries } = await tamsin
      .from("projects")
      .select("id")
      .eq("name", "Fennimoor Ferries")
      .single();
    const card = {
      p_project_id: ferries!.id,
      p_name: "Wilf Marsh",
      p_job_title: "Skipper",
      p_phones: [],
      p_emails: ["wilf@example.com"],
      p_role: "crew",
      p_is_primary: true,
    };
    const made = await tamsin.rpc("person_new_contact", card);
    expect(made.error).toBeNull();
    const { data: contact } = await tamsin
      .from("contacts")
      .select(
        "name, created_by, contact_emails(email, is_primary), project_contacts(role, is_primary)",
      )
      .eq("id", made.data as string)
      .single();
    expect(contact).toEqual({
      name: "Wilf Marsh",
      created_by: `person:${personId("tamsin")}`,
      contact_emails: [{ email: "wilf@example.com", is_primary: true }],
      project_contacts: [{ role: "crew", is_primary: true }],
    });
    // The one who was primary before is no longer.
    const { data: primary } = await tamsin
      .from("project_contacts")
      .select("contact_id")
      .eq("project_id", ferries!.id)
      .eq("is_primary", true);
    expect(primary).toEqual([{ contact_id: made.data }]);
    // Studio Site is hers through the department, without Clients: no card there.
    const { data: site } = await tamsin
      .from("projects")
      .select("id")
      .eq("name", "Studio Site")
      .single();
    const closed = await tamsin.rpc("person_new_contact", {
      ...card,
      p_name: "Wilf Twice",
      p_emails: ["wilf.twice@example.com"],
      p_project_id: site!.id,
    });
    expect(closed.error?.code).toBe("42501");
    // An address that belongs to a card she cannot see: refused at the second step, and the card of the first is gone again.
    const taken = await tamsin.rpc("person_new_contact", {
      ...card,
      p_name: "Ida Again",
      p_emails: ["ida@bakery.example.com"],
    });
    expect(taken.error?.code).toBe("23505");
    const owner = connect(null);
    const named = async (name: string): Promise<number | null> =>
      (await owner.from("contacts").select("id", { count: "exact", head: true }).eq("name", name))
        .count;
    expect([
      await named("Wilf Marsh"),
      await named("Wilf Twice"),
      await named("Ida Again"),
    ]).toEqual([1, 0, 0]);
    // Maud is the primary contact no longer, and was not touched by the two refusals.
    expect(
      (await owner.from("project_contacts").select("contact_id").eq("project_id", ferries!.id))
        .data,
    ).toHaveLength(4);
  });

  it("follows what the visitor, as the owner, gives and takes away", async () => {
    const { connect } = demo();
    const owner = connect(null);
    const maeve = connect("maeve");
    const { data: bakery } = await owner
      .from("projects")
      .select("id")
      .eq("name", "Nettlebrook Bakery")
      .single();
    const grant = await owner
      .from("access_grants")
      .insert({
        profile_id: personId("maeve"),
        project_id: bakery!.id,
        work: "read",
        money: "read",
        preset: "custom",
      })
      .select("id")
      .single();
    expect(grant.error).toBeNull();
    expect(await names(maeve)).toEqual(["Marrowby Museum", "Nettlebrook Bakery"]);
    await owner.from("access_grants").delete().eq("profile_id", personId("maeve"));
    expect(await names(maeve)).toEqual([]);
  });

  it("is the session's only: the server's own key still reads everything", async () => {
    const { connect } = demo();
    expect(await names(connect("maeve", DEMO_SERVICE_KEY))).toHaveLength(10);
  });

  it("knows all four", () => {
    expect([...DEMO_PEOPLE].sort()).toEqual(["idris", "maeve", "noor", "tamsin"]);
  });
});
