import { tr } from "@/i18n/atlas";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { getAtlasCall } from "@/actions/atlas-calls";
import { CallDetail } from "@/components/atlas/calls/CallDetail";
import { BUTTON, ErrorState, PageContainer } from "@/components/ui";

export const metadata: Metadata = {
  title: tr("Call with Atlas"),
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

/**
 * ADR-0029 D5, A1 (4): one call: summary, transcript, tools, cost, limits, and
 * "Apagar chamada". An id that is not a uuid, or a call no longer there, is a 404.
 */
export default async function AtlasCallPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await getAtlasCall(id);
  if (!result.ok && result.error.code === "not_found") notFound();

  return (
    <PageContainer>
      {result.ok ? (
        <CallDetail call={result.call} />
      ) : (
        <ErrorState
          framed
          title={tr("Could not load this call.")}
          description={result.error.message}
          action={
            <Link className={BUTTON} href={`/atlas/chamadas/${encodeURIComponent(id)}`}>
              {tr("Try again")}
            </Link>
          }
        />
      )}
    </PageContainer>
  );
}
