/**
 * An in-memory `AgentCrmStore` for the route and briefing tests. It keeps the rows the
 * routes wrote (`interactions`, `tasks`, `events`) in the arrays it was given, so a test reads back
 * exactly what Atlas would have stored, column by column.
 */
import { CLOSED_TASK_STATUSES, lastContactByContact } from "@/lib/crm/directory";
import { nameKey, phoneKey } from "@/lib/crm/import";
import type { ClientLink, ContactProjectTouch, StepRow } from "@/lib/crm/seguimentos";

import type {
  AgentCrmStore,
  CrmAuditEntry,
  CrmContact,
  CrmContactProject,
  CrmDuplicate,
  CrmFollowUpTaskInsert,
  CrmInteraction,
  CrmInteractionInsert,
  CrmOrganizationRef,
} from "./crm-store";

export interface MemoryContact {
  id: string;
  name: string;
  job_title?: string | null;
  organization?: { id: string; name: string } | null;
  emails?: string[];
  phones?: string[];
  tags?: string[];
  archived_at?: string | null;
  /** Only when the write touches the notes. */
  notes_md?: string | null;
  created_by?: string;
}

/** An organisation a contact can be linked to or Atlas can create by name. */
export interface MemoryOrganization {
  id: string;
  name: string;
  archived_at?: string | null;
  created_by?: string;
}

export interface MemoryProject {
  id: string;
  slug: string;
  name: string;
  status: string;
  phase: string;
  archived_at: string | null;
}

export interface MemoryProjectContact {
  project_id: string;
  contact_id: string;
  role: string;
  is_primary: boolean;
  created_at: string;
}

/** A stored conversation: every column the routes read, plus `summary_md` so tests can see it stays null. */
export interface MemoryInteraction {
  id: string;
  kind: string;
  direction: string | null;
  occurred_at: string;
  duration_min: number | null;
  outcome: string | null;
  subject: string | null;
  summary_md: string | null;
  ai_summary_md: string | null;
  next_step: string | null;
  next_step_due: string | null;
  project_id: string | null;
  follow_up_task_id: string | null;
  source: string;
  created_by: string;
  contact_ids: string[];
}

export interface MemoryTask {
  id: string;
  status: string;
  deleted_at: string | null;
  insert?: CrmFollowUpTaskInsert;
}

export interface MemoryCrmData {
  contacts: MemoryContact[];
  projects: MemoryProject[];
  projectContacts: MemoryProjectContact[];
  interactions: MemoryInteraction[];
  tasks: MemoryTask[];
  /** `created` events written with the follow-up tasks. */
  events: { task_id: string; type: string; actor: string; payload: Record<string, unknown> }[];
  organizations: MemoryOrganization[];
  /** The `append_audit` rows the contact writes asked for. */
  audits: CrmAuditEntry[];
}

export interface MemoryCrmOptions {
  /** Make the people link fail, to prove the conversation is removed again. */
  failLinks?: boolean;
  /** Make every read throw (the briefing degrades to `seguimentos: null`). */
  failReads?: boolean;
  /** Make the audit write throw (the route answers 500). */
  failAudit?: boolean;
  /**
   * An address is taken by this contact between the route's check and the write
   * (the race the primary key settles): the next insert/update holding it is refused.
   */
  takeEmailMidWrite?: { email: string; contact_id: string };
}

export function emptyCrmData(): MemoryCrmData {
  return {
    contacts: [],
    projects: [],
    projectContacts: [],
    interactions: [],
    tasks: [],
    events: [],
    organizations: [],
    audits: [],
  };
}

export function createMemoryCrmStore(
  data: MemoryCrmData,
  options: MemoryCrmOptions = {},
): AgentCrmStore {
  let seq = 0;
  const nextId = (prefix: string) =>
    `${prefix}${String(++seq).padStart(4, "0")}-0000-4000-8000-000000000000`.slice(0, 36);

  const read = () => {
    if (options.failReads) throw new Error("memory crm store: read failed");
  };
  const project = (id: string | null) => {
    const found = id === null ? undefined : data.projects.find((p) => p.id === id);
    return found === undefined ? null : { id: found.id, slug: found.slug, name: found.name };
  };
  const contactName = (id: string) => data.contacts.find((c) => c.id === id)?.name ?? "";
  const taskOpen = (id: string | null): boolean | null => {
    const task = id === null ? undefined : data.tasks.find((t) => t.id === id);
    return task === undefined
      ? null
      : task.deleted_at === null && !CLOSED_TASK_STATUSES.has(task.status);
  };

  const toStep = (row: MemoryInteraction): StepRow => {
    const open = taskOpen(row.follow_up_task_id);
    return {
      id: row.id,
      occurred_at: row.occurred_at,
      next_step: row.next_step,
      next_step_due: row.next_step_due,
      project: project(row.project_id),
      follow_up_open: open,
      follow_up_task_id: open === null ? null : row.follow_up_task_id,
      people: row.contact_ids
        .map((id) => ({ id, name: contactName(id) }))
        .sort((a, b) => a.name.localeCompare(b.name, "pt")),
    };
  };
  const toInteraction = (row: MemoryInteraction): CrmInteraction => ({
    ...toStep(row),
    kind: row.kind,
    direction: row.direction,
    duration_min: row.duration_min,
    outcome: row.outcome,
    subject: row.subject,
    summary_md: row.summary_md,
    ai_summary_md: row.ai_summary_md,
    source: row.source,
    created_by: row.created_by,
  });
  const newestFirst = (a: MemoryInteraction, b: MemoryInteraction) =>
    Date.parse(b.occurred_at) - Date.parse(a.occurred_at);

  const toContact = (row: MemoryContact): CrmContact => {
    const projects: CrmContactProject[] = data.projectContacts
      .filter((link) => link.contact_id === row.id)
      .flatMap((link) => {
        const p = data.projects.find((candidate) => candidate.id === link.project_id);
        return p === undefined
          ? []
          : [
              {
                id: p.id,
                slug: p.slug,
                name: p.name,
                status: p.status,
                role: link.role,
                is_primary: link.is_primary,
              },
            ];
      })
      .sort((a, b) => a.name.localeCompare(b.name, "pt"));
    const last = lastContactByContact(
      data.interactions
        .filter((talk) => talk.contact_ids.includes(row.id))
        .map((talk) => ({ contact_id: row.id, occurred_at: talk.occurred_at })),
    );
    return {
      id: row.id,
      name: row.name,
      job_title: row.job_title ?? null,
      organization: row.organization ?? null,
      emails: row.emails ?? [],
      phones: row.phones ?? [],
      tags: row.tags ?? [],
      projects,
      last_contact_at: last.get(row.id) ?? null,
      archived: (row.archived_at ?? null) !== null,
      created_by: row.created_by ?? "owner",
    };
  };

  const orgRef = (row: MemoryOrganization): CrmOrganizationRef => ({
    id: row.id,
    name: row.name,
    archived: (row.archived_at ?? null) !== null,
  });
  const orgOf = (id: string | null) => {
    if (id === null) return null;
    const found = data.organizations.find((org) => org.id === id);
    return found === undefined ? { id, name: "" } : { id: found.id, name: found.name };
  };
  /** The race the primary key settles: someone takes the address just before the write. */
  const raceFor = (emails: readonly string[]): boolean => {
    const race = options.takeEmailMidWrite;
    if (race === undefined || !emails.includes(race.email)) return false;
    const owner = data.contacts.find((c) => c.id === race.contact_id);
    if (owner !== undefined && !(owner.emails ?? []).includes(race.email)) {
      owner.emails = [...(owner.emails ?? []), race.email];
    }
    return true;
  };

  return {
    async listContacts(limit) {
      read();
      return data.contacts
        .filter((row) => (row.archived_at ?? null) === null)
        .sort((a, b) => a.name.localeCompare(b.name, "pt"))
        .slice(0, limit)
        .map(toContact);
    },
    async getContact(id) {
      read();
      const row = data.contacts.find((c) => c.id === id);
      return row === undefined ? null : toContact(row);
    },
    async existingContactIds(ids) {
      read();
      return ids.filter((id) => data.contacts.some((c) => c.id === id));
    },
    async projectPeople(projectId) {
      read();
      const p = data.projects.find((candidate) => candidate.id === projectId);
      if (p === undefined) return [];
      return data.projectContacts
        .filter((link) => link.project_id === projectId)
        .map((link) => ({
          id: p.id,
          slug: p.slug,
          name: p.name,
          status: p.status,
          role: link.role,
          is_primary: link.is_primary,
          contact_id: link.contact_id,
          contact_name: contactName(link.contact_id),
        }))
        .sort(
          (a, b) =>
            Number(b.is_primary) - Number(a.is_primary) ||
            a.contact_name.localeCompare(b.contact_name, "pt"),
        );
    },
    async interactionsForContact(contactId, limit) {
      read();
      return data.interactions
        .filter((row) => row.contact_ids.includes(contactId))
        .sort(newestFirst)
        .slice(0, limit)
        .map(toInteraction);
    },
    async interactionsForProject(projectId, limit) {
      read();
      return data.interactions
        .filter((row) => row.project_id === projectId)
        .sort(newestFirst)
        .slice(0, limit)
        .map(toInteraction);
    },
    async getInteraction(id) {
      read();
      const row = data.interactions.find((candidate) => candidate.id === id);
      return row === undefined ? null : toInteraction(row);
    },
    async insertInteraction(row: CrmInteractionInsert, contactIds) {
      const stored: MemoryInteraction = {
        id: nextId("aaaa"),
        ...row,
        summary_md: null,
        follow_up_task_id: null,
        contact_ids: [...contactIds],
      };
      if (options.failLinks) throw new Error("memory crm store: link failed");
      data.interactions.push(stored);
      return toInteraction(stored);
    },
    async createFollowUpTask(input) {
      const id = nextId("bbbb");
      data.tasks.push({ id, status: "todo", deleted_at: null, insert: input });
      data.events.push({
        task_id: id,
        type: "created",
        actor: input.source,
        payload: { via: "agent.interactions.follow_up", interaction_id: input.interaction_id },
      });
      return id;
    },
    async linkFollowUpTask(interactionId, taskId) {
      const row = data.interactions.find((candidate) => candidate.id === interactionId);
      if (row === undefined || row.follow_up_task_id !== null) return false;
      row.follow_up_task_id = taskId;
      return true;
    },
    async dueSteps(today) {
      read();
      return data.interactions
        .filter(
          (row) =>
            row.next_step !== null && row.next_step_due !== null && row.next_step_due <= today,
        )
        .map(toStep);
    },
    async historyForContacts(contactIds) {
      read();
      const wanted = new Set(contactIds);
      const rows: StepRow[] = [];
      const touches: ContactProjectTouch[] = [];
      for (const talk of data.interactions) {
        for (const id of talk.contact_ids) {
          if (!wanted.has(id)) continue;
          touches.push({
            contact_id: id,
            project_id: talk.project_id,
            occurred_at: talk.occurred_at,
          });
          rows.push({ ...toStep(talk), people: [{ id, name: "" }] });
        }
      }
      return { rows, touches };
    },
    async clientLinks() {
      read();
      return data.projectContacts.flatMap((link): ClientLink[] => {
        const p = data.projects.find((candidate) => candidate.id === link.project_id);
        const c = data.contacts.find((candidate) => candidate.id === link.contact_id);
        if (p === undefined || c === undefined) return [];
        return [
          {
            project: { ...p },
            contact: { id: c.id, name: c.name, archived_at: c.archived_at ?? null },
            role: link.role,
            is_primary: link.is_primary,
            linked_at: link.created_at,
          },
        ];
      });
    },

    async contactForWrite(id) {
      read();
      const row = data.contacts.find((c) => c.id === id);
      if (row === undefined) return null;
      return {
        id: row.id,
        name: row.name,
        job_title: row.job_title ?? null,
        organization_id: row.organization?.id ?? null,
        emails: [...(row.emails ?? [])],
        phones: [...(row.phones ?? [])],
        notes_md: row.notes_md ?? null,
        archived: (row.archived_at ?? null) !== null,
        created_by: row.created_by ?? "owner",
      };
    },
    async findDuplicates(emails, phoneKeys) {
      read();
      const found: CrmDuplicate[] = [];
      const keys = new Set(phoneKeys);
      for (const c of data.contacts) {
        if ((c.emails ?? []).some((email) => emails.includes(email))) {
          found.push({
            contact_id: c.id,
            name: c.name,
            match: "email",
            archived: (c.archived_at ?? null) !== null,
          });
        }
      }
      for (const c of data.contacts) {
        if ((c.phones ?? []).some((phone) => keys.has(phoneKey(phone)))) {
          found.push({
            contact_id: c.id,
            name: c.name,
            match: "phone",
            archived: (c.archived_at ?? null) !== null,
          });
        }
      }
      return found;
    },
    async emailOwners(emails) {
      read();
      return data.contacts.flatMap((c) =>
        (c.emails ?? [])
          .filter((email) => emails.includes(email))
          .map((email) => ({ email, contact_id: c.id })),
      );
    },
    async findOrganization(id) {
      read();
      const row = data.organizations.find((org) => org.id === id);
      return row === undefined ? null : orgRef(row);
    },
    async findOrganizationByName(name) {
      read();
      const row = data.organizations.find((org) => nameKey(org.name) === nameKey(name));
      return row === undefined ? null : orgRef(row);
    },
    async createOrganization(name) {
      const row: MemoryOrganization = { id: nextId("eeee"), name, created_by: "atlas" };
      data.organizations.push(row);
      return { ...orgRef(row), created: true };
    },
    async insertContact(row, emails) {
      if (data.contacts.some((c) => c.id === row.id)) return { ok: false, reason: "id_exists" };
      if (raceFor(emails)) return { ok: false, reason: "email_taken" };
      data.contacts.push({
        id: row.id,
        name: row.name,
        job_title: row.job_title,
        organization: orgOf(row.organization_id),
        emails: [...emails],
        phones: [...row.phones],
        notes_md: row.notes_md,
        created_by: row.created_by,
        archived_at: null,
      });
      return { ok: true };
    },
    async updateContact(id, patch) {
      const row = data.contacts.find((c) => c.id === id);
      if (row === undefined) return { ok: false, reason: "not_found" };
      if (patch.emails !== undefined) {
        const added = patch.emails.filter((email) => !(row.emails ?? []).includes(email));
        if (raceFor(added)) return { ok: false, reason: "email_taken" };
      }
      if (patch.name !== undefined) row.name = patch.name;
      if (patch.job_title !== undefined) row.job_title = patch.job_title;
      if (patch.organization_id !== undefined) row.organization = orgOf(patch.organization_id);
      if (patch.phones !== undefined) row.phones = [...patch.phones];
      if (patch.notes_md !== undefined) row.notes_md = patch.notes_md;
      if (patch.emails !== undefined) row.emails = [...patch.emails];
      return { ok: true };
    },
    async audit(entry) {
      if (options.failAudit) throw new Error("memory crm store: audit failed");
      data.audits.push(entry);
    },
  };
}
