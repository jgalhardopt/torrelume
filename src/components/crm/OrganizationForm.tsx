"use client";

/**
 * ADR-0027 — an organisation's fields, for "Nova organização" and "Editar". As with
 * `ContactForm`, the server tidies (a NIF with spaces, a site without `https://`, a phone with
 * dashes) and checks; the form gathers.
 */
import { tr } from "@/i18n/crm";
import { useState } from "react";

import { BUTTON, BUTTON_PRIMARY, cx, FIELD, FIELD_LABEL } from "@/components/ui";
import { splitList } from "@/lib/crm/directory";
import { ORG_KIND_LABEL, ORG_KINDS, type OrgKind } from "@/lib/crm/labels";

export interface OrganizationFormValues {
  readonly name: string;
  readonly kind: OrgKind;
  readonly tax_id: string;
  readonly website: string;
  readonly phone: string;
  readonly notes_md: string;
  readonly tags: string[];
}

export interface OrganizationFormProps {
  readonly initial?: Partial<OrganizationFormValues>;
  readonly submitLabel: string;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onSubmit: (values: OrganizationFormValues) => void;
  readonly onCancel: () => void;
  readonly label: string;
}

export function OrganizationForm({
  initial,
  submitLabel,
  busy,
  error,
  onSubmit,
  onCancel,
  label,
}: OrganizationFormProps) {
  const [name, setName] = useState(initial?.name ?? "");
  const [kind, setKind] = useState<OrgKind>(initial?.kind ?? "client");
  const [taxId, setTaxId] = useState(initial?.tax_id ?? "");
  const [website, setWebsite] = useState(initial?.website ?? "");
  const [phone, setPhone] = useState(initial?.phone ?? "");
  const [notes, setNotes] = useState(initial?.notes_md ?? "");
  const [tags, setTags] = useState((initial?.tags ?? []).join(", "));

  return (
    <form
      aria-label={label}
      data-testid="organization-form"
      className="border-border space-y-3 rounded-control border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit({
          name,
          kind,
          tax_id: taxId,
          website,
          phone,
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
            maxLength={160}
            autoComplete="off"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="space-y-1">
          <span className={FIELD_LABEL}>{tr("Type")}</span>
          <select
            className={FIELD}
            value={kind}
            onChange={(e) => setKind(e.target.value as OrgKind)}
          >
            {ORG_KINDS.map((option) => (
              <option key={option} value={option}>
                {ORG_KIND_LABEL[option]}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1">
          <span className={FIELD_LABEL}>{tr("Tax ID")}</span>
          <input
            className={FIELD}
            maxLength={30}
            autoComplete="off"
            value={taxId}
            onChange={(e) => setTaxId(e.target.value)}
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
        <label className="space-y-1 sm:col-span-2">
          <span className={FIELD_LABEL}>{tr("Website")}</span>
          <input
            className={FIELD}
            inputMode="url"
            maxLength={300}
            placeholder={tr("example.com")}
            value={website}
            onChange={(e) => setWebsite(e.target.value)}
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
