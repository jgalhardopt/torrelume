/**
 * ADR-0027 D1, A3 — what Atlas's contact and conversation routes read and write. An
 * interface, so the routes run against `crm-memory-store.ts` in tests and against PostgREST with
 * the service role in production (`crm-supabase-store.ts`). Nothing here holds a key or checks a
 * scope: the routes do that before any call.
 */
import type { ClientLink, ContactProjectTouch, StepRow } from "@/lib/crm/seguimentos";

export interface CrmProjectRef {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
}

export interface CrmContactProject extends CrmProjectRef {
  readonly status: string;
  readonly role: string;
  readonly is_primary: boolean;
}

export interface CrmContact {
  readonly id: string;
  readonly name: string;
  readonly job_title: string | null;
  readonly organization: { readonly id: string; readonly name: string } | null;
  /** Primary first. */
  readonly emails: readonly string[];
  readonly phones: readonly string[];
  readonly tags: readonly string[];
  readonly projects: readonly CrmContactProject[];
  readonly last_contact_at: string | null;
  readonly archived: boolean;
  /** migration 121 — `owner` or `atlas` ("por Atlas" in `/contactos`). */
  readonly created_by: string;
}

/** A conversation as Atlas reads it: both summaries, kept apart (D5). */
export interface CrmInteraction extends StepRow {
  readonly kind: string;
  readonly direction: string | null;
  readonly duration_min: number | null;
  readonly outcome: string | null;
  readonly subject: string | null;
  /** The owner's words. */
  readonly summary_md: string | null;
  /** Atlas's brief summary. */
  readonly ai_summary_md: string | null;
  readonly source: string;
  readonly created_by: string;
}

/** The columns Atlas's POST writes. `summary_md` is not one of them (D5). */
export interface CrmInteractionInsert {
  readonly kind: "call" | "meeting" | "message" | "visit";
  readonly direction: "in" | "out" | null;
  readonly occurred_at: string;
  readonly duration_min: number | null;
  readonly outcome: string | null;
  readonly subject: string;
  readonly ai_summary_md: string;
  readonly next_step: string | null;
  readonly next_step_due: string | null;
  readonly project_id: string | null;
  /** ADR-0027 A4 — `transcript` when Atlas summarised a call transcript the owner shared. */
  readonly source: "atlas" | "transcript";
  readonly created_by: "atlas";
}

export interface CrmFollowUpTaskInsert {
  readonly project_id: string;
  readonly title: string;
  readonly description_md: string;
  readonly deadline_at: string | null;
  readonly priority: "urgent" | "high" | "medium" | "low";
  /** `api_keys.name` of the caller: `tasks.source` and the event's actor, as ingest writes them. */
  readonly source: string;
  readonly interaction_id: string;
  /** The colleague who logged the conversation: the task then says it carries their words. */
  readonly edited_by: string | null;
}

/* -------------------------------------------------------------------------- */
/* ADR-0027 A5 — Atlas creates and edits people                               */
/* -------------------------------------------------------------------------- */

/** What the write routes read before they write: the stored values, not the display shape. */
export interface CrmContactForWrite {
  readonly id: string;
  readonly name: string;
  readonly job_title: string | null;
  readonly organization_id: string | null;
  /** Primary first. */
  readonly emails: readonly string[];
  readonly phones: readonly string[];
  readonly notes_md: string | null;
  readonly archived: boolean;
  readonly created_by: string;
}

/** Someone who already has one of the addresses or phone numbers of a new person. */
export interface CrmDuplicate {
  readonly contact_id: string;
  /** Said to the owner ("esse telefone já é do Tomas"); never logged. */
  readonly name: string;
  readonly match: "email" | "phone";
  readonly archived: boolean;
}

export interface CrmOrganizationRef {
  readonly id: string;
  readonly name: string;
  readonly archived: boolean;
}

/** The columns Atlas's create writes. Never tags, never `archived_at` (A5). */
export interface CrmContactInsert {
  readonly id: string;
  readonly name: string;
  readonly job_title: string | null;
  readonly organization_id: string | null;
  readonly phones: readonly string[];
  readonly notes_md: string | null;
  readonly created_by: "atlas";
}

/** Atlas's edit: only the columns present change; `emails` is the whole new list, primary first. */
export interface CrmContactUpdate {
  readonly name?: string;
  readonly job_title?: string | null;
  readonly organization_id?: string | null;
  readonly phones?: readonly string[];
  readonly notes_md?: string;
  readonly emails?: readonly string[];
}

/** Why a contact write was refused by the database (not a failure: the route answers 409). */
export type CrmWriteRefusal = "email_taken" | "id_exists" | "not_found";

export type CrmWriteResult =
  { readonly ok: true } | { readonly ok: false; readonly reason: CrmWriteRefusal };

/** One `audit_log` row (`append_audit`, actor `agent`). Field names only, never values. */
export interface CrmAuditEntry {
  readonly action: "contact.create" | "contact.update";
  readonly agent_id: string | null;
  readonly contact_id: string;
  readonly metadata: Record<string, unknown>;
}

export interface AgentCrmStore {
  /** People not archived, by name, at most `limit`. */
  listContacts(limit: number): Promise<CrmContact[]>;
  /** One person, archived or not; null when there is none. */
  getContact(id: string): Promise<CrmContact | null>;
  /** Which of these ids are people (archived included). */
  existingContactIds(ids: readonly string[]): Promise<string[]>;
  /** The project's people, principal first then by name. */
  projectPeople(
    projectId: string,
  ): Promise<(CrmContactProject & { contact_id: string; contact_name: string })[]>;
  /** A person's conversations, newest first, at most `limit`. */
  interactionsForContact(contactId: string, limit: number): Promise<CrmInteraction[]>;
  /** A project's conversations, newest first, at most `limit`. */
  interactionsForProject(projectId: string, limit: number): Promise<CrmInteraction[]>;
  getInteraction(id: string): Promise<CrmInteraction | null>;
  /**
   * Writes the conversation and its people. When the people cannot be linked the conversation is
   * removed again and the call throws: Atlas never leaves a call with nobody on it.
   */
  insertInteraction(
    row: CrmInteractionInsert,
    contactIds: readonly string[],
  ): Promise<CrmInteraction>;
  /** The task through ingest's path (`tasks` + a `created` event); returns its id. */
  createFollowUpTask(input: CrmFollowUpTaskInsert): Promise<string>;
  /** Links the task when the conversation has none yet; false when another link won. */
  linkFollowUpTask(interactionId: string, taskId: string): Promise<boolean>;
  /** Briefing: conversations with a next step due on or before `today` (≤ 200). */
  dueSteps(today: string): Promise<StepRow[]>;
  /** Briefing: every conversation of these people (newest-wins rule, last contact). */
  historyForContacts(contactIds: readonly string[]): Promise<{
    rows: StepRow[];
    touches: ContactProjectTouch[];
  }>;
  /** Briefing: every person on a project, with the project's status and phase. */
  clientLinks(): Promise<ClientLink[]>;

  /* Writes (scope contacts:write) */

  /** One person's stored values, archived included; null when there is none. */
  contactForWrite(id: string): Promise<CrmContactForWrite | null>;
  /**
   * Everyone, archived included, who owns one of `emails` (exact) or has a phone whose
   * `phoneKey` is one of `phoneKeys`. Email matches first.
   */
  findDuplicates(emails: readonly string[], phoneKeys: readonly string[]): Promise<CrmDuplicate[]>;
  /** Owners of these addresses (D2: one each). */
  emailOwners(emails: readonly string[]): Promise<{ email: string; contact_id: string }[]>;
  findOrganization(id: string): Promise<CrmOrganizationRef | null>;
  /** By name with accents, case and punctuation ignored (the import's rule), archived included. */
  findOrganizationByName(name: string): Promise<CrmOrganizationRef | null>;
  /** A new organisation (`kind` client, `created_by` atlas); the existing one if the name was taken meanwhile. */
  createOrganization(name: string): Promise<CrmOrganizationRef & { created: boolean }>;
  /**
   * The person and their addresses (the first is the principal). An address taken meanwhile
   * removes the person again (`email_taken`); an id that exists is `id_exists`.
   */
  insertContact(row: CrmContactInsert, emails: readonly string[]): Promise<CrmWriteResult>;
  updateContact(id: string, patch: CrmContactUpdate): Promise<CrmWriteResult>;
  /** Throws when the row cannot be written: the route then answers 500 (never unaudited). */
  audit(entry: CrmAuditEntry): Promise<void>;
}
