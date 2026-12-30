"use client";

/**
 * ADR-0027 — an organisation's page, `/contactos/organizacoes/<id>`: its people (and a
 * new one, already in it), its email domains, its details, archive / delete.
 *
 * Domains (D2) are what lets Correio suggest a project from a sender: one organisation
 * per domain, and never a webmail one (`gmail.com` identifies nobody). The server tidies what
 * the owner types (`https://www.fennimoor.example/` → `fennimoor.example`) and says who already has a domain.
 *
 * Deleting keeps the people, without an organisation (D6). Every change ends in `router.refresh()`.
 */
import { tr } from "@/i18n/crm";
import { useViewer } from "@/components/people/viewer-context";
import { strongest } from "@/lib/people/viewer";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import {
  addOrganizationDomain,
  createContact,
  deleteOrganization,
  removeOrganizationDomain,
  setOrganizationArchived,
  updateOrganization,
  type OrganizationDetail,
} from "@/actions/contacts";
import { NavIcon } from "@/components/shell/nav-icons";
import {
  BUTTON,
  BUTTON_PRIMARY,
  BUTTON_QUIET,
  cx,
  FIELD,
  PageHeader,
  SectionLabel,
} from "@/components/ui";
import { ORG_KIND_LABEL } from "@/lib/crm/labels";
import { telHref } from "@/lib/crm/normalise";

import { ContactForm } from "./ContactForm";
import { OrganizationForm } from "./OrganizationForm";

const TAP = cx(BUTTON_QUIET, "px-2");
const ROW_ACTION = cx(BUTTON_QUIET, "control-sm");

type Result = { ok: true } | { ok: false; error: { message: string } };
type Open = null | "details" | "person";

export function OrganizationDetailView({
  organization: org,
}: {
  readonly organization: OrganizationDetail;
}) {
  const id = useId();
  const viewer = useViewer();
  const owner = viewer.role === "owner";
  const mayWrite = strongest(viewer, "clients") === "write";
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [domainError, setDomainError] = useState<string | null>(null);
  const [domain, setDomain] = useState("");
  const [open, setOpen] = useState<Open>(null);
  const archived = org.archived_at !== null;

  /** Every change: run it, show its message (`onError`), read the page again. */
  const run = async (
    action: () => Promise<Result>,
    after?: () => void,
    onError: (message: string | null) => void = setError,
  ): Promise<void> => {
    setBusy(true);
    onError(null);
    try {
      const result = await action();
      if (!result.ok) {
        onError(result.error.message);
        return;
      }
      after?.();
      router.refresh();
    } catch {
      onError(tr("Connection failed. Try again."));
    } finally {
      setBusy(false);
    }
  };

  const remove = () => {
    const ok = window.confirm(
      tr("Delete {name}? The people stay, without an organization; the domains are deleted.", {
        name: org.name,
      }),
    );
    if (!ok) return;
    void (async () => {
      setBusy(true);
      setError(null);
      try {
        const result = await deleteOrganization(org.id);
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        router.push("/contactos?tab=organizacoes");
      } catch {
        setError(tr("Connection failed. Try again."));
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <div data-testid="organization-detail" className="space-y-6">
      <div className="space-y-3">
        <Link
          href="/contactos?tab=organizacoes"
          className="text-text-muted hover:text-text text-sm"
        >
          {tr("← Organizations")}
        </Link>
        <PageHeader
          title={org.name}
          description={`${ORG_KIND_LABEL[org.kind]}${archived ? tr(" · archived", undefined, "organization") : ""}`}
        />
        {org.phone || org.website ? (
          <div className="flex flex-wrap gap-2">
            {org.phone ? (
              <a href={telHref(org.phone)} className={BUTTON}>
                <NavIcon name="phone" className="text-teal size-4" />
                {org.phone}
              </a>
            ) : null}
            {org.website ? (
              <a href={org.website} target="_blank" rel="noopener noreferrer" className={BUTTON}>
                {org.website.replace(/^https?:\/\//, "")}
              </a>
            ) : null}
          </div>
        ) : null}
      </div>

      {error === null || open !== null ? null : (
        <p role="alert" className="text-danger text-sm">
          {error}
        </p>
      )}

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <section aria-labelledby={`${id}-people`} className="min-w-0 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <SectionLabel id={`${id}-people`}>
              {tr("People ({count})", { count: org.people.length })}
            </SectionLabel>
            {owner ? (
              <button
                type="button"
                className={open === "person" ? BUTTON_QUIET : BUTTON_PRIMARY}
                aria-expanded={open === "person"}
                onClick={() => {
                  setError(null);
                  setOpen((current) => (current === "person" ? null : "person"));
                }}
              >
                {open === "person" ? tr("Cancel") : tr("New person")}
              </button>
            ) : null}
          </div>
          {open === "person" ? (
            <ContactForm
              label={tr("New person at {name}", { name: org.name })}
              organizations={null}
              initial={{ organization_id: org.id }}
              submitLabel={tr("Create")}
              busy={busy}
              error={error}
              onCancel={() => setOpen(null)}
              onSubmit={(values) =>
                void run(
                  () => createContact({ ...values, organization_id: org.id }),
                  () => setOpen(null),
                )
              }
            />
          ) : null}
          {org.people.length === 0 ? (
            <p className="text-text-muted text-sm">
              {tr(
                "No one in this organization. Create a person here, or pick the organization on someone's page.",
              )}
            </p>
          ) : (
            <ul className="divide-border divide-y" data-testid="organization-people">
              {org.people.map((person) => (
                <li key={person.id} className="flex items-center gap-2 py-2">
                  <div className="min-w-0 flex-1">
                    <Link
                      href={`/contactos/${person.id}`}
                      className="text-text hover:text-teal font-medium"
                    >
                      {person.name}
                    </Link>
                    {person.archived ? (
                      <span className="text-text-muted text-xs">
                        {" "}
                        {tr("· archived", undefined, "person")}
                      </span>
                    ) : null}
                    {person.job_title ? (
                      <p className="text-text-muted truncate text-sm">{person.job_title}</p>
                    ) : null}
                  </div>
                  {person.phones[0] ? (
                    <a
                      href={telHref(person.phones[0])}
                      className={TAP}
                      aria-label={tr("Call {name}", { name: person.name })}
                      title={person.phones[0]}
                    >
                      <NavIcon name="phone" className="text-teal size-5" />
                    </a>
                  ) : null}
                  {person.email ? (
                    <a
                      href={`mailto:${person.email}`}
                      className={TAP}
                      aria-label={tr("Write to {name}", { name: person.name })}
                      title={person.email}
                    >
                      <NavIcon name="correio" className="text-teal size-5" />
                    </a>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        <aside className="min-w-0 space-y-6">
          <section aria-labelledby={`${id}-domains`} className="space-y-2">
            <SectionLabel id={`${id}-domains`}>
              {tr("Email domains ({count})", { count: org.domains.length })}
            </SectionLabel>
            <p className="text-text-muted text-xs">
              {tr(
                "Anyone writing from one of these domains belongs to this organization. Webmail (gmail.com, sapo.pt…) does not count.",
              )}
            </p>
            {org.domains.length > 0 ? (
              <ul className="divide-border divide-y" data-testid="organization-domains">
                {org.domains.map((name) => (
                  <li key={name} className="flex items-center justify-between gap-2 py-1">
                    <span className="text-text text-sm">{name}</span>
                    {owner ? (
                      <button
                        type="button"
                        className={ROW_ACTION}
                        disabled={busy}
                        aria-label={tr("Remove {name}", { name })}
                        onClick={() =>
                          void run(
                            () => removeOrganizationDomain(org.id, name),
                            undefined,
                            setDomainError,
                          )
                        }
                      >
                        {tr("Remove")}
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
            {owner ? (
              <form
                aria-label={tr("Add domain")}
                className="flex gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (domain.trim().length === 0) return;
                  void run(
                    () => addOrganizationDomain(org.id, domain),
                    () => setDomain(""),
                    setDomainError,
                  );
                }}
              >
                <input
                  className={cx(FIELD, "min-w-0 flex-1")}
                  aria-label={tr("Domain")}
                  placeholder={tr("example.com")}
                  inputMode="url"
                  autoComplete="off"
                  value={domain}
                  onChange={(e) => setDomain(e.target.value)}
                />
                <button type="submit" className={BUTTON} disabled={busy}>
                  {tr("Add", undefined, "join")}
                </button>
              </form>
            ) : null}
            {domainError === null ? null : (
              <p role="alert" className="text-danger text-sm">
                {domainError}
              </p>
            )}
          </section>

          <section aria-labelledby={`${id}-details`} className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <SectionLabel id={`${id}-details`}>{tr("Details")}</SectionLabel>
              {open === "details" || !mayWrite ? null : (
                <button
                  type="button"
                  className={ROW_ACTION}
                  disabled={busy}
                  onClick={() => {
                    setError(null);
                    setOpen("details");
                  }}
                >
                  {tr("Edit")}
                </button>
              )}
            </div>
            {open === "details" ? (
              <OrganizationForm
                label={tr("Edit {name}", { name: org.name })}
                initial={{
                  name: org.name,
                  kind: org.kind,
                  tax_id: org.tax_id ?? "",
                  website: org.website ?? "",
                  phone: org.phone ?? "",
                  notes_md: org.notes_md ?? "",
                  tags: [...org.tags],
                }}
                submitLabel={tr("Save")}
                busy={busy}
                error={error}
                onCancel={() => setOpen(null)}
                onSubmit={(values) =>
                  void run(
                    () => updateOrganization(org.id, values),
                    () => setOpen(null),
                  )
                }
              />
            ) : (
              <dl className="space-y-2 text-sm">
                <Detail term={tr("Tax ID")} value={org.tax_id} />
                <Detail term={tr("Website")} value={org.website} />
                <Detail term={tr("Phone")} value={org.phone} />
                <Detail term={tr("Notes")} value={org.notes_md} multiline />
                <Detail
                  term={tr("Tags")}
                  value={org.tags.length > 0 ? org.tags.join(", ") : null}
                />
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
                  onClick={() => void run(() => setOrganizationArchived(org.id, !archived))}
                >
                  {archived ? tr("Reactivate") : tr("Archive")}
                </button>
                <button type="button" className={BUTTON} disabled={busy} onClick={remove}>
                  {tr("Delete organization")}
                </button>
              </section>
              <p className="text-text-muted text-xs">
                {tr(
                  "Deleting removes the organization and its domains; the people stay, without an organization.",
                )}
              </p>
            </>
          ) : null}
        </aside>
      </div>
    </div>
  );
}

function Detail({
  term,
  value,
  multiline = false,
}: {
  term: string;
  value: string | null;
  multiline?: boolean;
}) {
  return (
    <div>
      <dt className="text-text-muted text-xs">{term}</dt>
      <dd className={cx("text-text", multiline && "whitespace-pre-line")}>
        {value ?? <span className="text-text-muted">—</span>}
      </dd>
    </div>
  );
}
