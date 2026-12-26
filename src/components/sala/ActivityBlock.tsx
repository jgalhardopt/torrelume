import { tr } from "@/i18n/pages";
import Link from "next/link";

import { ActivityDayList } from "@/components/activity";
import { EmptyState, FOCUS_RING, cx } from "@/components/ui";
import type { FeedItem } from "@/lib/activity/feed";
import type { BlockResult } from "@/lib/sala/queries";

import { BLOCK_BODY, Block, BlockError } from "./Block";

/** Atividade: the last 20 events, with the way to the full page. */
export function ActivityBlock({
  result,
  now,
}: {
  readonly result: BlockResult<readonly FeedItem[]>;
  readonly now: string;
}) {
  return (
    <Block
      id="activity"
      title={tr("Activity")}
      aside={
        <Link
          href="/activity"
          className={cx(
            "control-sm text-teal inline-flex items-center rounded-control text-data whitespace-nowrap hover:underline",
            FOCUS_RING,
          )}
        >
          {tr("See all activity")}
        </Link>
      }
    >
      <div className={cx(BLOCK_BODY, "px-4")}>
        {!result.ok ? (
          <BlockError what={tr("the activity")} testId="sala-activity-error" />
        ) : result.data.length === 0 ? (
          <EmptyState
            data-testid="sala-activity-empty"
            className="py-6"
            title={tr("No activity recorded yet")}
            description={tr(
              "Every task created, changed or completed, by you or by an agent, shows up here.",
            )}
          />
        ) : (
          // The Atividade page's own log, its days one level under the block's h2.
          <ActivityDayList
            items={result.data}
            now={new Date(now)}
            heading="h3"
            testId="sala-activity-list"
            className="gap-4 py-3"
          />
        )}
      </div>
    </Block>
  );
}
