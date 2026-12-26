/**
 * ADR-0026 D2 — Atlas's mail request on the Aprovações page. Not an `approvals` row
 * (the Agent API's approve route refuses a mail grant, fact 2 of the ADR), so it is listed on its
 * own above the approvals, one line per request, linking to `/approvals/mail/<id>` where the owner
 * decides with a fresh code. Server-renderable: nothing to click but the link.
 */
import { tr } from "@/i18n/mail";
import Link from "next/link";

import { BUTTON_PRIMARY, MetaGroup, MetaText } from "@/components/ui";
import {
  accountsLine,
  clock,
  minutesLabel,
  SCOPE_WORDS,
  type MailGrantView,
} from "@/lib/mail/atlas-access";

export interface MailRequestsListProps {
  readonly requests: readonly MailGrantView[];
}

export function MailRequestsList({ requests }: MailRequestsListProps) {
  if (requests.length === 0) return null;
  return (
    <section
      aria-labelledby="mail-requests-title"
      className="space-y-3"
      data-testid="mail-requests"
    >
      <h2 id="mail-requests-title" className="text-text text-base font-semibold">
        {tr("Mail: Atlas asks to read")}
      </h2>
      <ul className="space-y-3">
        {requests.map((r) => (
          <li
            key={r.id}
            className="panel rounded-panel border-terracotta/40 flex flex-wrap items-center gap-3 border p-4"
            data-testid="mail-request-row"
          >
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-text text-sm">
                {accountsLine(r.accounts)}:{" "}
                <span className={r.scope === "content" ? "text-terracotta font-medium" : undefined}>
                  {SCOPE_WORDS[r.scope]}
                </span>
                , {minutesLabel(r.minutes)}
              </p>
              <MetaGroup>
                <MetaText label={tr("requested at")}>{clock(r.requestedAt)}</MetaText>
                <MetaText label={tr("expires at")}>{clock(r.pendingUntil)}</MetaText>
              </MetaGroup>
            </div>
            <Link className={BUTTON_PRIMARY} href={`/approvals/mail/${r.id}`}>
              {tr("Decide")}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
