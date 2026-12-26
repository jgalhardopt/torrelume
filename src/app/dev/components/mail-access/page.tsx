"use client";

/**
 * Gallery for the owner's side of Atlas's mail windows (ADR-0026 A3): the decision page, the
 * Aprovações row, Correio's "O Atlas e o correio" and Sentinela's "Correio do Atlas", over sample
 * data with stub actions (nothing here reaches the server).
 */
import { MailDecision } from "@/components/mail-access/MailDecision";
import { MailRequestsList } from "@/components/mail-access/MailRequestsList";
import { AtlasAccessPanel } from "@/components/mail/AtlasAccessPanel";
import { MailAccessPanel } from "@/components/sentinel/MailAccessPanel";
import { PageContainer, PageHeader } from "@/components/ui";
import type { AtlasMailState, MailGrantView } from "@/lib/mail/atlas-access";

const NOW = new Date();
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();
const GMAIL = "30000000-0000-4000-8000-000000000001";
const HOST = "30000000-0000-4000-8000-000000000002";

const REQUEST: MailGrantView = {
  id: "40000000-0000-4000-8000-000000000001",
  status: "pending",
  scope: "content",
  minutes: 30,
  reason: "Alex asked for a summary of what the accountant sent this week.",
  openedBy: "atlas",
  requestedAt: at(-2),
  pendingUntil: at(13),
  decidedVia: null,
  decidedAt: null,
  openedAt: null,
  expiresAt: null,
  closedAt: null,
  closedReason: null,
  accounts: [{ id: GMAIL, label: "Gmail", email: "alex@example.com" }],
  headersListed: 0,
  bodiesRead: 0,
  draftsSaved: 0,
};

const WINDOW: MailGrantView = {
  ...REQUEST,
  id: "40000000-0000-4000-8000-000000000002",
  status: "open",
  scope: "headers",
  openedBy: "owner",
  reason: null,
  openedAt: at(-10),
  expiresAt: at(20),
  accounts: [{ id: HOST, label: "Example Studio", email: "alex@example.test" }],
  headersListed: 12,
  bodiesRead: 0,
};

const STATE: AtlasMailState = {
  hasMailKey: true,
  accounts: [
    { id: GMAIL, label: "Gmail", email: "alex@example.com", allowed: true },
    { id: HOST, label: "Example Studio", email: "alex@example.test", allowed: true },
    {
      id: "30000000-0000-4000-8000-000000000003",
      label: "Studio",
      email: "a@studio.example",
      allowed: false,
    },
  ],
  windows: [WINDOW],
  pending: REQUEST,
};

const stub = async () => ({ ok: true as const });
const ACCESS = {
  load: async () => ({ ok: true as const, state: STATE }),
  setAccess: stub,
  open: async () => ({ ok: true as const, grantId: "x", expiresAt: at(30) }),
  close: stub,
};

export default function MailAccessGallery() {
  return (
    <PageContainer>
      <PageHeader title="Atlas and mail (gallery)" description="Sample data." />
      <MailRequestsList requests={[REQUEST]} />
      <MailDecision
        request={REQUEST}
        now={NOW.toISOString()}
        actions={{
          decide: async () => ({ ok: true as const, status: "open" as const, expiresAt: at(30) }),
          close: stub,
        }}
      />
      <AtlasAccessPanel actions={ACCESS} />
      <MailAccessPanel
        now={NOW}
        close={stub}
        onChanged={() => undefined}
        data={{
          state: STATE,
          uses: [
            {
              id: 3,
              at: at(-1),
              accountLabel: "Gmail",
              action: "list",
              messages: 0,
              outcome: "refused",
              reason: "not_mail_key",
              repeats: 4,
              fromAtlas: false,
            },
            {
              id: 2,
              at: at(-5),
              accountLabel: "Example Studio",
              action: "list",
              messages: 12,
              outcome: "allowed",
              reason: null,
              repeats: 0,
              fromAtlas: true,
            },
            {
              id: 1,
              at: at(-6),
              accountLabel: "Example Studio",
              action: "body",
              messages: 0,
              outcome: "refused",
              reason: "scope_headers_only",
              repeats: 0,
              fromAtlas: true,
            },
          ],
        }}
      />
    </PageContainer>
  );
}
