import { tr } from "@/i18n/calendar";
import { PageContainer, Skeleton } from "@/components/ui";

/**
 * ADR-0022 D9 — the shape of Agenda while it loads: a title, the view switch, then the
 * view (a grid or a list; one block stands for either).
 */
export default function AgendaLoading() {
  return (
    <PageContainer>
      <Skeleton className="max-w-xs" label={tr("Loading Calendar")} />
      <Skeleton className="max-w-sm" label={tr("Loading views")} />
      <Skeleton variant="block" height="16rem" label={tr("Loading events")} />
    </PageContainer>
  );
}
