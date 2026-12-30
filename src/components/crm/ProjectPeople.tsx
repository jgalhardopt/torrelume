"use client";

/**
 * ADR-0027 — "Pessoas": who a project involves and as what (cliente, decisor, …),
 * with a tap to call or write. The rows come from `ProjectCrm`, which shares them with
 * "Conversas" (the form ticks people from this list).
 *
 * Adding is one panel with two halves: find someone already in torrelume (name or email), or create a
 * new person with an email and a phone. Editing is inline. "Tirar do projeto" removes the link
 * only; the person and their conversations stay (D6). Deleting a person is `/contactos`.
 */
import { tr } from "@/i18n/crm";
import { useAccess } from "@/components/people/viewer-context";
import { useEffect, useId, useState } from "react";

import {
  addNewContactToProject,
  linkContact,
  searchContacts,
  unlinkContact,
  updateContact,
  updateProjectContact,
  type ContactHit,
  type ProjectPerson,
} from "@/actions/crm";
import {
  BUTTON,
  BUTTON_PRIMARY,
  BUTTON_QUIET,
  cx,
  EmptyState,
  ErrorState,
  FIELD,
  FIELD_LABEL,
  SectionLabel,
  Skeleton,
} from "@/components/ui";
import { splitList } from "@/lib/crm/directory";
import { ROLE_SUGGESTIONS } from "@/lib/crm/labels";
import { telHref } from "@/lib/crm/normalise";
import { safeAction } from "@/lib/safe-action";

const ROW_ACTION = cx(BUTTON_QUIET, "control-sm");

type Result = { ok: true } | { ok: false; error: { message: string } };

export interface ProjectPeopleProps {
  readonly projectId: string;
  readonly people: readonly ProjectPerson[];
  readonly load: "loading" | "ready" | "failed";
  readonly loadError: string | null;
  readonly onReload: () => Promise<void>;
}

function RoleInput({
  value,
  onChange,
  listId,
}: {
  value: string;
  onChange: (v: string) => void;
  listId: string;
}) {
  return (
    <>
      <input
        className={FIELD}
        list={listId}
        maxLength={40}
        required
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <datalist id={listId}>
        {ROLE_SUGGESTIONS.map((role) => (
          <option key={role} value={role} />
        ))}
      </datalist>
    </>
  );
}

export function ProjectPeople({
  projectId,
  people,
  load,
  loadError,
  onReload,
}: ProjectPeopleProps) {
  const id = useId();
  const mayWrite = useAccess(projectId).clients === "write";
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Every mutation: run it, show its message, reload the list. */
  const run = async (action: () => Promise<Result>, after?: () => void): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      const result = await action();
      if (!result.ok) {
        setError(result.error.message);
        return false;
      }
      after?.();
      await onReload();
      return true;
    } catch {
      setError(tr("Connection failed. Try again."));
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <section data-testid="project-people" aria-labelledby={`${id}-title`} className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <SectionLabel as="h3" id={`${id}-title`}>
          {tr("People ({count})", { count: people.length })}
        </SectionLabel>
        {mayWrite ? (
          <button
            type="button"
            className={BUTTON_QUIET}
            aria-expanded={adding}
            disabled={busy}
            onClick={() => setAdding((open) => !open)}
          >
            {adding ? tr("Cancel") : tr("Add")}
          </button>
        ) : null}
      </div>

      {adding ? (
        <AddPerson
          projectId={projectId}
          busy={busy}
          hasPeople={people.length > 0}
          run={run}
          onDone={() => setAdding(false)}
        />
      ) : null}

      {error === null ? null : (
        <p role="alert" className="text-danger text-sm">
          {error}
        </p>
      )}

      {load === "loading" ? <Skeleton lines={2} label={tr("Loading people")} /> : null}
      {load === "failed" ? (
        <ErrorState
          title={tr("Could not read the people.")}
          description={loadError ?? tr("Try again.")}
          action={
            <button type="button" className={BUTTON} onClick={() => void onReload()}>
              {tr("Try again")}
            </button>
          }
        />
      ) : null}
      {load === "ready" && people.length === 0 && !adding ? (
        <EmptyState
          title={tr("No one linked to this project.")}
          description={mayWrite ? tr("Add the client and whoever decides.") : undefined}
        />
      ) : null}

      <ul className="divide-border divide-y">
        {people.map((person) =>
          editing === person.contact_id ? (
            <li key={person.contact_id} className="py-2">
              <EditPerson
                projectId={projectId}
                person={person}
                busy={busy}
                run={run}
                onDone={() => setEditing(null)}
              />
            </li>
          ) : (
            <li key={person.contact_id} data-testid="person-row" className="space-y-1 py-2">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-text font-medium">{person.name}</span>
                {person.is_primary ? (
                  <span className="text-teal text-xs">{tr("primary")}</span>
                ) : null}
                <span className="text-text-muted text-sm">{person.role}</span>
              </div>
              {person.job_title || person.organization ? (
                <p className="text-text-muted text-sm">
                  {[person.job_title, person.organization?.name].filter(Boolean).join(" · ")}
                </p>
              ) : null}
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
                {person.phones.map((phone) => (
                  <a key={phone} href={telHref(phone)} className="text-teal hover:underline">
                    {phone}
                  </a>
                ))}
                {person.emails.map((entry) => (
                  <a
                    key={entry.email}
                    href={`mailto:${entry.email}`}
                    className="text-teal hover:underline"
                  >
                    {entry.email}
                  </a>
                ))}
              </div>
              {mayWrite ? (
                <div className="flex flex-wrap gap-1">
                  <button
                    type="button"
                    className={ROW_ACTION}
                    disabled={busy}
                    onClick={() => setEditing(person.contact_id)}
                  >
                    {tr("Edit")}
                  </button>
                  {person.is_primary ? null : (
                    <button
                      type="button"
                      className={ROW_ACTION}
                      disabled={busy}
                      onClick={() =>
                        void run(() =>
                          updateProjectContact(projectId, person.contact_id, { is_primary: true }),
                        )
                      }
                    >
                      {tr("Make primary")}
                    </button>
                  )}
                  <button
                    type="button"
                    className={ROW_ACTION}
                    disabled={busy}
                    onClick={() => {
                      if (
                        window.confirm(
                          tr(
                            "Remove {name} from this project? The person and the conversations stay.",
                            { name: person.name },
                          ),
                        )
                      ) {
                        void run(() => unlinkContact(projectId, person.contact_id));
                      }
                    }}
                  >
                    {tr("Remove from project")}
                  </button>
                </div>
              ) : null}
            </li>
          ),
        )}
      </ul>
    </section>
  );
}

interface FormProps {
  readonly projectId: string;
  readonly busy: boolean;
  readonly run: (action: () => Promise<Result>, after?: () => void) => Promise<boolean>;
  readonly onDone: () => void;
}

function AddPerson({
  projectId,
  busy,
  hasPeople,
  run,
  onDone,
}: FormProps & { readonly hasPeople: boolean }) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<readonly ContactHit[]>([]);
  const [role, setRole] = useState<string>(ROLE_SUGGESTIONS[0]);
  const [primary, setPrimary] = useState(!hasPeople);
  const [name, setName] = useState("");
  const [jobTitle, setJobTitle] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");

  // Search as the owner types, after a short pause; the newest answer wins.
  useEffect(() => {
    const value = query.trim();
    let live = true;
    const timer = setTimeout(() => {
      if (value.length < 2) {
        if (live) setHits([]);
        return;
      }
      void safeAction(() => searchContacts(value)).then((result) => {
        if (live && result.ok) setHits(result.contacts);
      });
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query]);

  return (
    <div data-testid="add-person" className="border-border space-y-4 rounded-control border p-3">
      <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
        <label className="space-y-1">
          <span className={FIELD_LABEL}>{tr("Role in the project")}</span>
          <RoleInput value={role} onChange={setRole} listId={`${id}-roles`} />
        </label>
        <label className="flex items-end gap-2 pb-2 text-sm">
          <input type="checkbox" checked={primary} onChange={(e) => setPrimary(e.target.checked)} />
          {tr("Primary contact")}
        </label>
      </div>

      <div className="space-y-2">
        <label className="block space-y-1">
          <span className={FIELD_LABEL}>{tr("Find someone already in {app}")}</span>
          <input
            className={FIELD}
            type="search"
            placeholder={tr("Name or email")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        {hits.length > 0 ? (
          <ul className="divide-border divide-y" aria-label={tr("Results")}>
            {hits.map((hit) => (
              <li key={hit.id} className="flex items-center justify-between gap-2 py-1">
                <span className="text-sm">
                  {hit.name}
                  <span className="text-text-muted">
                    {[hit.organization_name, hit.email].filter(Boolean).length > 0
                      ? ` · ${[hit.organization_name, hit.email].filter(Boolean).join(" · ")}`
                      : ""}
                  </span>
                </span>
                <button
                  type="button"
                  className={cx(BUTTON, "control-sm")}
                  disabled={busy}
                  onClick={() =>
                    void run(
                      () =>
                        linkContact({
                          project_id: projectId,
                          contact_id: hit.id,
                          role,
                          is_primary: primary,
                        }),
                      onDone,
                    )
                  }
                >
                  {tr("Add")}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <form
        className="space-y-3"
        aria-label={tr("New person")}
        onSubmit={(event) => {
          event.preventDefault();
          void run(
            () =>
              addNewContactToProject({
                project_id: projectId,
                name,
                job_title: jobTitle,
                emails: email.trim() === "" ? [] : [email],
                phones: phone.trim() === "" ? [] : [phone],
                role,
                is_primary: primary,
              }),
            onDone,
          );
        }}
      >
        <p className={FIELD_LABEL}>{tr("Or a new person")}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1">
            <span className={FIELD_LABEL}>{tr("Name")}</span>
            <input
              className={FIELD}
              required
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="space-y-1">
            <span className={FIELD_LABEL}>{tr("Job title")}</span>
            <input
              className={FIELD}
              maxLength={120}
              value={jobTitle}
              onChange={(e) => setJobTitle(e.target.value)}
            />
          </label>
          <label className="space-y-1">
            <span className={FIELD_LABEL}>Email</span>
            <input
              className={FIELD}
              type="email"
              inputMode="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <label className="space-y-1">
            <span className={FIELD_LABEL}>{tr("Phone")}</span>
            <input
              className={FIELD}
              type="tel"
              inputMode="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </label>
        </div>
        <button type="submit" className={BUTTON_PRIMARY} disabled={busy}>
          {busy ? tr("Saving…") : tr("Create and add")}
        </button>
      </form>
    </div>
  );
}

function EditPerson({
  projectId,
  person,
  busy,
  run,
  onDone,
}: FormProps & { readonly person: ProjectPerson }) {
  const id = useId();
  const [name, setName] = useState(person.name);
  const [jobTitle, setJobTitle] = useState(person.job_title ?? "");
  const [emails, setEmails] = useState(person.emails.map((entry) => entry.email).join("\n"));
  const [phones, setPhones] = useState(person.phones.join("\n"));
  const [role, setRole] = useState(person.role);

  return (
    <form
      data-testid="edit-person"
      aria-label={tr("Edit {name}", { name: person.name })}
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        void run(async () => {
          const saved = await updateContact(person.contact_id, {
            name,
            job_title: jobTitle,
            emails: splitList(emails),
            phones: splitList(phones),
          });
          if (!saved.ok || role.trim() === person.role) return saved;
          return updateProjectContact(projectId, person.contact_id, { role });
        }, onDone);
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1">
          <span className={FIELD_LABEL}>{tr("Name")}</span>
          <input
            className={FIELD}
            required
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="space-y-1">
          <span className={FIELD_LABEL}>{tr("Job title")}</span>
          <input
            className={FIELD}
            maxLength={120}
            value={jobTitle}
            onChange={(e) => setJobTitle(e.target.value)}
          />
        </label>
        <label className="space-y-1">
          <span className={FIELD_LABEL}>{tr("Emails (one per line; the first is primary)")}</span>
          <textarea
            className={cx(FIELD, "h-auto py-2")}
            rows={2}
            value={emails}
            onChange={(e) => setEmails(e.target.value)}
          />
        </label>
        <label className="space-y-1">
          <span className={FIELD_LABEL}>{tr("Phones (one per line)")}</span>
          <textarea
            className={cx(FIELD, "h-auto py-2")}
            rows={2}
            value={phones}
            onChange={(e) => setPhones(e.target.value)}
          />
        </label>
        <label className="space-y-1">
          <span className={FIELD_LABEL}>{tr("Role in the project")}</span>
          <RoleInput value={role} onChange={setRole} listId={`${id}-roles`} />
        </label>
      </div>
      <div className="flex gap-2">
        <button type="submit" className={BUTTON_PRIMARY} disabled={busy}>
          {busy ? tr("Saving…") : tr("Save")}
        </button>
        <button type="button" className={BUTTON} disabled={busy} onClick={onDone}>
          {tr("Cancel")}
        </button>
      </div>
    </form>
  );
}
