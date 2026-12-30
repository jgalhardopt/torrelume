import { tr } from "@/i18n/pages";
import { PageContainer, Skeleton } from "@/components/ui";

/** The shape of Pesquisa while it loads: a title, then what fills the page. */
export default function PesquisaLoading() {
  return (
    <PageContainer>
      <Skeleton className="max-w-xs" label={tr("Loading Search")} />
      <Skeleton variant="block" height="2.25rem" label={tr("Loading the search")} />
      <Skeleton variant="table-rows" rows={5} columns={2} label={tr("Loading the search")} />
    </PageContainer>
  );
}
