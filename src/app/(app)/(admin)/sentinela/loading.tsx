import { tr } from "@/i18n/sentinel";
import { PageContainer, Skeleton } from "@/components/ui";

/** The shape of Sentinela while it loads: a title, then what fills the page. */
export default function SentinelaLoading() {
  return (
    <PageContainer>
      <Skeleton className="max-w-xs" label={tr("Loading Sentinel")} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Skeleton
          variant="block"
          height="8rem"
          label={tr("Loading Sentinel", undefined, "article")}
        />
        <Skeleton
          variant="block"
          height="8rem"
          label={tr("Loading Sentinel", undefined, "article")}
        />
      </div>
      <Skeleton
        variant="table-rows"
        rows={5}
        columns={4}
        label={tr("Loading Sentinel", undefined, "article")}
      />
    </PageContainer>
  );
}
