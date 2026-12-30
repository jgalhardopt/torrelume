"use client";

/**
 * ADR-0027 — `/contactos`: everyone torrelume knows ("Pessoas") and the organisations
 * they belong to ("Organizações"), one tab each (`?tab=organizacoes`, so the back button and a
 * link keep it).
 *
 * Phone first: one row per person, the name opens their page, and the phone and the email are
 * one tap (`tel:` / `mailto:`) at the end of the row. The search runs in the browser over the rows
 * the page read (name, email, phone, organisation, job title, tag; accents ignored), so it answers
 * as the owner types. The filter shows the active ones by default; archived ones are a chip away.
 *
 * The page renders the loading state (`loading.tsx`) and the failed read (`ErrorState`); this
 * component renders the empty list, the no-match list and the full list.
 */
import { tr } from "@/i18n/crm";
import { useViewer } from "@/components/people/viewer-context";
import { strongest } from "@/lib/people/viewer";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

import { createContact, createOrganization } from "@/actions/contacts";
import type { DirectoryContact, DirectoryOrganization } from "@/actions/contacts";
import { NavIcon } from "@/components/shell/nav-icons";
import { BUTTON, BUTTON_PRIMARY, BUTTON_QUIET, Chip, cx, EmptyState, FIELD } from "@/components/ui";
import { contactMatches, organizationMatches } from "@/lib/crm/directory";
import { ORG_KIND_LABEL } from "@/lib/crm/labels";
import { telHref } from "@/lib/crm/normalise";
import { formatDateShort } from "@/lib/format";

import { ContactForm, type ContactFormValues } from "./ContactForm";
import { ContactImport } from "./ContactImport";
import { OrganizationForm, type OrganizationFormValues } from "./OrganizationForm";

export type DirectoryTab = "pessoas" | "organizacoes";
type Filter = "active" | "archived" | "all";

const FILTER_LABEL: Readonly<Record<Filter, string>> = {
  active: tr("Active"),
  archived: tr("Archived"),
  all: tr("All"),
};

const keeps = (filter: Filter, archived: boolean): boolean =>
  filter === "all" || (filter === "archived" ? archived : !archived);

/** A one-tap action at the end of a row: 44 px under a finger, the icon alone. */
const TAP = cx(BUTTON_QUIET, "px-2");

export interface ContactsDirectoryProps {
  readonly tab: DirectoryTab;
  readonly contacts: readonly DirectoryContact[];
  readonly organizations: readonly DirectoryOrganization[];
  /** The list stopped at the read limit. */
  readonly truncated?: boolean;
  readonly initialQuery?: string;
  /** Calling code of the numbers without one, for the import (`DEFAULT_PHONE_COUNTRY`). */
  readonly phoneCountry?: string;
  /** For tests and the gallery: the instant "this year" is measured from. */
  readonly now?: Date;
}

export function ContactsDirectory({
  tab,
  contacts,
  organizations,
  truncated = false,
  initialQuery = "",
  phoneCountry,
  now,
}: ContactsDirectoryProps) {
  const viewer = useViewer();
  const owner = viewer.role === "owner";
  // Another person adds people inside a project: a card in no project is nobody's but the owner's.
  const mayCreate = owner || (tab === "organizacoes" && strongest(viewer, "clients") === "write");
  const router = useRouter();
  const [query, setQuery] = useState(initialQuery);
  const [filter, setFilter] = useState<Filter>("active");
  const [creating, setCreating] = useState(false);
  /** "Importar": a Google CSV or vCard file, previewed before anything is written. */
  const [importing, setImporting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const people = tab === "pessoas";

  const shownContacts = useMemo(
    () => contacts.filter((c) => keeps(filter, c.archived) && contactMatches(c, query)),
    [contacts, query, filter],
  );
  const shownOrgs = useMemo(
    () => organizations.filter((o) => keeps(filter, o.archived) && organizationMatches(o, query)),
    [organizations, query, filter],
  );

  const activeOrgs = useMemo(
    () => organizations.filter((o) => !o.archived).map(({ id, name }) => ({ id, name })),
    [organizations],
  );

  const total = people ? contacts.length : organizations.length;
  const shown = people ? shownContacts.length : shownOrgs.length;

  const submitContact = async (values: ContactFormValues) => {
    setBusy(true);
    setError(null);
    try {
      const result = await createContact(values);
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      router.push(`/contactos/${result.id}`);
    } catch {
      setError(tr("Connection failed. Try again."));
    } finally {
      setBusy(false);
    }
  };

  const submitOrg = async (values: OrganizationFormValues) => {
    setBusy(true);
    setError(null);
    try {
      const result = await createOrganization(values);
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      router.push(`/contactos/organizacoes/${result.id}`);
    } catch {
      setError(tr("Connection failed. Try again."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="contacts-directory" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <nav aria-label={tr("People or organizations")} className="flex gap-2">
          <Chip
            href="/contactos"
            selected={people}
            count={contacts.filter((c) => !c.archived).length}
          >
            {tr("People")}
          </Chip>
          <Chip
            href="/contactos?tab=organizacoes"
            selected={!people}
            count={organizations.filter((o) => !o.archived).length}
          >
            {tr("Organizations")}
          </Chip>
        </nav>
        <div className="flex flex-wrap gap-2">
          {owner && people && !creating ? (
            <button
              type="button"
              className={BUTTON}
              aria-expanded={importing}
              onClick={() => setImporting((open) => !open)}
            >
              {importing ? tr("Close import") : tr("Import")}
            </button>
          ) : null}
          {importing || !mayCreate ? null : (
            <button
              type="button"
              className={creating ? BUTTON : BUTTON_PRIMARY}
              aria-expanded={creating}
              onClick={() => {
                setError(null);
                setCreating((open) => !open);
              }}
            >
              {creating ? tr("Cancel") : people ? tr("New person") : tr("New organization")}
            </button>
          )}
        </div>
      </div>

      {importing && people ? (
        <ContactImport
          phoneCountry={phoneCountry}
          onClose={() => setImporting(false)}
          onImported={() => router.refresh()}
        />
      ) : null}

      {creating ? (
        people ? (
          <ContactForm
            label={tr("New person")}
            organizations={activeOrgs}
            submitLabel={tr("Create")}
            busy={busy}
            error={error}
            onSubmit={(values) => void submitContact(values)}
            onCancel={() => setCreating(false)}
          />
        ) : (
          <OrganizationForm
            label={tr("New organization")}
            submitLabel={tr("Create")}
            busy={busy}
            error={error}
            onSubmit={(values) => void submitOrg(values)}
            onCancel={() => setCreating(false)}
          />
        )
      ) : null}

      {total === 0 ? (
        <EmptyState
          framed
          title={people ? tr("No people yet.") : tr("No organizations yet.")}
          description={
            people
              ? owner
                ? tr(
                    "Add clients, suppliers and decision makers; or add them from a project, under People.",
                  )
                : tr(
                    "The people of your projects show up here. Add them in a project, under People.",
                  )
              : tr("An organization groups a company's people and its email domains.")
          }
          action={
            creating || !mayCreate ? undefined : (
              <button type="button" className={BUTTON_PRIMARY} onClick={() => setCreating(true)}>
                {people ? tr("New person") : tr("New organization")}
              </button>
            )
          }
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              aria-label={people ? tr("Search people") : tr("Search organizations")}
              placeholder={
                people
                  ? tr("Name, email, phone or organization")
                  : tr("Name, domain, tax ID or tag")
              }
              className={cx(FIELD, "min-w-0 flex-[1_1_16rem]")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div role="group" aria-label={tr("Show")} className="flex gap-2">
              {(Object.keys(FILTER_LABEL) as Filter[]).map((option) => (
                <Chip key={option} selected={filter === option} onClick={() => setFilter(option)}>
                  {FILTER_LABEL[option]}
                </Chip>
              ))}
            </div>
          </div>

          {shown === 0 ? (
            <EmptyState
              title={
                query.trim().length > 0
                  ? tr('Nothing matches "{value}".', { value: query.trim() })
                  : filter === "archived"
                    ? tr("Nothing archived.")
                    : tr("Nothing active.")
              }
              description={
                query.trim().length > 0 && filter !== "all"
                  ? tr("Search only covers the {value} ones.", {
                      value: FILTER_LABEL[filter].toLowerCase(),
                    })
                  : undefined
              }
              action={
                <button
                  type="button"
                  className={BUTTON}
                  onClick={() => {
                    setQuery("");
                    setFilter("all");
                  }}
                >
                  {tr("View all")}
                </button>
              }
            />
          ) : people ? (
            <ul aria-label={tr("People")} className="divide-border border-border divide-y border-y">
              {shownContacts.map((contact) => (
                <ContactRow key={contact.id} contact={contact} now={now} />
              ))}
            </ul>
          ) : (
            <ul
              aria-label={tr("Organizations")}
              className="divide-border border-border divide-y border-y"
            >
              {shownOrgs.map((org) => (
                <OrganizationRow key={org.id} org={org} />
              ))}
            </ul>
          )}
          {truncated && people ? (
            <p className="text-text-muted text-xs">
              {tr("The list shows the first 1000 people by name.")}
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

function ContactRow({ contact, now }: { contact: DirectoryContact; now?: Date }) {
  const phone = contact.phones[0];
  const email = contact.emails[0]?.email;
  const sub = [contact.job_title, contact.organization?.name].filter(Boolean).join(" · ");
  return (
    <li data-testid="contact-row" className="flex items-center gap-2 py-2">
      <div className="min-w-0 flex-1">
        <p className="flex items-baseline gap-2">
          <Link
            href={`/contactos/${contact.id}`}
            className="text-text hover:text-teal truncate font-medium"
          >
            {contact.name}
          </Link>
          {contact.archived ? (
            <span className="text-text-muted text-xs">{tr("archived", undefined, "contact")}</span>
          ) : null}
          {/* Someone Atlas added (by voice or Telegram), for the owner to check. */}
          {contact.created_by === "atlas" ? (
            <span className="text-orange text-xs">{tr("by Atlas", undefined, "author")}</span>
          ) : null}
        </p>
        {sub ? <p className="text-text-muted truncate text-sm">{sub}</p> : null}
        <p className="text-text-muted text-xs">
          {contact.last_contact_at === null
            ? tr("No conversations")
            : tr("Last conversation {last_contact_at}", {
                last_contact_at: formatDateShort(contact.last_contact_at, now),
              })}
        </p>
      </div>
      {phone ? (
        <a
          href={telHref(phone)}
          className={TAP}
          aria-label={tr("Call {name}", { name: contact.name })}
          title={phone}
        >
          <NavIcon name="phone" className="text-teal size-5" />
        </a>
      ) : null}
      {email ? (
        <a
          href={`mailto:${email}`}
          className={TAP}
          aria-label={tr("Write to {name}", { name: contact.name })}
          title={email}
        >
          <NavIcon name="correio" className="text-teal size-5" />
        </a>
      ) : null}
    </li>
  );
}

function OrganizationRow({ org }: { org: DirectoryOrganization }) {
  const sub = [
    ORG_KIND_LABEL[org.kind],
    org.domains.join(", "),
    org.people === 1 ? tr("1 person") : tr("{n} people", { n: org.people }),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <li data-testid="organization-row" className="py-2">
      <p className="flex items-baseline gap-2">
        <Link
          href={`/contactos/organizacoes/${org.id}`}
          className="text-text hover:text-teal truncate font-medium"
        >
          {org.name}
        </Link>
        {org.archived ? (
          <span className="text-text-muted text-xs">
            {tr("archived", undefined, "organization")}
          </span>
        ) : null}
      </p>
      <p className="text-text-muted truncate text-sm">{sub}</p>
    </li>
  );
}
