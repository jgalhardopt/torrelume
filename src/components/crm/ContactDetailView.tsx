"use client";

/**
 * ADR-0027 — a person's page, `/contactos/<id>`. Phone first, in the order the owner needs
 * it with the phone in hand: call or write (one tap), when they last spoke, what is still
 * open, then the conversations, newest first. Beside them (below, on a phone): their projects
 * with their role, their details, and archive / delete.
 *
 * Reuses the project panel's pieces: `LogInteractionForm` (here with the person ticked and their
 * projects as chips), `ConversationItem` for the timeline, `updateContact` for the details. The
 * page reads on the server; every change here ends in `router.refresh()`.
 */
import { timeZone } from "@/i18n/config";
import { tr } from "@/i18n/crm";
import { useViewer } from "@/components/people/viewer-context";
import { accessTo } from "@/lib/people/viewer";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import {
  deleteContact,
  setContactArchived,
  type ContactDetail,
  type OrgRef,
} from "@/actions/contacts";
import { deleteInteraction, updateContact, updateInteraction } from "@/actions/crm";
import { NavIcon } from "@/components/shell/nav-icons";
import {
  BUTTON,
  BUTTON_PRIMARY,
  BUTTON_QUIET,
  cx,
  EmptyState,
  PageHeader,
  SectionLabel,
} from "@/components/ui";
import { localDate } from "@/lib/calendar/time";
import { dayMonthYear } from "@/lib/calendar/view";
import { openNextSteps } from "@/lib/crm/directory";
import { telHref } from "@/lib/crm/normalise";
import { formatDate, formatDateTimeShort } from "@/lib/format";

import { ContactForm } from "./ContactForm";
import { LogInteractionForm } from "./LogInteractionForm";
import { ConversationItem } from "./ProjectConversations";
import { TranscriptCallForm } from "./TranscriptCallForm";

const LINK = "text-teal hover:underline";

type Result = { ok: true } | { ok: false; error: { message: string } };

export interface ContactDetailViewProps {
  readonly contact: ContactDetail;
  readonly organizations: readonly OrgRef[];
  /** For tests and the gallery: today, for what is overdue. */
  readonly now?: Date;
}

export function ContactDetailView({ contact, organizations, now }: ContactDetailViewProps) {
  const id = useId();
  const viewer = useViewer();
  const owner = viewer.role === "owner";
  const writable = contact.projects.filter(
    (project) => accessTo(viewer, project.id).clients === "write",
  );
  const mayWrite = owner || writable.length > 0;
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [logging, setLogging] = useState(false);
  /** "Colar transcrição": the iPhone call transcript form instead of the call form. */
  const [pasting, setPasting] = useState(false);
  const [editingDetails, setEditingDetails] = useState(false);
  const [editingTalk, setEditingTalk] = useState<string | null>(null);

  const today = localDate(now ?? new Date(), timeZone());
  const archived = contact.archived_at !== null;
  const last = contact.conversations[0]?.occurred_at ?? null;
  const steps = openNextSteps(contact.conversations);
  const callProject = startingProject(contact);

  /** Every change: run it, show its message, read the page again. */
  const run = async (action: () => Promise<Result>, after?: () => void): Promise<boolean> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await action();
      if (!result.ok) {
        setError(result.error.message);
        return false;
      }
      after?.();
      router.refresh();
      return true;
    } catch {
      setError(tr("Connection failed. Try again."));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const remove = () => {
    const ok = window.confirm(
      tr(
        "Delete {name}? Their emails and project links are deleted too. Conversations stay in the projects, without their name; those with no project no longer show. To keep everything, archive instead.",
        { name: contact.name },
      ),
    );
    if (!ok) return;
    void (async () => {
      setBusy(true);
      setError(null);
      try {
        const result = await deleteContact(contact.id);
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        router.push("/contactos");
      } catch {
        setError(tr("Connection failed. Try again."));
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <div data-testid="contact-detail" className="space-y-6">
      <div className="space-y-3">
        <Link href="/contactos" className="text-text-muted hover:text-text text-sm">
          {tr("← Contacts")}
        </Link>
        <PageHeader
          title={contact.name}
          description={
            <>
              {contact.job_title}
              {contact.job_title && contact.organization ? " · " : null}
              {contact.organization ? (
                <Link href={`/contactos/organizacoes/${contact.organization.id}`} className={LINK}>
                  {contact.organization.name}
                </Link>
              ) : null}
              {archived ? (
                <span className="text-text-muted">
                  {contact.job_title || contact.organization ? " · " : null}
                  {tr("archived", undefined, "contact")}
                </span>
              ) : null}
            </>
          }
        />
        {contact.phones.length + contact.emails.length > 0 ? (
          <div className="flex flex-wrap gap-2" aria-label={tr("Call or write")}>
            {contact.phones.map((phone) => (
              <a key={phone} href={telHref(phone)} className={BUTTON}>
                <NavIcon name="phone" className="text-teal size-4" />
                {phone}
              </a>
            ))}
            {contact.emails.map((entry) => (
              <a
                key={entry.email}
                href={`mailto:${entry.email}`}
                className={BUTTON}
                title={entry.is_primary ? tr("Primary email") : undefined}
              >
                <NavIcon name="correio" className="text-teal size-4" />
                {entry.email}
              </a>
            ))}
          </div>
        ) : null}
        <p className="text-text-muted text-sm" data-testid="last-contact">
          {last === null
            ? tr("No conversations logged yet.")
            : tr("Last conversation: {last}", { last: formatDateTimeShort(last, now) })}
        </p>
      </div>

      {notice === null ? null : (
        <p role="status" className="text-text-muted text-sm">
          {notice}
        </p>
      )}
      {/* While the details are open their form shows the error, beside the fields. */}
      {error === null || editingDetails ? null : (
        <p role="alert" className="text-danger text-sm">
          {error}
        </p>
      )}

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-6">
          {steps.length > 0 ? (
            <section aria-labelledby={`${id}-steps`} className="space-y-2">
              <SectionLabel id={`${id}-steps`}>
                {tr("Next steps ({count})", { count: steps.length })}
              </SectionLabel>
              <ul className="divide-border divide-y" data-testid="next-steps">
                {steps.map((step) => {
                  const overdue = step.due !== null && step.due < today;
                  return (
                    <li key={step.interaction_id} className="space-y-0.5 py-2">
                      <p className="text-text text-sm">{step.next_step}</p>
                      <p className="text-text-muted text-xs">
                        {step.due === null ? (
                          tr("No date")
                        ) : (
                          <span className={overdue ? "text-terracotta" : undefined}>
                            {overdue
                              ? tr("Overdue · by {due}", { due: dayMonthYear(step.due) })
                              : tr("by {due}", { due: dayMonthYear(step.due) })}
                          </span>
                        )}
                        {step.project ? (
                          <>
                            {" · "}
                            <Link href={`/?project=${step.project.id}`} className={LINK}>
                              {step.project.name}
                            </Link>
                          </>
                        ) : null}
                        {step.has_task ? tr(" · open task") : null}
                      </p>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}

          <section aria-labelledby={`${id}-talks`} className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <SectionLabel id={`${id}-talks`}>
                {tr("Conversations ({count})", { count: contact.conversations.length })}
              </SectionLabel>
              <div className="flex flex-wrap justify-end gap-2">
                {logging || !owner ? null : (
                  <button
                    type="button"
                    className={pasting ? BUTTON_QUIET : BUTTON}
                    aria-expanded={pasting}
                    onClick={() => {
                      setNotice(null);
                      setPasting((open) => !open);
                    }}
                  >
                    {pasting ? tr("Cancel") : tr("Paste transcript")}
                  </button>
                )}
                {pasting || !mayWrite ? null : (
                  <button
                    type="button"
                    className={logging ? BUTTON_QUIET : BUTTON_PRIMARY}
                    aria-expanded={logging}
                    onClick={() => {
                      setNotice(null);
                      setLogging((open) => !open);
                    }}
                  >
                    {logging ? tr("Cancel") : tr("Log call")}
                  </button>
                )}
              </div>
            </div>
            {pasting ? (
              <TranscriptCallForm
                contact={{ id: contact.id, name: contact.name }}
                projectId={callProject}
                projects={contact.projects.map(({ id: projectId, name }) => ({
                  id: projectId,
                  name,
                }))}
                now={now}
                onCancel={() => setPasting(false)}
                onSaved={(warning) => {
                  setPasting(false);
                  setNotice(warning ?? tr("Call logged."));
                  router.refresh();
                }}
              />
            ) : null}
            {logging ? (
              <LogInteractionForm
                projectId={callProject}
                projects={(owner ? contact.projects : writable).map(({ id: projectId, name }) => ({
                  id: projectId,
                  name,
                }))}
                // Their own page: they took part, archived or not.
                people={[{ contact_id: contact.id, name: contact.name, archived: false }]}
                now={now}
                onCancel={() => setLogging(false)}
                onSaved={(warning) => {
                  setLogging(false);
                  setNotice(warning ?? tr("Logged."));
                  router.refresh();
                }}
              />
            ) : null}
            {contact.conversations.length === 0 && !logging && !pasting ? (
              <EmptyState
                title={tr("No conversations yet.")}
                description={
                  mayWrite
                    ? tr("Log a call, meeting, message or visit with this person.")
                    : undefined
                }
              />
            ) : (
              <ol className="divide-border divide-y">
                {contact.conversations.map((row) => (
                  <ConversationItem
                    key={row.id}
                    // Everyone else who took part: this person is on every row of their page.
                    row={{ ...row, people: row.people.filter((p) => p.id !== contact.id) }}
                    busy={busy}
                    editing={editingTalk === row.id}
                    context={
                      row.project ? (
                        <Link href={`/?project=${row.project.id}`} className={LINK}>
                          {row.project.name}
                        </Link>
                      ) : (
                        tr("no project")
                      )
                    }
                    onStartEdit={() => setEditingTalk(row.id)}
                    onCancelEdit={() => setEditingTalk(null)}
                    onSave={async (patch) => {
                      await run(
                        () => updateInteraction(row.id, patch),
                        () => setEditingTalk(null),
                      );
                    }}
                    onDelete={() => {
                      if (
                        window.confirm(tr("Delete this record? The follow-up task, if any, stays."))
                      ) {
                        void run(() => deleteInteraction(row.id));
                      }
                    }}
                  />
                ))}
              </ol>
            )}
          </section>
        </div>

        <aside className="min-w-0 space-y-6">
          <section aria-labelledby={`${id}-projects`} className="space-y-2">
            <SectionLabel id={`${id}-projects`}>
              {tr("Projects ({count})", { count: contact.projects.length })}
            </SectionLabel>
            {contact.projects.length === 0 ? (
              <p className="text-text-muted text-sm">
                {tr("Not in any project. Add this person to a project, under People.")}
              </p>
            ) : (
              <ul className="divide-border divide-y" data-testid="contact-projects">
                {contact.projects.map((project) => (
                  <li key={project.id} className="py-2">
                    <Link href={`/?project=${project.id}`} className="text-text hover:text-teal">
                      {project.name}
                    </Link>
                    <p className="text-text-muted text-sm">
                      {project.role}
                      {project.is_primary ? (
                        <span className="text-teal"> {tr("· primary")}</span>
                      ) : null}
                      {project.status === "archived" ? tr(" · archived project") : null}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby={`${id}-details`} className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <SectionLabel id={`${id}-details`}>{tr("Details")}</SectionLabel>
              {editingDetails || !mayWrite ? null : (
                <button
                  type="button"
                  className={cx(BUTTON_QUIET, "control-sm")}
                  disabled={busy}
                  onClick={() => setEditingDetails(true)}
                >
                  {tr("Edit")}
                </button>
              )}
            </div>
            {editingDetails ? (
              <ContactForm
                label={tr("Edit {name}", { name: contact.name })}
                organizations={organizations}
                initial={{
                  name: contact.name,
                  job_title: contact.job_title ?? "",
                  organization_id: contact.organization?.id ?? null,
                  emails: contact.emails.map((entry) => entry.email),
                  phones: [...contact.phones],
                  notes_md: contact.notes_md ?? "",
                  tags: [...contact.tags],
                }}
                submitLabel={tr("Save")}
                busy={busy}
                error={error}
                onCancel={() => {
                  setError(null);
                  setEditingDetails(false);
                }}
                onSubmit={(values) =>
                  void run(
                    () => updateContact(contact.id, values),
                    () => setEditingDetails(false),
                  )
                }
              />
            ) : (
              <dl className="space-y-2 text-sm">
                <div>
                  <dt className="text-text-muted text-xs">{tr("Notes")}</dt>
                  <dd className="text-text whitespace-pre-line">
                    {contact.notes_md ?? <span className="text-text-muted">—</span>}
                  </dd>
                </div>
                <div>
                  <dt className="text-text-muted text-xs">{tr("Tags")}</dt>
                  <dd className="text-text">
                    {contact.tags.length > 0 ? (
                      contact.tags.join(", ")
                    ) : (
                      <span className="text-text-muted">—</span>
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-text-muted text-xs">{tr("In {app} since")}</dt>
                  <dd className="text-text">
                    {formatDate(contact.created_at)}
                    {contact.created_by === "atlas" ? (
                      <span className="text-orange"> {tr("· by Atlas", undefined, "suffix")}</span>
                    ) : null}
                  </dd>
                </div>
              </dl>
            )}
          </section>

          {owner ? (
            <>
              <section aria-label={tr("Archive or delete")} className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={BUTTON}
                  disabled={busy}
                  onClick={() => void run(() => setContactArchived(contact.id, !archived))}
                >
                  {archived ? tr("Reactivate") : tr("Archive")}
                </button>
                <button type="button" className={BUTTON} disabled={busy} onClick={remove}>
                  {tr("Delete person")}
                </button>
              </section>
              <p className="text-text-muted text-xs">
                {tr(
                  "Archiving removes the person from the list and pickers without deleting anything. Deleting removes the person, their emails and project links; project conversations stay, those with no project no longer show.",
                )}
              </p>
            </>
          ) : null}
        </aside>
      </div>
    </div>
  );
}

/**
 * Where "Registar chamada" starts on a person's page (ADR-0027 A1): the
 * project of their latest conversation that has one (if they are still in it), else the project
 * where they are the principal contact, else their only project, else "Sem projeto".
 */
export function startingProject(
  contact: Pick<ContactDetail, "projects" | "conversations">,
): string | null {
  const theirs = new Set(contact.projects.map((project) => project.id));
  // Conversations come newest first.
  const latest = contact.conversations.find(
    (row) => row.project !== null && theirs.has(row.project.id),
  );
  if (latest?.project) return latest.project.id;
  const primary = contact.projects.find((project) => project.is_primary);
  if (primary) return primary.id;
  return contact.projects.length === 1 ? (contact.projects[0]?.id ?? null) : null;
}
