"use client";

/**
 * Gallery for `/contactos` with sample data: the list (people, organisations, empty),
 * a person's page and an organisation's page. Nothing is read; the buttons that write would call
 * the real actions, so this page is for looking at only.
 *
 * "Importar" with a sample snapshot and a stand-in write: pick any Google CSV or vCard
 * file to see the preview; "Importar" answers made-up counts and writes nothing.
 */
import type {
  ContactConversation,
  ContactDetail,
  DirectoryContact,
  DirectoryOrganization,
  OrganizationDetail,
} from "@/actions/contacts";
import { ContactDetailView } from "@/components/crm/ContactDetailView";
import { ContactImport } from "@/components/crm/ContactImport";
import { ContactsDirectory } from "@/components/crm/ContactsDirectory";
import { OrganizationDetailView } from "@/components/crm/OrganizationDetailView";
import { PageContainer } from "@/components/ui";

const NOW = new Date("2026-12-10T15:00:00Z");
const TOMAS = "20000000-0000-4000-8000-000000000001";
const CLARA = "20000000-0000-4000-8000-000000000002";
const FENNIMOOR = "30000000-0000-4000-8000-000000000001";
const P1 = "10000000-0000-4000-8000-00000000c0de";
const P2 = "10000000-0000-4000-8000-00000000c0df";

const CONTACTS: DirectoryContact[] = [
  {
    id: CLARA,
    name: "Clara Nunes",
    job_title: "TOC",
    organization: null,
    phones: [],
    emails: [{ email: "clara@accounts.example", is_primary: true }],
    tags: ["contabilidade"],
    archived: false,
    last_contact_at: "2026-12-08T16:40:00Z",
    created_by: "owner",
  },
  {
    id: "20000000-0000-4000-8000-000000000003",
    name: "Alexandria Montgomery-Featherstonehaugh Vasconcelos",
    job_title: "Director of operations and maintenance",
    organization: { id: FENNIMOOR, name: "Fennimoor Ferries" },
    phones: ["+351 281 000 111"],
    emails: [],
    tags: [],
    archived: false,
    last_contact_at: null,
    created_by: "atlas",
  },
  {
    id: TOMAS,
    name: "Tomas Vidal",
    job_title: "Gerente",
    organization: { id: FENNIMOOR, name: "Fennimoor Ferries" },
    phones: ["+351 912 345 678"],
    emails: [{ email: "tomas@fennimoor.example", is_primary: true }],
    tags: ["client"],
    archived: false,
    last_contact_at: "2026-12-10T10:15:00Z",
    created_by: "owner",
  },
  {
    id: "20000000-0000-4000-8000-000000000004",
    name: "Peter Old",
    job_title: null,
    organization: null,
    phones: ["912 000 000"],
    emails: [],
    tags: [],
    archived: true,
    last_contact_at: "2025-03-01T09:00:00Z",
    created_by: "owner",
  },
];

const ORGS: DirectoryOrganization[] = [
  {
    id: FENNIMOOR,
    name: "Fennimoor Ferries",
    kind: "client",
    tax_id: "PT509999990",
    domains: ["fennimoor.example", "fennimoorferries.example"],
    tags: [],
    archived: false,
    people: 2,
  },
  {
    id: "30000000-0000-4000-8000-000000000002",
    name: "Quillfern Town Council",
    kind: "public_body",
    tax_id: null,
    domains: [],
    tags: [],
    archived: false,
    people: 0,
  },
];

const base: Omit<ContactConversation, "id" | "kind" | "occurred_at"> = {
  direction: null,
  duration_min: null,
  outcome: null,
  subject: null,
  summary_md: null,
  ai_summary_md: null,
  next_step: null,
  next_step_due: null,
  follow_up_task_id: null,
  mail_from: null,
  source: "text",
  created_by: "owner",
  people: [{ id: TOMAS, name: "Tomas Vidal" }],
  project: { id: P1, name: "Fennimoor renovation" },
  follow_up_open: null,
};

const CONTACT: ContactDetail = {
  created_by: "owner",
  id: TOMAS,
  name: "Tomas Vidal",
  job_title: "Gerente",
  organization: { id: FENNIMOOR, name: "Fennimoor Ferries" },
  phones: ["+351 912 345 678", "+351 281 000 222"],
  emails: [
    { email: "tomas@fennimoor.example", is_primary: true },
    { email: "tomas.vidal@gmail.example", is_primary: false },
  ],
  notes_md: "Prefers calls in the morning. Decides together with Ines Porto.",
  tags: ["client", "coast"],
  archived_at: null,
  created_at: "2026-11-02T10:00:00Z",
  projects: [
    { id: P1, name: "Fennimoor renovation", status: "active", role: "client", is_primary: true },
    {
      id: P2,
      name: "Fennimoor new website",
      status: "active",
      role: "decision maker",
      is_primary: false,
    },
  ],
  conversations: [
    {
      ...base,
      id: "t1",
      kind: "call",
      direction: "out",
      occurred_at: "2026-12-10T10:15:00Z",
      duration_min: 12,
      outcome: "connected",
      subject: "Renovation quote",
      summary_md: "Accepts the proposal in principle; wants the work in two phases.",
      next_step: "Send the revised proposal",
      next_step_due: "2026-12-12",
      follow_up_task_id: "task",
      follow_up_open: true,
    },
    {
      ...base,
      id: "t2",
      kind: "meeting",
      occurred_at: "2026-12-03T14:00:00Z",
      duration_min: 60,
      summary_md: "Meeting about the website: wants direct bookings.",
      next_step: "Send examples of websites",
      next_step_due: "2026-12-05",
      project: { id: P2, name: "Fennimoor new website" },
    },
    {
      ...base,
      id: "t3",
      kind: "call",
      direction: "in",
      occurred_at: "2026-11-28T09:30:00Z",
      outcome: "voicemail",
      source: "atlas",
      created_by: "atlas",
      ai_summary_md: "Subject: invoices\nDiscussed: left a message.\nNext step: call back.",
      project: null,
    },
  ],
};

const ORG: OrganizationDetail = {
  id: FENNIMOOR,
  name: "Fennimoor Ferries",
  kind: "client",
  tax_id: "PT509999990",
  website: "https://fennimoor.example",
  phone: "+351 281 000 111",
  notes_md: "Three houses by the fennimoor; the fourth opens in March.",
  tags: ["short-term rental"],
  archived_at: null,
  domains: ["fennimoor.example", "fennimoorferries.example"],
  people: [
    {
      id: TOMAS,
      name: "Tomas Vidal",
      job_title: "Gerente",
      phones: ["+351 912 345 678"],
      email: "tomas@fennimoor.example",
      archived: false,
    },
    {
      id: "20000000-0000-4000-8000-000000000003",
      name: "Alexandria Montgomery",
      job_title: "Operations",
      phones: [],
      email: null,
      archived: false,
    },
  ],
};

function Frame({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section
      id={id}
      data-testid={`gallery-${id}`}
      className="border-border space-y-4 border-t pt-6"
    >
      <h2 className="text-text-muted text-sm">{title}</h2>
      {children}
    </section>
  );
}

/** What torrelume "has" for the import preview. */
const IMPORT_SNAPSHOT = {
  contacts: [
    {
      id: TOMAS,
      name: "Tomas Vidal",
      job_title: null,
      organization_id: null,
      has_notes: false,
      phones: ["+351 912 345 678"],
      emails: ["tomas@fennimoor.example"],
      tags: [],
      created_at: "2026-11-01T10:00:00+00:00",
    },
  ],
  organizations: [{ id: FENNIMOOR, name: "Fennimoor Ferries", domains: ["fennimoor.example"] }],
};

const loadSampleSnapshot = async () => ({ ok: true as const, snapshot: IMPORT_SNAPSHOT });
const fakeApply = async (input: { rows: readonly unknown[] }) => ({
  ok: true as const,
  created: input.rows.length,
  updated: 0,
  skipped: { unchanged: 0, conflict: 0, failed: 0 },
  emailsNotSaved: 0,
});

export default function ContactosGalleryPage() {
  return (
    <PageContainer>
      <h1 className="text-xl font-semibold">Contacts</h1>
      <p className="text-text-muted text-sm">
        Sample data; nothing is read or saved. /dev/components/contactos
      </p>
      <div className="mt-6 space-y-10">
        <Frame id="pessoas" title="List: people">
          <ContactsDirectory tab="pessoas" contacts={CONTACTS} organizations={ORGS} now={NOW} />
        </Frame>
        <Frame id="organizacoes" title="List: organizations">
          <ContactsDirectory
            tab="organizacoes"
            contacts={CONTACTS}
            organizations={ORGS}
            now={NOW}
          />
        </Frame>
        <Frame id="importar" title="Import (sample; saves nothing)">
          <ContactImport
            onClose={() => undefined}
            onImported={() => undefined}
            loadSnapshot={loadSampleSnapshot}
            applyBatch={fakeApply}
          />
        </Frame>
        <Frame id="vazia" title="Empty list">
          <ContactsDirectory tab="pessoas" contacts={[]} organizations={[]} now={NOW} />
        </Frame>
        <Frame id="pessoa" title="A person's page">
          <ContactDetailView
            contact={CONTACT}
            organizations={[{ id: FENNIMOOR, name: "Fennimoor Ferries" }]}
            now={NOW}
          />
        </Frame>
        <Frame id="organizacao" title="An organization's page">
          <OrganizationDetailView organization={ORG} />
        </Frame>
      </div>
    </PageContainer>
  );
}
