import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database, Json } from "@/lib/db/types";
import {
  emailOwners,
  EMAIL_TAKEN,
  insertContactWithEmails,
  replaceContactEmails,
} from "@/lib/crm/action-kit";
import { CLOSED_TASK_STATUSES, lastContactByContact } from "@/lib/crm/directory";
import { nameKey, phoneKey } from "@/lib/crm/import";
import type { ClientLink, ContactProjectTouch, StepRow } from "@/lib/crm/seguimentos";
import { createSupabaseIngestRepository } from "@/lib/ingest/supabase-repository";

import type {
  AgentCrmStore,
  CrmContact,
  CrmContactForWrite,
  CrmContactProject,
  CrmDuplicate,
  CrmInteraction,
  CrmOrganizationRef,
  CrmProjectRef,
} from "./crm-store";

/**
 * `AgentCrmStore` over PostgREST with the service-role client the Agent API already
 * builds (RLS bypassed; the route checked the key's scope first, ADR-0027 D1). The embeds are the
 * ones `/contactos` reads (`src/actions/contacts.ts`), so Atlas and the owner see the same rows.
 * Errors carry the operation name only; the route turns them into a fixed 500.
 */

type Client = SupabaseClient<Database>;

const CONTACT_COLUMNS =
  "id, name, job_title, phones, tags, archived_at, created_by, organizations(id, name), contact_emails(email, is_primary), project_contacts(role, is_primary, projects(id, slug, name, status)), interaction_contacts(interactions(occurred_at))";

const INTERACTION_COLUMNS =
  "id, kind, direction, occurred_at, duration_min, outcome, subject, summary_md, ai_summary_md, next_step, next_step_due, follow_up_task_id, source, created_by, projects(id, slug, name), tasks(status, deleted_at), interaction_contacts(contacts(id, name))";

const STEP_COLUMNS =
  "id, occurred_at, next_step, next_step_due, follow_up_task_id, created_by, projects(id, slug, name), tasks(status, deleted_at), interaction_contacts(contacts(id, name))";

/** `.in()` goes into the URL: keep each list well under any proxy's limit. */
const IN_CHUNK = 100;

class CrmStoreError extends Error {
  constructor(
    operation: string,
    readonly code?: string,
  ) {
    super(`crm store: ${operation} failed`);
  }
}

function check<T>(
  operation: string,
  result: { data: T; error: { message: string; code?: string } | null },
): T {
  if (result.error) throw new CrmStoreError(operation, result.error.code);
  return result.data;
}

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += IN_CHUNK) out.push(items.slice(i, i + IN_CHUNK));
  return out;
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, "pt");

function orgRef(row: { id: string; name: string; archived_at: string | null }): CrmOrganizationRef {
  return { id: row.id, name: row.name, archived: row.archived_at !== null };
}

function followUpOpen(task: { status: string; deleted_at: string | null } | null): boolean | null {
  return task === null ? null : task.deleted_at === null && !CLOSED_TASK_STATUSES.has(task.status);
}

interface ContactRowShape {
  id: string;
  name: string;
  job_title: string | null;
  phones: string[];
  tags: string[];
  archived_at: string | null;
  created_by: string;
  organizations: { id: string; name: string } | null;
  contact_emails: { email: string; is_primary: boolean }[] | null;
  project_contacts:
    | {
        role: string;
        is_primary: boolean;
        projects: { id: string; slug: string; name: string; status: string } | null;
      }[]
    | null;
  interaction_contacts: { interactions: { occurred_at: string } | null }[] | null;
}

function toContact(row: ContactRowShape): CrmContact {
  const last = lastContactByContact(
    (row.interaction_contacts ?? []).map((link) => ({
      contact_id: row.id,
      occurred_at: link.interactions?.occurred_at ?? null,
    })),
  );
  const emails = [...(row.contact_emails ?? [])].sort(
    (a, b) => Number(b.is_primary) - Number(a.is_primary) || a.email.localeCompare(b.email),
  );
  const projects: CrmContactProject[] = (row.project_contacts ?? [])
    .filter((link) => link.projects !== null)
    .map((link) => ({ ...link.projects!, role: link.role, is_primary: link.is_primary }))
    .sort(byName);
  return {
    id: row.id,
    name: row.name,
    job_title: row.job_title,
    organization: row.organizations === null ? null : { ...row.organizations },
    emails: emails.map((entry) => entry.email),
    phones: row.phones,
    tags: row.tags,
    projects,
    last_contact_at: last.get(row.id) ?? null,
    archived: row.archived_at !== null,
    created_by: row.created_by,
  };
}

/** How many people with a phone the create's duplicate check reads (one operator's book). */
const PHONE_SCAN_LIMIT = 5000;

interface StepRowShape {
  id: string;
  occurred_at: string;
  next_step: string | null;
  next_step_due: string | null;
  follow_up_task_id: string | null;
  created_by: string;
  projects: CrmProjectRef | null;
  tasks: { status: string; deleted_at: string | null } | null;
  interaction_contacts: { contacts: { id: string; name: string } | null }[] | null;
}

function toStepRow(row: StepRowShape): StepRow {
  return {
    id: row.id,
    occurred_at: row.occurred_at,
    next_step: row.next_step,
    next_step_due: row.next_step_due,
    created_by: row.created_by,
    project: row.projects === null ? null : { ...row.projects },
    follow_up_open: followUpOpen(row.tasks),
    follow_up_task_id: row.follow_up_task_id,
    people: (row.interaction_contacts ?? [])
      .map((link) => link.contacts)
      .filter((contact): contact is { id: string; name: string } => contact !== null)
      .sort(byName),
  };
}

interface InteractionRowShape extends StepRowShape {
  kind: string;
  direction: string | null;
  duration_min: number | null;
  outcome: string | null;
  subject: string | null;
  summary_md: string | null;
  ai_summary_md: string | null;
  source: string;
  created_by: string;
}

function toInteraction(row: InteractionRowShape): CrmInteraction {
  return {
    ...toStepRow(row),
    kind: row.kind,
    direction: row.direction,
    duration_min: row.duration_min,
    outcome: row.outcome,
    subject: row.subject,
    summary_md: row.summary_md,
    ai_summary_md: row.ai_summary_md,
    source: row.source,
    created_by: row.created_by,
  };
}

export function createSupabaseCrmStore(client: Client): AgentCrmStore {
  const ingest = createSupabaseIngestRepository(client);

  async function interactionsByIds(ids: readonly string[]): Promise<CrmInteraction[]> {
    const rows: CrmInteraction[] = [];
    for (const part of chunks(ids)) {
      const data = check(
        "interactions.by_id",
        await client.from("interactions").select(INTERACTION_COLUMNS).in("id", part),
      );
      rows.push(...((data ?? []) as unknown as InteractionRowShape[]).map(toInteraction));
    }
    return rows.sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at));
  }

  async function getInteraction(id: string): Promise<CrmInteraction | null> {
    const data = check(
      "interactions.get",
      await client.from("interactions").select(INTERACTION_COLUMNS).eq("id", id).maybeSingle(),
    );
    return data === null ? null : toInteraction(data as unknown as InteractionRowShape);
  }

  /** By `nameKey` (accents, case and punctuation ignored), as the import matches (A4). */
  async function organizationByName(name: string): Promise<CrmOrganizationRef | null> {
    const key = nameKey(name);
    const data = check(
      "organizations.by_name",
      await client.from("organizations").select("id, name, archived_at").order("created_at"),
    );
    const found = (data ?? []).find((row) => nameKey(row.name) === key);
    return found === undefined ? null : orgRef(found);
  }

  return {
    async listContacts(limit) {
      const data = check(
        "contacts.list",
        await client
          .from("contacts")
          .select(CONTACT_COLUMNS)
          .is("archived_at", null)
          .order("name")
          .limit(limit),
      );
      return ((data ?? []) as unknown as ContactRowShape[]).map(toContact);
    },

    async getContact(id) {
      const data = check(
        "contacts.get",
        await client.from("contacts").select(CONTACT_COLUMNS).eq("id", id).maybeSingle(),
      );
      return data === null ? null : toContact(data as unknown as ContactRowShape);
    },

    async existingContactIds(ids) {
      const found: string[] = [];
      for (const part of chunks(ids)) {
        const data = check(
          "contacts.exist",
          await client.from("contacts").select("id").in("id", part),
        );
        found.push(...(data ?? []).map((row) => row.id));
      }
      return found;
    },

    async projectPeople(projectId) {
      const data = check(
        "project_contacts.list",
        await client
          .from("project_contacts")
          .select("role, is_primary, contacts(id, name), projects(id, slug, name, status)")
          .eq("project_id", projectId),
      );
      return (data ?? [])
        .filter((row) => row.contacts !== null && row.projects !== null)
        .map((row) => ({
          ...row.projects!,
          role: row.role,
          is_primary: row.is_primary,
          contact_id: row.contacts!.id,
          contact_name: row.contacts!.name,
        }))
        .sort(
          (a, b) =>
            Number(b.is_primary) - Number(a.is_primary) ||
            a.contact_name.localeCompare(b.contact_name, "pt"),
        );
    },

    async interactionsForContact(contactId, limit) {
      // Two reads, as the person page does: filtering the participant embed itself would leave
      // only this person on each conversation.
      const links = check(
        "interaction_contacts.by_contact",
        await client
          .from("interaction_contacts")
          .select("interaction_id, interactions(occurred_at)")
          .eq("contact_id", contactId)
          .limit(5000),
      );
      const ids = (links ?? [])
        .map((row) => ({ id: row.interaction_id, at: row.interactions?.occurred_at ?? "" }))
        .sort((a, b) => Date.parse(b.at || "0") - Date.parse(a.at || "0"))
        .slice(0, limit)
        .map((row) => row.id);
      return ids.length === 0 ? [] : interactionsByIds(ids);
    },

    async interactionsForProject(projectId, limit) {
      const data = check(
        "interactions.by_project",
        await client
          .from("interactions")
          .select(INTERACTION_COLUMNS)
          .eq("project_id", projectId)
          .order("occurred_at", { ascending: false })
          .limit(limit),
      );
      return ((data ?? []) as unknown as InteractionRowShape[]).map(toInteraction);
    },

    getInteraction,

    async insertInteraction(row, contactIds) {
      const inserted = check(
        "interactions.insert",
        await client.from("interactions").insert(row).select("id").single(),
      );
      if (inserted === null) throw new CrmStoreError("interactions.insert");
      const id = inserted.id;
      const linked = await client
        .from("interaction_contacts")
        .insert(contactIds.map((contact_id) => ({ interaction_id: id, contact_id })));
      if (linked.error) {
        await client.from("interactions").delete().eq("id", id);
        throw new CrmStoreError("interaction_contacts.insert", linked.error.code);
      }
      const saved = await getInteraction(id);
      if (saved === null) throw new CrmStoreError("interactions.reread");
      return saved;
    },

    async createFollowUpTask(input) {
      // The ingest path (`task.create`): the row, then its `created` event. `origin = 'atlas'`
      // because Atlas created it, not a webhook (docs/01 §3 task_origin).
      const task = await ingest.insertTask({
        project_id: input.project_id,
        title: input.title,
        description_md: input.description_md,
        status: "todo",
        priority: input.priority,
        is_ai_blocker: false,
        assignee_type: "unassigned",
        origin: "atlas",
        source: input.source,
        deadline_at: input.deadline_at,
        metadata: { interaction_id: input.interaction_id },
        edited_by: input.edited_by,
      });
      await ingest.insertEvent({
        task_id: task.id,
        type: "created",
        actor: input.source,
        payload: { via: "agent.interactions.follow_up", interaction_id: input.interaction_id },
      });
      return task.id;
    },

    async linkFollowUpTask(interactionId, taskId) {
      const data = check(
        "interactions.link_task",
        await client
          .from("interactions")
          .update({ follow_up_task_id: taskId })
          .eq("id", interactionId)
          .is("follow_up_task_id", null)
          .select("id"),
      );
      return (data ?? []).length > 0;
    },

    async dueSteps(today) {
      const data = check(
        "interactions.due",
        await client
          .from("interactions")
          .select(STEP_COLUMNS)
          .not("next_step", "is", null)
          .lte("next_step_due", today)
          .order("next_step_due", { ascending: true })
          .limit(200),
      );
      return ((data ?? []) as unknown as StepRowShape[]).map(toStepRow);
    },

    async historyForContacts(contactIds) {
      const rows: StepRow[] = [];
      const touches: ContactProjectTouch[] = [];
      // From the people's side, as `/contactos` reads it: the row cap then counts people (≤ 100
      // per request), and each person's conversations come whole in the embed, so a busy client
      // can never be cut short and look quiet.
      for (const part of chunks([...new Set(contactIds)])) {
        const data = check(
          "contacts.history",
          await client
            .from("contacts")
            .select(
              "id, name, interaction_contacts(interactions(id, occurred_at, next_step, next_step_due, follow_up_task_id, created_by, projects(id, slug, name), tasks(status, deleted_at)))",
            )
            .in("id", part),
        );
        for (const person of (data ?? []) as unknown as {
          id: string;
          name: string;
          interaction_contacts:
            { interactions: Omit<StepRowShape, "interaction_contacts"> | null }[] | null;
        }[]) {
          for (const link of person.interaction_contacts ?? []) {
            const talk = link.interactions;
            if (talk === null) continue;
            touches.push({
              contact_id: person.id,
              project_id: talk.projects?.id ?? null,
              occurred_at: talk.occurred_at,
            });
            rows.push({
              ...toStepRow({ ...talk, interaction_contacts: [] }),
              people: [{ id: person.id, name: person.name }],
            });
          }
        }
      }
      return { rows, touches };
    },

    async clientLinks() {
      const data = check(
        "project_contacts.clients",
        await client
          .from("project_contacts")
          .select(
            "role, is_primary, created_at, contacts(id, name, archived_at), projects(id, slug, name, status, phase, archived_at)",
          )
          .limit(5000),
      );
      const links: ClientLink[] = [];
      for (const row of data ?? []) {
        if (row.contacts === null || row.projects === null) continue;
        links.push({
          project: { ...row.projects, phase: String(row.projects.phase) },
          contact: { ...row.contacts },
          role: row.role,
          is_primary: row.is_primary,
          linked_at: row.created_at,
        });
      }
      return links;
    },

    /* Atlas creates and edits people (scope contacts:write) */

    async contactForWrite(id) {
      const data = check(
        "contacts.for_write",
        await client
          .from("contacts")
          .select(
            "id, name, job_title, organization_id, phones, notes_md, archived_at, created_by, contact_emails(email, is_primary)",
          )
          .eq("id", id)
          .maybeSingle(),
      );
      if (data === null) return null;
      const emails = [...(data.contact_emails ?? [])].sort(
        (a, b) => Number(b.is_primary) - Number(a.is_primary) || a.email.localeCompare(b.email),
      );
      const row: CrmContactForWrite = {
        id: data.id,
        name: data.name,
        job_title: data.job_title,
        organization_id: data.organization_id,
        emails: emails.map((entry) => entry.email),
        phones: data.phones,
        notes_md: data.notes_md,
        archived: data.archived_at !== null,
        created_by: data.created_by,
      };
      return row;
    },

    async findDuplicates(emails, phoneKeys) {
      const found: CrmDuplicate[] = [];
      for (const part of chunks(emails)) {
        const data = check(
          "contact_emails.duplicates",
          await client
            .from("contact_emails")
            .select("contact_id, contacts(name, archived_at)")
            .in("email", part),
        );
        for (const row of data ?? []) {
          found.push({
            contact_id: row.contact_id,
            name: row.contacts?.name ?? "",
            match: "email",
            archived: (row.contacts?.archived_at ?? null) !== null,
          });
        }
      }
      if (phoneKeys.length > 0) {
        // Phones are not unique (a switchboard), so there is no index to ask: read the people who
        // have one, archived included, and compare digits as the import does.
        const wanted = new Set(phoneKeys);
        const data = check(
          "contacts.phone_duplicates",
          await client
            .from("contacts")
            .select("id, name, phones, archived_at")
            .not("phones", "eq", "{}")
            .order("created_at")
            .limit(PHONE_SCAN_LIMIT),
        );
        for (const row of data ?? []) {
          if (row.phones.some((phone) => wanted.has(phoneKey(phone)))) {
            found.push({
              contact_id: row.id,
              name: row.name,
              match: "phone",
              archived: row.archived_at !== null,
            });
          }
        }
      }
      return found;
    },

    async emailOwners(emails) {
      const read = await emailOwners(client, emails);
      if (read.error !== null) throw new CrmStoreError("contact_emails.owners", read.error.code);
      return read.owners.map((owner) => ({ email: owner.email, contact_id: owner.contact_id }));
    },

    async findOrganization(id) {
      const data = check(
        "organizations.get",
        await client
          .from("organizations")
          .select("id, name, archived_at")
          .eq("id", id)
          .maybeSingle(),
      );
      return data === null ? null : orgRef(data);
    },

    findOrganizationByName: organizationByName,

    async createOrganization(name) {
      const inserted = await client
        .from("organizations")
        .insert({ name, kind: "client", created_by: "atlas" })
        .select("id, name, archived_at")
        .maybeSingle();
      if (inserted.error === null && inserted.data !== null) {
        return { ...orgRef(inserted.data), created: true };
      }
      // 23505: the name index (lower(btrim(name))) — someone created it meanwhile: use theirs.
      if (inserted.error?.code === "23505") {
        const again = await organizationByName(name);
        if (again !== null) return { ...again, created: false };
      }
      throw new CrmStoreError("organizations.insert", inserted.error?.code);
    },

    async insertContact(row, emails) {
      const created = await insertContactWithEmails(
        client,
        {
          id: row.id,
          name: row.name,
          job_title: row.job_title,
          phones: [...row.phones],
          organization_id: row.organization_id,
          notes_md: row.notes_md,
          created_by: row.created_by,
        },
        emails,
      );
      if (created.ok) return { ok: true };
      const reason = (created.error.details as { reason?: string } | undefined)?.reason;
      if (reason === EMAIL_TAKEN) return { ok: false, reason: "email_taken" };
      if (reason === "id_exists") return { ok: false, reason: "id_exists" };
      throw new CrmStoreError("contacts.insert");
    },

    async updateContact(id, patch) {
      const { emails, ...columns } = patch;
      // The addresses first: an address taken meanwhile (23505 on the first step of
      // replaceContactEmails) then leaves the person exactly as they were, as the 409 says.
      if (emails !== undefined) {
        const error = await replaceContactEmails(client, id, emails);
        if (error?.code === "23505") return { ok: false, reason: "email_taken" };
        if (error?.code === "23503") return { ok: false, reason: "not_found" };
        if (error !== null) throw new CrmStoreError("contact_emails.replace", error.code);
      }
      const row: Database["public"]["Tables"]["contacts"]["Update"] = {};
      if (columns.name !== undefined) row.name = columns.name;
      if (columns.job_title !== undefined) row.job_title = columns.job_title;
      if (columns.organization_id !== undefined) row.organization_id = columns.organization_id;
      if (columns.phones !== undefined) row.phones = [...columns.phones];
      if (columns.notes_md !== undefined) row.notes_md = columns.notes_md;
      if (Object.keys(row).length > 0) {
        const data = check(
          "contacts.update",
          await client.from("contacts").update(row).eq("id", id).select("id"),
        );
        if ((data ?? []).length === 0) return { ok: false, reason: "not_found" };
      }
      return { ok: true };
    },

    async audit(entry) {
      const { error } = await client.rpc("append_audit", {
        p_actor_kind: "agent",
        p_action: entry.action,
        p_outcome: "allowed",
        p_actor_agent_id: entry.agent_id ?? undefined,
        p_resource: `contact:${entry.contact_id}`,
        p_metadata: entry.metadata as Json,
      });
      if (error !== null) throw new CrmStoreError("audit.append", error.code);
    },
  };
}
