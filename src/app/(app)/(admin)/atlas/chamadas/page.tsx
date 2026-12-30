import { tr } from "@/i18n/atlas";
import type { Metadata } from "next";
import Link from "next/link";

import { listAtlasCalls } from "@/actions/atlas-calls";
import { CallsList } from "@/components/atlas/calls/CallsList";
import { atlasSetup } from "@/lib/atlas/configured";
import { BUTTON, BUTTON_QUIET, ErrorState, PageContainer, PageHeader } from "@/components/ui";

export const metadata: Metadata = {
  title: tr("Calls with Atlas"),
  robots: { index: false, follow: false },
};

// Cookies decide what RLS returns (admin only), and a call may have just ended: never static.
export const dynamic = "force-dynamic";

/**
 * ADR-0029 D5 — "Chamadas": the calls with Atlas, newest first. `(admin)/layout`
 * already gated the route; the action checks the admin again and reads under RLS.
 */
export default async function AtlasCallsPage() {
  const result = await listAtlasCalls();
  return (
    <PageContainer>
      <PageHeader
        title={tr("Calls")}
        description={tr(
          "Voice calls with Atlas: when, how long, what they cost and what got done.",
        )}
        actions={
          <Link href="/atlas" className={BUTTON_QUIET}>
            {tr("Back to Atlas")}
          </Link>
        }
      />
      {result.ok ? (
        <CallsList
          calls={result.calls}
          truncated={result.truncated}
          voiceSetUp={atlasSetup().voice}
        />
      ) : (
        <ErrorState
          framed
          title={tr("Could not load the calls.")}
          description={result.error.message}
          action={
            <Link className={BUTTON} href="/atlas/chamadas">
              {tr("Try again")}
            </Link>
          }
        />
      )}
    </PageContainer>
  );
}
