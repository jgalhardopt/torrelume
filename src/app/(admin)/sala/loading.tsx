import { tr } from "@/i18n/pages";
import { BLOCK_BODY, Block } from "@/components/sala/Block";
import { PageContainer, PageHeader, Skeleton } from "@/components/ui";

/**
 * The Sala de controlo while its reads are in flight: the same page, each block's panel
 * holding the shape of what is coming (ADR-0022 D9: skeletons, no spinner).
 */
export default function SalaLoading() {
  return (
    <PageContainer aria-busy="true">
      <PageHeader title={tr("Control room")} />
      <div className="wide:grid-cols-2 grid items-start gap-6">
        <div className="flex min-w-0 flex-col gap-6">
          <Block id="waiting" title={tr("Waiting on me")}>
            <div className={`${BLOCK_BODY} px-4`}>
              <Skeleton
                variant="table-rows"
                rows={3}
                columns={2}
                label={tr("Loading what is waiting for you")}
              />
            </div>
          </Block>
          <Block id="mine" title={tr("For me")}>
            <div className={`${BLOCK_BODY} px-4`}>
              <Skeleton
                variant="table-rows"
                rows={5}
                columns={3}
                label={tr("Loading your tasks")}
              />
            </div>
          </Block>
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <Block id="projects" title={tr("Projects")}>
            <div className={`${BLOCK_BODY} px-4`}>
              <Skeleton
                variant="table-rows"
                rows={5}
                columns={5}
                label={tr("Loading the projects")}
              />
            </div>
          </Block>
          <Block id="activity" title={tr("Activity")}>
            <div className={`${BLOCK_BODY} px-4`}>
              <Skeleton
                variant="table-rows"
                rows={5}
                columns={2}
                label={tr("Loading the activity")}
              />
            </div>
          </Block>
        </div>
      </div>
    </PageContainer>
  );
}
