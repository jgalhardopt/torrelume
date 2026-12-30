import { tr } from "@/i18n/common";
import { PageContainer, Skeleton } from "@/components/ui";

/**
 * Loading state for every page but the home page, rendered inside the shared layout's `<main>`.
 * The shape of a page (a title, then rows), not a spinner.
 */
export default function AdminLoading() {
  return (
    <PageContainer>
      <Skeleton lines={1} className="max-w-xs" label={tr("Loading the page")} />
      <Skeleton variant="table-rows" rows={6} columns={4} label={tr("Loading")} />
    </PageContainer>
  );
}
