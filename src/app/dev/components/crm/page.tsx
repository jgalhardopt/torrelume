"use client";

/**
 * Gallery for Pessoas, Conversas and "Registar chamada" with sample data. Nothing is
 * written: the sections get fixed rows; "Guardar" in the form would call the real action, so the
 * gallery's form is shown with no project people to tick and is for looking at only.
 */
import { PageContainer } from "@/components/ui";
import type { ConversationRow, ProjectPerson } from "@/actions/crm";
import { LogInteractionForm } from "@/components/crm/LogInteractionForm";
import { ProjectConversations } from "@/components/crm/ProjectConversations";
import { ProjectPeople } from "@/components/crm/ProjectPeople";

const PROJECT = "10000000-0000-4000-8000-00000000c0de";

const PEOPLE: ProjectPerson[] = [
  {
    contact_id: "20000000-0000-4000-8000-000000000001",
    name: "Tomas Vidal",
    job_title: "Gerente",
    organization: { id: "o1", name: "Fennimoor Ferries" },
    phones: ["+351 912 345 678"],
    emails: [{ email: "tomas@fennimoor.example", is_primary: true }],
    role: "client",
    is_primary: true,
    archived: false,
  },
  {
    contact_id: "20000000-0000-4000-8000-000000000002",
    name: "Clara Nunes",
    job_title: "TOC",
    organization: null,
    phones: [],
    emails: [{ email: "clara@accounts.example", is_primary: true }],
    role: "accountant",
    is_primary: false,
    archived: false,
  },
];

const base: Omit<ConversationRow, "id" | "kind" | "occurred_at"> = {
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
  people: [],
};

const TALKS: ConversationRow[] = [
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
    people: [{ id: PEOPLE[0]!.contact_id, name: "Tomas Vidal" }],
  },
  {
    ...base,
    id: "t2",
    kind: "call",
    direction: "in",
    occurred_at: "2026-12-08T16:40:00Z",
    outcome: "voicemail",
    source: "atlas",
    created_by: "atlas",
    ai_summary_md:
      "Subject: November invoices\nDiscussed: asked for the company's tax number.\nNext step: send the tax number.",
    people: [{ id: PEOPLE[1]!.contact_id, name: "Clara Nunes" }],
  },
  {
    ...base,
    id: "t3",
    kind: "visit",
    occurred_at: "2026-12-02T09:30:00Z",
    duration_min: 90,
    summary_md: "Inspected the facade with the contractor.",
  },
];

export default function CrmGalleryPage() {
  return (
    <PageContainer>
      <h1 className="text-xl font-semibold">People and conversations</h1>
      <p className="text-text-muted text-sm">Sample data; nothing is saved. /dev/components/crm</p>
      <div className="mt-6 grid gap-8 lg:grid-cols-2">
        <div className="space-y-8">
          <ProjectPeople
            projectId={PROJECT}
            people={PEOPLE}
            load="ready"
            loadError={null}
            onReload={async () => {}}
          />
          <ProjectConversations
            projectId={PROJECT}
            people={PEOPLE}
            loadConversations={async () => ({
              ok: true,
              conversations: TALKS,
              events: [
                {
                  id: "e1",
                  title: "Site meeting",
                  starts_at: "2026-12-05T10:00:00Z",
                  ends_at: "2026-12-05T11:00:00Z",
                  all_day: false,
                  location: "Riverside",
                },
              ],
            })}
          />
        </div>
        <div>
          <h2 className="mb-2 text-sm font-medium">Log a call (form open)</h2>
          <LogInteractionForm
            projectId={PROJECT}
            people={PEOPLE}
            onSaved={() => {}}
            onCancel={() => {}}
          />
        </div>
      </div>
    </PageContainer>
  );
}
