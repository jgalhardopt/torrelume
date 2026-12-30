import { tr } from "@/i18n/atlas";
import { PageContainer, Skeleton } from "@/components/ui";

/** One call while it loads: the title, the numbers, the transcript. */
export default function AtlasCallLoading() {
  return (
    <PageContainer>
      <Skeleton className="max-w-xs" label={tr("Loading the call")} />
      <Skeleton variant="block" height="6rem" label={tr("Loading the call")} />
      <Skeleton lines={6} label={tr("Loading the transcript")} />
    </PageContainer>
  );
}
