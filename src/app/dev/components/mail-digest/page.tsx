"use client";

/**
 * Gallery for Definições → Correio · Resumo agendado (ADR-0026 D3), with two accounts
 * opened to Atlas and a few past runs. "Guardar" would call the real action; this page is for looking.
 */
import { MailDigestPanel } from "@/components/settings/MailDigestPanel";
import { PageContainer } from "@/components/ui";

const ACCOUNTS = [
  {
    id: "30000000-0000-4000-8000-000000000001",
    label: "Example Studio",
    email: "alex@example.test",
  },
  { id: "30000000-0000-4000-8000-000000000002", label: "Gmail", email: "alex@gmail.example" },
];

export default function MailDigestGallery() {
  return (
    <PageContainer>
      <MailDigestPanel
        settings={{
          enabled: true,
          account_ids: [ACCOUNTS[0]!.id],
          folders: ["INBOX"],
          times: ["08:15", "18:00"],
          weekdays: [1, 2, 3, 4, 5],
        }}
        accounts={ACCOUNTS}
        runs={[
          { slot_at: "2026-12-10T18:00:00Z", status: "ok", reason: null, total: 7 },
          { slot_at: "2026-12-10T08:15:00Z", status: "partial", reason: "read_failed", total: 12 },
          {
            slot_at: "2026-12-09T18:00:00Z",
            status: "refused",
            reason: "no_mail_key",
            total: null,
          },
        ]}
      />
      <MailDigestPanel
        settings={{
          enabled: false,
          account_ids: [],
          folders: ["INBOX"],
          times: ["08:15"],
          weekdays: [1, 2, 3, 4, 5],
        }}
        accounts={[]}
        runs={[]}
      />
    </PageContainer>
  );
}
