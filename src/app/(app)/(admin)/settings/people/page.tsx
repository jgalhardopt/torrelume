import { tr } from "@/i18n/people";
import type { Metadata } from "next";
import Link from "next/link";

import { AtlasMoneyPanel } from "@/components/people/AtlasMoneyPanel";
import { PeoplePanel } from "@/components/people/PeoplePanel";
import { BUTTON, PageContainer, PageHeader } from "@/components/ui";
import { loadDirectory } from "@/lib/people/load-directory";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: tr("People"),
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

/** Whether a live key of Atlas may read money; null when Atlas has no key, and there is nothing to switch. */
async function atlasReadsMoney(): Promise<boolean | null> {
  const supabase = await createClient();
  const { data: atlas } = await supabase
    .from("agents")
    .select("id")
    .eq("slug", "atlas")
    .maybeSingle();
  if (atlas === null) return null;
  const { data } = await supabase
    .from("api_keys")
    .select("scopes")
    .eq("agent_id", atlas.id)
    .is("mandate_id", null)
    .is("revoked_at", null);
  return data === null || data.length === 0
    ? null
    : data.some((key) => key.scopes.includes("money:read"));
}

/** Who else may sign in, and what each of them may open (ADR-0032). The group's layout gates it. */
export default async function PeoplePage() {
  const [directory, atlasMoney] = await Promise.all([loadDirectory(), atlasReadsMoney()]);
  return (
    <PageContainer>
      <PageHeader
        title={tr("People")}
        description={tr("Who else works here, and what each of them may open. You see everything.")}
        actions={
          <Link href="/settings" className={BUTTON}>
            {tr("All settings")}
          </Link>
        }
      />
      <PeoplePanel directory={directory} />
      {atlasMoney === null ? null : <AtlasMoneyPanel initial={atlasMoney} />}
    </PageContainer>
  );
}
