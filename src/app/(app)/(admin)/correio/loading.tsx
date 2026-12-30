import { tr } from "@/i18n/mail";
import { PageContainer, Skeleton } from "@/components/ui";

/** ADR-0022 D9 — the shape of Correio while the accounts load. */
export default function CorreioLoading() {
  return (
    <PageContainer>
      <Skeleton className="max-w-xs" label={tr("Loading Mail")} />
      <Skeleton variant="table-rows" rows={8} columns={1} label={tr("Loading accounts")} />
    </PageContainer>
  );
}
