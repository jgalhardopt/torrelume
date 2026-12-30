/**
 * The database's rules for a person who is not the owner, written again for the demo's "See as"
 * (ADR-0032 D7, D14). The real ones are the policies and triggers of `supabase/migrations`
 * (`people_and_access`, `member_policies`, `project_money`, `people_at_work`, `after_the_review`);
 * this file follows them rule for rule, and `rules.test.ts` holds it against the matrix the database is
 * tested with (`supabase/tests/160-access-matrix.test.sql`).
 *
 * Closed unless a rule opens it: a table that is not named here returns nothing to a person and
 * takes nothing from them. Nothing here protects anything, since every visitor of the demo is its
 * owner and all of it is invented; it is here so that the demo shows what a colleague would see.
 *
 * Every pass over a table is paid for from the request's `Work`, like the rest of the store: a visitor
 * may fill their sandbox with rows that hang from each other, and no rule may then take long.
 */
import type { RowSource } from "./query";
import { StoreError, type Json, type Row } from "./types";
import { coerce } from "./values";
import type { Work } from "./work";

type Level = "read" | "write";
type Part = "base" | "work" | "docs" | "clients" | "money";
type Input = Readonly<Record<string, Json | undefined>>;
type Test = (row: Row) => boolean;

const RANK: Readonly<Record<string, number>> = { none: 0, read: 1, write: 2 };
const HOUR_MS = 60 * 60 * 1000;
const NOBODY: Test = () => false;

const refused = (message: string): StoreError => new StoreError(403, "42501", message);
const rowRefused = (table: string): StoreError =>
  refused(`new row violates row-level security policy for table "${table}"`);

/** Rows that carry their project: the column, and the part that opens them. */
const BY_PROJECT: Readonly<Record<string, readonly [column: string, part: Part]>> = {
  projects: ["id", "base"],
  project_phase_history: ["project_id", "base"],
  project_tags: ["project_id", "base"],
  board_projects: ["project_id", "base"],
  tasks: ["project_id", "work"],
  calendar_events: ["project_id", "work"],
  project_links: ["project_id", "docs"],
  project_repos: ["project_id", "docs"],
  project_contacts: ["project_id", "clients"],
  interactions: ["project_id", "clients"],
  project_money: ["project_id", "money"],
  project_money_lines: ["project_id", "money"],
};
const BY_TASK: ReadonlySet<string> = new Set(["task_events", "task_attachments", "approvals"]);

/**
 * `member_write_guard`: the columns a person may set on insert and on update, and what is filled in
 * for them whatever they send. `$uid` is their id, `$person` is `person:<id>`, `$name` their name.
 */
const GUARD: Readonly<
  Record<string, readonly [insert: string, update: string, forced: Readonly<Record<string, Json>>]>
> = {
  projects: ["", "name,summary,context_md,goals_md,phase,phase_note", {}],
  tasks: [
    "project_id,parent_task_id,title,description_md,status,priority,assignee_type,assignee_id,deadline_at,sort_order",
    "parent_task_id,title,description_md,status,priority,assignee_type,assignee_id,deadline_at,sort_order,deleted_at",
    {
      origin: "ui",
      source: null,
      external_ref: null,
      idempotency_key: null,
      is_ai_blocker: false,
      metadata: {},
      result_md: null,
      repo_id: null,
      started_at: null,
      completed_at: null,
      archived_at: null,
      deleted_at: null,
      created_by: "$uid",
      edited_by: "$uid",
    },
  ],
  project_notes: [
    "project_id,body_md,category,tags,source,is_money",
    "body_md,category,tags,is_money",
    {
      author_kind: "person",
      author_label: "$name",
      author_profile_id: "$uid",
      share_link_id: null,
      author_token_hash: null,
    },
  ],
  project_links: [
    "project_id,kind,url,label,sort_order",
    "kind,url,label,sort_order",
    { meta: {} },
  ],
  contacts: [
    "name,organization_id,job_title,phones,notes_md,tags",
    "name,organization_id,job_title,phones,notes_md,tags",
    { archived_at: null, created_by: "$person" },
  ],
  contact_emails: ["email,contact_id,is_primary", "is_primary", {}],
  project_contacts: ["project_id,contact_id,role,is_primary", "role,is_primary", {}],
  organizations: [
    "name,kind,tax_id,website,phone,notes_md,tags",
    "name,kind,tax_id,website,phone,notes_md,tags",
    { archived_at: null, created_by: "$person" },
  ],
  interactions: [
    "kind,direction,occurred_at,duration_min,outcome,subject,summary_md,next_step,next_step_due,project_id,calendar_event_id",
    "direction,occurred_at,duration_min,outcome,subject,summary_md,next_step,next_step_due,calendar_event_id,follow_up_task_id",
    {
      source: "text",
      created_by: "$person",
      ai_summary_md: null,
      follow_up_task_id: null,
      mail_account_id: null,
      mail_message_id: null,
      mail_mailbox: null,
      mail_uid: null,
      mail_from: null,
    },
  ],
  interaction_contacts: ["interaction_id,contact_id", "", {}],
  interaction_transcripts: ["interaction_id,body_md", "", {}],
  project_money: ["project_id,currency,agreed_value,note_md", "currency,agreed_value,note_md", {}],
  project_money_lines: [
    "project_id,kind,status,label,amount,issued_on,due_on,paid_on,document_url",
    "kind,status,label,amount,issued_on,due_on,paid_on,document_url",
    { created_by: "$person" },
  ],
};
const ALWAYS_SET: ReadonlySet<string> = new Set(["id", "created_at", "updated_at"]);

type WriteRule = {
  /** WITH CHECK of the insert policy. */
  readonly insert?: Test;
  /** USING of the update policy, and its WITH CHECK when that asks for more. */
  readonly update?: Test;
  readonly updated?: Test;
  readonly delete?: Test;
};

export class PersonRules {
  private readonly memo = new Map<string, unknown>();
  /** How history names this person. */
  readonly actor: string;

  /**
   * @param source every row, as the owner reads it
   * @param now for the hour in which whoever made a contact still sees it before it is in a project
   * @param work what the request may still cost
   */
  constructor(
    readonly id: string,
    private readonly source: RowSource,
    private readonly now: number,
    private readonly work: Work,
  ) {
    this.actor = `person:${id}`;
  }

  /** The rows of a table, paid for: every rule that loops reads through here. */
  private all(table: string): readonly Row[] {
    const rows = this.source(table);
    this.work.spend(rows.length);
    return rows;
  }

  /** The rows of a table by one of their columns, read once. */
  private index(table: string, column: string): ReadonlyMap<Json, readonly Row[]> {
    return this.once(`index:${table}:${column}`, () => {
      const index = new Map<Json, Row[]>();
      for (const row of this.all(table)) {
        const key = row[column] ?? null;
        const bucket = index.get(key);
        if (bucket === undefined) index.set(key, [row]);
        else bucket.push(row);
      }
      return index;
    });
  }

  private task(id: Json): Row | undefined {
    this.work.spend(1);
    return this.index("tasks", "id").get(id)?.[0];
  }

  /** After a write: what was worked out from the rows may no longer hold. */
  forget(): void {
    this.memo.clear();
  }

  private once<T>(key: string, make: () => T): T {
    if (!this.memo.has(key)) this.memo.set(key, make());
    return this.memo.get(key) as T;
  }

  private profile(): Row | undefined {
    return this.once("profile", () =>
      this.all("profiles").find(
        (row) => row.id === this.id && row.role === "member" && row.closed_at === null,
      ),
    );
  }

  /** What this person was given, directly or through a department. Nothing once access has ended. */
  private grants(): readonly Row[] {
    return this.once("grants", () => {
      if (this.profile() === undefined) return [];
      const teams = new Set(
        this.all("team_members")
          .filter((row) => row.profile_id === this.id)
          .map((row) => row.team_id),
      );
      return this.all("access_grants").filter(
        (grant) =>
          grant.profile_id === this.id || (grant.team_id !== null && teams.has(grant.team_id)),
      );
    });
  }

  /** `member_projects`: where they have at least this level on this part. */
  projects(part: Part, level: Level): ReadonlySet<Json> {
    return this.once(`projects:${part}:${level}`, () => {
      const mine = this.grants().filter((grant) =>
        part === "base"
          ? level !== "write" || grant.lead === true
          : (RANK[String(grant[part])] ?? 0) >= (RANK[level] ?? 0),
      );
      return mine.some((grant) => grant.project_id === null)
        ? new Set(this.all("projects").map((row) => row.id as Json))
        : new Set(mine.map((grant) => grant.project_id as Json));
    });
  }

  private inProjects(column: string, part: Part, level: Level): Test {
    const projects = this.projects(part, level);
    return (row) => projects.has(row[column] ?? null);
  }

  private idsOf(table: string, test: Test, column = "id"): ReadonlySet<Json> {
    return new Set(
      this.all(table)
        .filter(test)
        .map((row) => row[column] as Json),
    );
  }

  /** `my_tasks`. */
  tasks(level: Level): ReadonlySet<Json> {
    return this.once(`tasks:${level}`, () =>
      this.idsOf("tasks", this.inProjects("project_id", "work", level)),
    );
  }

  /** Made by this person within the hour and in no project yet (`my_new_contact`). */
  private isNew(row: Row, attached: Test): boolean {
    return (
      row.created_by === this.actor &&
      Date.parse(String(row.created_at)) > this.now - HOUR_MS &&
      !attached(row) &&
      this.projects("clients", "write").size > 0
    );
  }

  private newContact(row: Row): boolean {
    return this.isNew(row, (contact) =>
      this.index("project_contacts", "contact_id").has(contact.id ?? null),
    );
  }

  private newOrganization(row: Row): boolean {
    return this.isNew(row, (organization) =>
      this.index("contacts", "organization_id").has(organization.id ?? null),
    );
  }

  /** `my_contacts`: a card is seen through the projects it is in. */
  contacts(level: Level): ReadonlySet<Json> {
    return this.once(
      `contacts:${level}`,
      () =>
        new Set([
          ...this.idsOf(
            "project_contacts",
            this.inProjects("project_id", "clients", level),
            "contact_id",
          ),
          ...this.idsOf("contacts", (row) => this.newContact(row)),
        ]),
    );
  }

  /** `my_organizations`: an organisation is seen through its contacts. */
  organizations(level: Level): ReadonlySet<Json> {
    return this.once(`organizations:${level}`, () => {
      const contacts = this.contacts(level);
      return new Set([
        ...this.idsOf(
          "contacts",
          (row) => row.organization_id !== null && contacts.has(row.id ?? null),
          "organization_id",
        ),
        ...this.idsOf("organizations", (row) => this.newOrganization(row)),
      ]);
    });
  }

  /** `my_access`: one row per project. */
  access(): Row[] {
    const byProject = new Map<Json, Record<string, Json>>();
    for (const grant of this.grants()) {
      const projects =
        grant.project_id === null
          ? this.all("projects").map((row) => row.id as Json)
          : [grant.project_id as Json];
      for (const project of projects) {
        const sum = byProject.get(project) ?? {
          project_id: project,
          lead: false,
          work: "none",
          docs: "none",
          clients: "none",
          money: "none",
        };
        sum.lead = sum.lead === true || grant.lead === true;
        for (const part of ["work", "docs", "clients", "money"] as const) {
          if ((RANK[String(grant[part])] ?? 0) > (RANK[String(sum[part])] ?? 0)) {
            sum[part] = grant[part] as Json;
          }
        }
        byProject.set(project, sum);
      }
    }
    return [...byProject.values()];
  }

  /** `agent_holds_task`: an agent is working on it, or waits for an answer about it. */
  agentHolds(taskId: Json): boolean {
    const task = this.task(taskId);
    if (task === undefined) return false;
    const asking = this.once(
      "asking",
      () =>
        new Set(
          this.all("approvals")
            .filter((row) => row.decision === "pending")
            .map((row) => row.task_id as Json),
        ),
    );
    const below = this.index("tasks", "parent_task_id").get(taskId) ?? [];
    this.work.spend(below.length);
    return (
      task.is_ai_blocker === true ||
      (task.assignee_type === "ai" && task.status !== "done" && task.status !== "cancelled") ||
      (task.origin === "mcp" &&
        task.status === "in_progress" &&
        task.assignee_type === "unassigned") ||
      asking.has(taskId) ||
      below.some((child) => child.deleted_at === null && asking.has(child.id ?? null))
    );
  }

  /** Every task that hangs below this one, however deep. */
  below(taskId: Json): ReadonlySet<Json> {
    const children = this.index("tasks", "parent_task_id");
    const found = new Set<Json>();
    for (const queue: Json[] = [taskId]; queue.length > 0;) {
      for (const child of children.get(queue.pop() ?? null) ?? []) {
        this.work.spend(1);
        const id = child.id ?? null;
        if (!found.has(id)) {
          found.add(id);
          queue.push(id);
        }
      }
    }
    return found;
  }

  /**
   * `member_task_bin`: when a person bins or restores tasks, whole branches or nothing, and one line of
   * history per branch, with the ids an undo brings back.
   */
  bin(changes: readonly (readonly [before: Row, after: Row])[]): Input[] {
    const after = new Map(changes.map(([, row]) => [row.id ?? null, row]));
    const flipped = changes.filter(
      ([before, row]) => (before.deleted_at === null) !== (row.deleted_at === null),
    );
    if (flipped.length === 0) return [];
    const children = this.index("tasks", "parent_task_id");
    for (const [, row] of flipped) {
      if (row.deleted_at === null) continue;
      for (const child of children.get(row.id ?? null) ?? []) {
        this.work.spend(1);
        if ((after.get(child.id ?? null) ?? child).deleted_at === null) {
          throw refused("branch_not_whole: a task goes to the bin with all its subtasks");
        }
      }
    }
    const moved = new Map(flipped.map(([, row]) => [row.id ?? null, row]));
    const branches = new Map<Json, Row[]>();
    for (const [, row] of flipped) {
      let root = row;
      for (let above = moved.get(root.parent_task_id ?? null); above !== undefined;) {
        this.work.spend(1);
        root = above;
        above = moved.get(root.parent_task_id ?? null);
      }
      const branch = branches.get(root.id ?? null) ?? [];
      branch.push(row);
      branches.set(root.id ?? null, branch);
    }
    return [...branches].map(([root, rows]) => {
      const binned = rows.every((row) => row.deleted_at !== null);
      const below = rows.map((row) => row.id as Json).filter((id) => id !== root);
      return {
        task_id: root,
        type: binned ? "deleted" : "restored",
        actor: this.actor,
        payload: { via: "ui", ...(binned ? { children: below.sort() } : {}) },
      };
    });
  }

  /** `may_write_task`. */
  mayWriteTask(taskId: Json): boolean {
    return this.tasks("write").has(taskId) && !this.agentHolds(taskId);
  }

  /* ---------------------------------------- reading ---------------------------------------- */

  private reads(table: string): Test {
    return this.once(`reads:${table}`, () => this.readRule(table));
  }

  private readRule(table: string): Test {
    const byProject = BY_PROJECT[table];
    if (byProject !== undefined) return this.inProjects(byProject[0], byProject[1], "read");
    if (BY_TASK.has(table)) {
      const tasks = this.tasks("read");
      return (row) => tasks.has(row.task_id ?? null);
    }
    const base = this.projects("base", "read");
    switch (table) {
      // Two doors, one per right: what is filed under Money is read with Money, not with Documents.
      case "project_notes":
      case "reports": {
        const docs = this.projects("docs", "read");
        const money = this.projects("money", "read");
        return (row) => (row.is_money === true ? money : docs).has(row.project_id ?? null);
      }
      // A line says that both clouds exist.
      case "project_edges":
        return (row) => base.has(row.source_id ?? null) && base.has(row.target_id ?? null);
      case "boards": {
        const boards = this.idsOf(
          "board_projects",
          (row) => base.has(row.project_id ?? null),
          "board_id",
        );
        return (row) => boards.has(row.id ?? null);
      }
      case "tags": {
        const tags = this.idsOf(
          "project_tags",
          (row) => base.has(row.project_id ?? null),
          "tag_id",
        );
        return (row) => tags.has(row.id ?? null);
      }
      // A title drawn on the canvas, tied to no project.
      case "regions": {
        const every = this.grants().some((grant) => grant.project_id === null);
        return () => every;
      }
      case "contacts": {
        const contacts = this.contacts("read");
        return (row) => contacts.has(row.id ?? null);
      }
      case "contact_emails": {
        const contacts = this.contacts("read");
        return (row) => contacts.has(row.contact_id ?? null);
      }
      case "organizations": {
        const organizations = this.organizations("read");
        return (row) => organizations.has(row.id ?? null);
      }
      case "organization_domains": {
        const organizations = this.organizations("read");
        return (row) => organizations.has(row.organization_id ?? null);
      }
      case "interaction_contacts":
      case "interaction_transcripts": {
        const interactions = this.idsOf(
          "interactions",
          this.inProjects("project_id", "clients", "read"),
        );
        return (row) => interactions.has(row.interaction_id ?? null);
      }
      case "calendar_event_contacts": {
        const events = this.idsOf("calendar_events", this.inProjects("project_id", "work", "read"));
        const contacts = this.contacts("read");
        return (row) => events.has(row.event_id ?? null) && contacts.has(row.contact_id ?? null);
      }
      // Their own row, to know who they are.
      case "profiles":
        return (row) => row.id === this.id && this.profile() !== undefined;
      default:
        return NOBODY;
    }
  }

  /** The rows of a table that this person reads. */
  visible(table: string): readonly Row[] {
    return this.once(`visible:${table}`, () => this.all(table).filter(this.reads(table)));
  }

  /* ---------------------------------------- writing ---------------------------------------- */

  /** Worked out once for a statement: its rows are all checked against what was there before it. */
  private writes(table: string): WriteRule {
    return this.once(`writes:${table}`, () => this.writeRule(table));
  }

  private writeRule(table: string): WriteRule {
    const inWrite = (part: Part, column = "project_id"): Test =>
      this.inProjects(column, part, "write");
    const mine = (column: string): Test => {
      const value = column === "created_by" ? this.actor : this.id;
      return (row) => row[column] === value;
    };
    const both =
      (...tests: Test[]): Test =>
      (row) =>
        tests.every((test) => test(row));

    switch (table) {
      // A lead changes the base.
      case "projects": {
        const lead = inWrite("base", "id");
        return { update: lead };
      }
      // No delete: a task goes to the bin, and its history and files stay.
      case "tasks": {
        const work = inWrite("work");
        return { insert: work, update: work };
      }
      // A note is changed and deleted by whoever wrote it.
      case "project_notes": {
        const docs = this.projects("docs", "write");
        const money = this.projects("money", "write");
        const door: Test = (row) =>
          (row.is_money === true ? money : docs).has(row.project_id ?? null);
        const own = both(mine("author_profile_id"), door);
        return { insert: door, update: own, delete: own };
      }
      case "project_links": {
        const docs = inWrite("docs");
        return { insert: docs, update: docs, delete: docs };
      }
      case "project_money":
      case "project_money_lines": {
        const money = inWrite("money");
        return { insert: money, update: money, delete: money };
      }
      // A link gives whoever has Clients on that project the whole card, so it takes write on both sides.
      case "contacts": {
        const contacts = this.contacts("write");
        const organizations = this.organizations("write");
        const some = this.projects("clients", "write").size > 0;
        const organization: Test = (row) =>
          row.organization_id === null || organizations.has(row.organization_id ?? null);
        const card: Test = (row) => contacts.has(row.id ?? null);
        return {
          insert: (row) => some && organization(row),
          update: card,
          updated: both(card, organization),
        };
      }
      case "contact_emails": {
        const contacts = this.contacts("write");
        const card: Test = (row) => contacts.has(row.contact_id ?? null);
        return { insert: card, update: card, delete: card };
      }
      case "project_contacts": {
        const clients = inWrite("clients");
        const contacts = this.contacts("write");
        return {
          insert: both(clients, (row) => contacts.has(row.contact_id ?? null)),
          update: clients,
          delete: clients,
        };
      }
      case "organizations": {
        const organizations = this.organizations("write");
        const some = this.projects("clients", "write").size > 0;
        return { insert: () => some, update: (row) => organizations.has(row.id ?? null) };
      }
      case "interactions": {
        const events = this.idsOf("calendar_events", this.inProjects("project_id", "work", "read"));
        const tasks = this.tasks("read");
        const event: Test = (row) =>
          row.calendar_event_id === null || events.has(row.calendar_event_id ?? null);
        const own = both(mine("created_by"), inWrite("clients"));
        return {
          insert: both(inWrite("clients"), event),
          update: own,
          updated: both(
            own,
            event,
            (row) => row.follow_up_task_id === null || tasks.has(row.follow_up_task_id ?? null),
          ),
          delete: own,
        };
      }
      case "interaction_contacts": {
        const own = this.ownInteraction();
        const contacts = this.contacts("read");
        return {
          insert: both(own, (row) => contacts.has(row.contact_id ?? null)),
          delete: own,
        };
      }
      case "interaction_transcripts":
        return { insert: this.ownInteraction() };
      default:
        return {};
    }
  }

  /** The row hangs from a conversation that this person wrote down, in a project whose Clients they write. */
  private ownInteraction(): Test {
    const clients = this.inProjects("project_id", "clients", "write");
    const own = this.idsOf("interactions", (row) => row.created_by === this.actor && clients(row));
    return (row) => own.has(row.interaction_id ?? null);
  }

  /** Which rows an update or a delete finds. The others are not there for this person. */
  touches(op: "update" | "delete", table: string): Test {
    return this.writes(table)[op] ?? NOBODY;
  }

  private value(mark: Json): Json {
    if (mark === "$uid") return this.id;
    if (mark === "$person") return this.actor;
    if (mark === "$name") {
      const profile = this.profile();
      return (profile?.name ?? String(profile?.email ?? "").split("@")[0] ?? "") as Json;
    }
    return mark;
  }

  /** What is inserted: only the columns a person may set, and the rest filled in for them. */
  insert(table: string, input: Input): Input {
    const guard = GUARD[table];
    if (guard === undefined) throw rowRefused(table);
    const [allowed, , forced] = guard;
    const may = new Set(allowed.split(","));
    const bad = Object.keys(input).filter(
      (name) =>
        (input[name] ?? null) !== null &&
        !may.has(name) &&
        !Object.hasOwn(forced, name) &&
        !ALWAYS_SET.has(name),
    );
    if (bad.length > 0) throw refused(`not_yours_to_set: ${table}.${bad.sort().join(", ")}`);
    return {
      ...input,
      ...Object.fromEntries(Object.entries(forced).map(([name, mark]) => [name, this.value(mark)])),
    };
  }

  /** What an update changes: only the columns a person may change. */
  update(table: string, before: Row, input: Input): Input {
    const may = new Set((GUARD[table]?.[1] ?? "").split(","));
    const changes = (name: string): boolean =>
      input[name] !== undefined &&
      JSON.stringify(coerce(table, name, input[name])) !== JSON.stringify(before[name] ?? null);
    const bad = Object.keys(input).filter((name) => changes(name) && !may.has(name));
    if (bad.length > 0) throw refused(`not_yours_to_set: ${table}.${bad.sort().join(", ")}`);
    // `member_task_guard`: a task whose words or holder a colleague changed says so.
    const reworded = ["title", "description_md", "assignee_type", "assignee_id"].some(changes);
    return table === "tasks" && reworded ? { ...input, edited_by: this.id } : input;
  }

  /** The new or changed row must be one this person may leave behind. */
  check(op: "insert" | "update", table: string, row: Row, before?: Row): void {
    const rule = this.writes(table);
    const test = op === "insert" ? rule.insert : (rule.updated ?? rule.update);
    if (test === undefined || !test(row)) throw rowRefused(table);
    if (table === "tasks") this.checkTask(row, before);
  }

  /** `member_task_guard`: what depends on other rows. */
  private checkTask(row: Row, before?: Row): void {
    if (before !== undefined && this.agentHolds(before.id ?? null)) {
      throw refused("agent_holds_task: an agent is working on it or waiting for an answer");
    }
    const moved =
      before === undefined ||
      row.assignee_type !== before.assignee_type ||
      row.assignee_id !== before.assignee_id;
    if (moved && !this.mayHold(row)) throw refused("assignee_not_allowed");
    if (!moved && row.assignee_type === "ai") {
      throw refused("assignee_not_allowed: give the task to a person first");
    }
    const parent = row.parent_task_id ?? null;
    if (parent !== null && (before === undefined || parent !== before.parent_task_id)) {
      const above = this.task(parent);
      const fits =
        above !== undefined &&
        above.project_id === row.project_id &&
        above.deleted_at === null &&
        !this.agentHolds(parent);
      if (!fits || this.hangsBelow(parent, row.id ?? null)) throw refused("parent_not_allowed");
    }
  }

  /** Somebody who signs in must be able to open the task; handing work to an agent is the owner's. */
  private mayHold(task: Row): boolean {
    if (task.assignee_type === "unassigned" || task.assignee_type === "admin") {
      return task.assignee_id === null;
    }
    if (task.assignee_type !== "human") return false;
    const agent = this.index("agents", "id").get(task.assignee_id ?? null)?.[0];
    if (agent === undefined || agent.kind !== "human" || agent.active !== true) return false;
    const holder = agent.profile_id ?? null;
    if (holder === null) return true;
    if (this.index("profiles", "id").get(holder)?.[0]?.role === "admin") return true;
    const other =
      holder === this.id
        ? this
        : this.once(
            `other:${String(holder)}`,
            () => new PersonRules(String(holder), this.source, this.now, this.work),
          );
    return other.projects("work", "read").has(task.project_id ?? null);
  }

  /** Whether `id` is `from` or one of the tasks above it: under itself a task would vanish from every list. */
  private hangsBelow(from: Json, id: Json): boolean {
    const seen = new Set<Json>();
    for (let at: Json = from; at !== null && !seen.has(at);) {
      if (at === id) return true;
      seen.add(at);
      at = this.task(at)?.parent_task_id ?? null;
    }
    return false;
  }
}
