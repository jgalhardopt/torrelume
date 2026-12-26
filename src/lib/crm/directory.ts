/**
 * ADR-0027 — the pure side of `/contactos`: how the list is searched, when someone
 * was last talked to, and which next steps are still open. No React, no database, so the rules
 * are unit-tested on their own (`crm-lib.test.ts`).
 */

/** Lower case without accents: "Inês" is found by "ines". */
export function foldText(value: string): string {
  return value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/** Split a field where the owner may type several values, one per line or separated by commas. */
export function splitList(value: string): string[] {
  return value
    .split(/[\n,;]+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/** What the search reads of a person in the list. */
export interface SearchableContact {
  readonly name: string;
  readonly job_title: string | null;
  readonly organization: { readonly name: string } | null;
  readonly phones: readonly string[];
  readonly emails: readonly { readonly email: string }[];
  readonly tags: readonly string[];
}

/**
 * True when every word of `query` is in the person's name, job title, organisation, an email or
 * a tag (accents and case ignored), or when the query's digits (three or more) are in a phone:
 * phones are stored with spaces (`+351 912 345 678`), so "912345" and "912 345" both find it.
 */
export function contactMatches(contact: SearchableContact, query: string): boolean {
  const q = foldText(query.trim());
  if (q.length === 0) return true;

  const digits = q.replace(/[^0-9]/g, "");
  if (digits.length >= 3 && /^[+0-9\s().-]+$/.test(q)) {
    if (contact.phones.some((phone) => phone.replace(/[^0-9]/g, "").includes(digits))) return true;
  }

  const haystack = foldText(
    [
      contact.name,
      contact.job_title ?? "",
      contact.organization?.name ?? "",
      ...contact.emails.map((entry) => entry.email),
      ...contact.tags,
    ].join(" \u0000 "),
  );
  return q.split(/\s+/).every((word) => haystack.includes(word));
}

/** What the search reads of an organisation in the list. */
export interface SearchableOrganization {
  readonly name: string;
  readonly domains: readonly string[];
  readonly tags: readonly string[];
  readonly tax_id: string | null;
}

export function organizationMatches(org: SearchableOrganization, query: string): boolean {
  const q = foldText(query.trim());
  if (q.length === 0) return true;
  const haystack = foldText([org.name, org.tax_id ?? "", ...org.domains, ...org.tags].join(" "));
  return q.split(/\s+/).every((word) => haystack.includes(word));
}

/** The newest `occurred_at` per contact, from the `interaction_contacts` links. */
export function lastContactByContact(
  links: readonly { readonly contact_id: string; readonly occurred_at: string | null }[],
): Map<string, string> {
  const last = new Map<string, string>();
  for (const link of links) {
    if (link.occurred_at === null) continue;
    const seen = last.get(link.contact_id);
    // ISO-8601 from PostgREST, same offset: the strings sort as the instants do.
    if (seen === undefined || Date.parse(link.occurred_at) > Date.parse(seen)) {
      last.set(link.contact_id, link.occurred_at);
    }
  }
  return last;
}

/** What `openNextSteps` reads of a conversation. */
export interface NextStepSource {
  readonly id: string;
  readonly occurred_at: string;
  readonly next_step: string | null;
  readonly next_step_due: string | null;
  readonly project: { readonly id: string; readonly name: string } | null;
  /** The follow-up task's state: `null` when there is no task (or it was deleted). */
  readonly follow_up_open: boolean | null;
}

export interface OpenNextStep {
  readonly interaction_id: string;
  readonly next_step: string;
  readonly due: string | null;
  readonly occurred_at: string;
  readonly project: { readonly id: string; readonly name: string } | null;
  readonly has_task: boolean;
}

/**
 * The next steps still open with one person (ADR-0027 Amendment A1, as built). Nothing in the
 * schema marks a next step done, so:
 *   - with a follow-up task, the step is open while the task is (not done, cancelled or deleted);
 *   - without one, it is open only on the newest conversation with this person in that project
 *     (conversations with no project count as one group): a later conversation replaces it.
 * Sorted by due date (soonest, so overdue, first; no date last), then newest conversation.
 */
export function openNextSteps(rows: readonly NextStepSource[]): OpenNextStep[] {
  const newest = new Map<string, string>();
  for (const row of rows) {
    const key = row.project?.id ?? "";
    const seen = newest.get(key);
    if (seen === undefined || Date.parse(row.occurred_at) > Date.parse(seen)) {
      newest.set(key, row.occurred_at);
    }
  }

  const open: OpenNextStep[] = [];
  for (const row of rows) {
    if (row.next_step === null || row.next_step.trim().length === 0) continue;
    const isOpen =
      row.follow_up_open === null
        ? newest.get(row.project?.id ?? "") === row.occurred_at
        : row.follow_up_open;
    if (!isOpen) continue;
    open.push({
      interaction_id: row.id,
      next_step: row.next_step,
      due: row.next_step_due,
      occurred_at: row.occurred_at,
      project: row.project,
      has_task: row.follow_up_open !== null,
    });
  }
  return open.sort((a, b) => {
    if (a.due !== b.due) {
      if (a.due === null) return 1;
      if (b.due === null) return -1;
      return a.due.localeCompare(b.due);
    }
    return Date.parse(b.occurred_at) - Date.parse(a.occurred_at);
  });
}

/** Task states that close a follow-up. */
export const CLOSED_TASK_STATUSES: ReadonlySet<string> = new Set(["done", "cancelled"]);

/** `/contactos` reads at most this many people; the page says so when it is reached. */
export const DIRECTORY_LIMIT = 1000;
