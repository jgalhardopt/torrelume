"use client";

/**
 * ADR-0027 — a person's fields, for "Nova pessoa" (in `/contactos` or on an
 * organisation's page) and "Editar" on their page. The form only gathers what the owner typed; the
 * caller sends it (`createContact` or `updateContact`) and the server tidies and checks it
 * (`src/lib/crm/schema.ts`), so a capitalised address or `912-345-678` is fine here.
 *
 * Emails and phones are one per line; the first email is the principal (one per person).
 */
import { tr } from "@/i18n/crm";
import { useState } from "react";

import { BUTTON, BUTTON_PRIMARY, cx, FIELD, FIELD_LABEL } from "@/components/ui";
import { splitList } from "@/lib/crm/directory";

export interface ContactFormValues {
  readonly name: string;
  readonly job_title: string;
  readonly organization_id: string | null;
  readonly emails: string[];
  readonly phones: string[];
  readonly notes_md: string;
  readonly tags: string[];
}

export interface ContactFormProps {
  /** Where the fields start (editing), or blank (a new person). */
  readonly initial?: Partial<ContactFormValues>;
  /** The organisations to pick from; `null` hides the picker (it is fixed by the page). */
  readonly organizations: readonly { readonly id: string; readonly name: string }[] | null;
  readonly submitLabel: string;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onSubmit: (values: ContactFormValues) => void;
  readonly onCancel: () => void;
  readonly label: string;
}

export function ContactForm({
  initial,
  organizations,
  submitLabel,
  busy,
  error,
  onSubmit,
  onCancel,
  label,
}: ContactFormProps) {
  const [name, setName] = useState(initial?.name ?? "");
  const [jobTitle, setJobTitle] = useState(initial?.job_title ?? "");
  const [org, setOrg] = useState(initial?.organization_id ?? "");
  const [emails, setEmails] = useState((initial?.emails ?? []).join("\n"));
  const [phones, setPhones] = useState((initial?.phones ?? []).join("\n"));
  const [notes, setNotes] = useState(initial?.notes_md ?? "");
  const [tags, setTags] = useState((initial?.tags ?? []).join(", "));

  return (
    <form
      aria-label={label}
      data-testid="contact-form"
      className="border-border space-y-3 rounded-control border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit({
          name,
          job_title: jobTitle,
          organization_id:
            organizations === null ? (initial?.organization_id ?? null) : org || null,
          emails: splitList(emails),
          phones: splitList(phones),
          notes_md: notes,
          tags: splitList(tags),
        });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1">
          <span className={FIELD_LABEL}>{tr("Name")}</span>
          <input
            className={FIELD}
            required
            maxLength={120}
            autoComplete="off"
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
        {organizations === null ? null : (
          <label className="space-y-1 sm:col-span-2">
            <span className={FIELD_LABEL}>{tr("Organization")}</span>
            <select className={FIELD} value={org} onChange={(e) => setOrg(e.target.value)}>
              <option value="">{tr("No organization")}</option>
              {organizations.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="space-y-1">
          <span className={FIELD_LABEL}>{tr("Emails (one per line; the first is primary)")}</span>
          <textarea
            className={cx(FIELD, "h-auto py-2")}
            rows={2}
            inputMode="email"
            value={emails}
            onChange={(e) => setEmails(e.target.value)}
          />
        </label>
        <label className="space-y-1">
          <span className={FIELD_LABEL}>{tr("Phones (one per line)")}</span>
          <textarea
            className={cx(FIELD, "h-auto py-2")}
            rows={2}
            inputMode="tel"
            value={phones}
            onChange={(e) => setPhones(e.target.value)}
          />
        </label>
        <label className="space-y-1 sm:col-span-2">
          <span className={FIELD_LABEL}>{tr("Notes")}</span>
          <textarea
            className={cx(FIELD, "h-auto py-2")}
            rows={3}
            maxLength={8000}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </label>
        <label className="space-y-1 sm:col-span-2">
          <span className={FIELD_LABEL}>{tr("Tags (comma separated)")}</span>
          <input className={FIELD} value={tags} onChange={(e) => setTags(e.target.value)} />
        </label>
      </div>
      {error === null ? null : (
        <p role="alert" className="text-danger text-sm">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={BUTTON_PRIMARY} disabled={busy}>
          {busy ? tr("Saving…") : submitLabel}
        </button>
        <button type="button" className={BUTTON} disabled={busy} onClick={onCancel}>
          {tr("Cancel")}
        </button>
      </div>
    </form>
  );
}
