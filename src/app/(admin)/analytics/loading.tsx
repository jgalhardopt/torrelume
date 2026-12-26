import { tr } from "@/i18n/pages";
import { PageContainer, Skeleton } from "@/components/ui";

/** The shape of Analítica while it loads: a title, then what fills the page. */
export default function AnaliticaLoading() {
  return (
    <PageContainer>
      <Skeleton className="max-w-xs" label={tr("Loading Analytics")} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Skeleton variant="block" height="8rem" label={tr("Loading the analytics")} />
        <Skeleton variant="block" height="8rem" label={tr("Loading the analytics")} />
      </div>
      <Skeleton variant="table-rows" rows={5} columns={4} label={tr("Loading the analytics")} />
    </PageContainer>
  );
}
