import { StatusPill } from "@/components/ui";
import type { Enums } from "@/lib/db/types";

type AtlasVerdict = Enums<"atlas_verdict">;

/** A verdict is a status, so it is the shared pill (critical = terracotta, notify = orange). */
export function VerdictBadge({ verdict }: { readonly verdict: AtlasVerdict }) {
  return <StatusPill kind="verdict" status={verdict} />;
}
