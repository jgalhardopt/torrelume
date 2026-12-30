/**
 * ADR-0027 A3 — which next steps are still open, and who has gone quiet. Pure: rows in,
 * answers out. Atlas's "ponto da situação" and the briefing's "Seguimentos" both use it, on top of
 * the per-person rule of `/contactos` (`openNextSteps`, A1), so a next step is open in the same
 * cases everywhere.
 */
import { z } from "zod";

import { langTag, timeZone } from "@/i18n/config";

import { foldText, openNextSteps } from "./directory";

/** A conversation as the next-step rule reads it. */
export interface StepRow {
  readonly id: string;
  readonly occurred_at: string;
  readonly next_step: string | null;
  readonly next_step_due: string | null;
  readonly project: { readonly id: string; readonly slug: string; readonly name: string } | null;
  /** The follow-up task's state: `null` without a task (or when it was deleted). */
  readonly follow_up_open: boolean | null;
  readonly follow_up_task_id: string | null;
  /** Who logged it: `owner`, `atlas` or `person:<id>`. */
  readonly created_by?: string;
  readonly people: readonly { readonly id: string; readonly name: string }[];
}

/**
 * The ids of the conversations whose next step is open for at least one of their people (A1:
 * with a task, while the task is; without one, while it is the newest conversation with that
 * person in that project). Conversations with nobody linked form one more group, where a later
 * conversation with nobody in the same project replaces the step.
 */
export function openStepIds(rows: readonly StepRow[]): Set<string> {
  const groups = new Map<string, StepRow[]>();
  for (const row of rows) {
    const keys = row.people.length === 0 ? [""] : row.people.map((person) => person.id);
    for (const key of keys) {
      const group = groups.get(key);
      if (group) group.push(row);
      else groups.set(key, [row]);
    }
  }
  const open = new Set<string>();
  for (const group of groups.values()) {
    const steps = openNextSteps(
      group.map((row) => ({
        id: row.id,
        occurred_at: row.occurred_at,
        next_step: row.next_step,
        next_step_due: row.next_step_due,
        project: row.project,
        follow_up_open: row.follow_up_open,
      })),
    );
    for (const step of steps) open.add(step.interaction_id);
  }
  return open;
}

/** One row per conversation id; people seen under several reads are merged. */
export function mergeStepRows(rows: readonly StepRow[]): StepRow[] {
  const byId = new Map<string, StepRow>();
  for (const row of rows) {
    const seen = byId.get(row.id);
    if (seen === undefined) {
      byId.set(row.id, row);
      continue;
    }
    const people = new Map(seen.people.map((person) => [person.id, person]));
    for (const person of row.people) {
      const known = people.get(person.id);
      if (known === undefined || known.name === "") people.set(person.id, person);
    }
    byId.set(row.id, { ...seen, people: [...people.values()] });
  }
  return [...byId.values()];
}

export const projectRefSchema = z.object({ id: z.string(), slug: z.string(), name: z.string() });
const personRefSchema = z.object({ id: z.string(), name: z.string() });

export const openStepSchema = z.object({
  interaction_id: z.string(),
  next_step: z.string(),
  /** `YYYY-MM-DD`, or null without a date. */
  due: z.string().nullable(),
  /** Due before today. */
  overdue: z.boolean(),
  occurred_at: z.string(),
  project: projectRefSchema.nullable(),
  people: z.array(personRefSchema),
  has_task: z.boolean(),
  /** Somebody other than the owner wrote it (ADR-0032 D7). */
  colleague_text: z.boolean(),
  follow_up_task_id: z.string().nullable(),
});
export type OpenStep = z.infer<typeof openStepSchema>;

/**
 * The open next steps among `rows`, soonest due first (overdue first, no date last). With
 * `onlyPerson`, the rule runs for that person alone, exactly as their page in `/contactos` does.
 */
export function openSteps(
  rows: readonly StepRow[],
  today: string,
  onlyPerson?: string,
): OpenStep[] {
  const merged = mergeStepRows(rows);
  const open = openStepIds(
    onlyPerson === undefined
      ? merged
      : merged.map((row) => ({
          ...row,
          people: row.people.filter((person) => person.id === onlyPerson),
        })),
  );
  return merged
    .filter((row) => open.has(row.id) && row.next_step !== null)
    .map((row) => ({
      interaction_id: row.id,
      next_step: row.next_step!,
      due: row.next_step_due,
      overdue: row.next_step_due !== null && row.next_step_due < today,
      occurred_at: row.occurred_at,
      project: row.project,
      people: [...row.people].sort((a, b) => a.name.localeCompare(b.name, langTag())),
      has_task: row.follow_up_open !== null,
      colleague_text: row.created_by?.startsWith("person:") ?? false,
      follow_up_task_id: row.follow_up_open === null ? null : row.follow_up_task_id,
    }))
    .sort((a, b) => {
      if (a.due !== b.due) {
        if (a.due === null) return 1;
        if (b.due === null) return -1;
        return a.due.localeCompare(b.due);
      }
      return Date.parse(b.occurred_at) - Date.parse(a.occurred_at);
    });
}

/* -------------------------------------------------------------------------- */
/* Briefing: "Seguimentos"                                                     */
/* -------------------------------------------------------------------------- */

/** A client on an active project with no conversation for this many days is listed. */
export const QUIET_DAYS = 14;
/** The briefing is read aloud: past these, only the totals. */
export const SEGUIMENTOS_STEPS_MAX = 20;
export const SEGUIMENTOS_QUIET_MAX = 10;

/** The client role in every language of the app: a role is stored as it was typed or suggested. */
const CLIENT_ROLES: ReadonlySet<string> = new Set(["client", "cliente"]);

/** Who a client is (role is free text, ADR-0027 D3 as amended): the client role, or the principal. */
export function isClientLink(link: {
  readonly role: string;
  readonly is_primary: boolean;
}): boolean {
  return link.is_primary || CLIENT_ROLES.has(foldText(link.role.trim()));
}

export interface SeguimentosProject {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly status: string;
  readonly phase: string;
  readonly archived_at: string | null;
}

/**
 * Active: on the board (`status = 'active'`, not archived) and not parked (`phase <> 'paused'`).
 * The phase list has no "closed" value; archiving is how a project ends.
 */
export function isActiveProject(project: SeguimentosProject): boolean {
  return project.status === "active" && project.archived_at === null && project.phase !== "paused";
}

export interface ClientLink {
  readonly project: SeguimentosProject;
  readonly contact: {
    readonly id: string;
    readonly name: string;
    readonly archived_at: string | null;
  };
  readonly role: string;
  readonly is_primary: boolean;
  /** When the person was added to the project (`project_contacts.created_at`). */
  readonly linked_at: string;
}

export interface ContactProjectTouch {
  readonly contact_id: string;
  readonly project_id: string | null;
  readonly occurred_at: string;
}

export const quietClientSchema = z.object({
  contact: personRefSchema,
  project: projectRefSchema,
  role: z.string(),
  /** Newest conversation with this person in this project; null = never. */
  last_contact_at: z.string().nullable(),
  /** Days since that conversation, or since they joined the project when there was none. */
  days: z.number().int(),
});
export type QuietClient = z.infer<typeof quietClientSchema>;

export const seguimentosSectionSchema = z.object({
  date: z.string(),
  /** The zone `date` is in: the instance's. */
  timezone: z.string(),
  quiet_days: z.number().int(),
  /** Open next steps due today or before, overdue first. */
  next_steps: z.array(openStepSchema),
  next_steps_total: z.number().int(),
  /** Clients on active projects with no conversation for `quiet_days`, longest silence first. */
  quiet_clients: z.array(quietClientSchema),
  quiet_clients_total: z.number().int(),
});
export type SeguimentosSection = z.infer<typeof seguimentosSectionSchema>;

export interface SeguimentosInput {
  readonly now: Date;
  /** The owner's day, `YYYY-MM-DD` in the instance's zone. */
  readonly today: string;
  /** Conversations with a next step due on or before `today`. */
  readonly due: readonly StepRow[];
  /** Every conversation of the people in `due` (and of their projects), for the newest-wins rule. */
  readonly history: readonly StepRow[];
  readonly clients: readonly ClientLink[];
  /** Every conversation link of the clients' people. */
  readonly touches: readonly ContactProjectTouch[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function buildSeguimentos(input: SeguimentosInput): SeguimentosSection {
  const dueIds = new Set(input.due.map((row) => row.id));
  const steps = openSteps([...input.due, ...input.history], input.today).filter(
    (step) => dueIds.has(step.interaction_id) && step.due !== null && step.due <= input.today,
  );

  const last = new Map<string, string>();
  for (const touch of input.touches) {
    if (touch.project_id === null) continue;
    const key = `${touch.contact_id}|${touch.project_id}`;
    const seen = last.get(key);
    if (seen === undefined || Date.parse(touch.occurred_at) > Date.parse(seen)) {
      last.set(key, touch.occurred_at);
    }
  }
  const nowMs = input.now.getTime();
  const quiet = input.clients
    .filter((link) => link.contact.archived_at === null && isActiveProject(link.project))
    .filter(isClientLink)
    .map((link) => {
      const lastAt = last.get(`${link.contact.id}|${link.project.id}`) ?? null;
      const since = Date.parse(lastAt ?? link.linked_at);
      return {
        since,
        row: {
          contact: { id: link.contact.id, name: link.contact.name },
          project: { id: link.project.id, slug: link.project.slug, name: link.project.name },
          role: link.role,
          last_contact_at: lastAt,
          days: Math.floor((nowMs - since) / DAY_MS),
        },
      };
    })
    .filter((entry) => entry.row.days >= QUIET_DAYS)
    .sort(
      (a, b) =>
        a.since - b.since || a.row.contact.name.localeCompare(b.row.contact.name, langTag()),
    )
    .map((entry) => entry.row);

  return {
    date: input.today,
    timezone: timeZone(),
    quiet_days: QUIET_DAYS,
    next_steps: steps.slice(0, SEGUIMENTOS_STEPS_MAX),
    next_steps_total: steps.length,
    quiet_clients: quiet.slice(0, SEGUIMENTOS_QUIET_MAX),
    quiet_clients_total: quiet.length,
  };
}
