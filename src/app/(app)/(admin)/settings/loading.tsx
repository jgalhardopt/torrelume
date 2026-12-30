import { tr } from "@/i18n/pages";
import { PageContainer, Skeleton } from "@/components/ui";

/** The shape of Definições while it loads: a title, then what fills the page. */
export default function DefinicoesLoading() {
  return (
    <PageContainer>
      <Skeleton className="max-w-xs" label={tr("Loading Settings")} />
      <Skeleton variant="block" height="10rem" label={tr("Loading the settings")} />
      <Skeleton variant="block" height="10rem" label={tr("Loading the settings")} />
    </PageContainer>
  );
}
