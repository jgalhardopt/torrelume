import { tr } from "@/i18n/pages";
import { EmptyState } from "@/components/ui";
import type { MineItem } from "@/lib/sala/model";
import type { BlockResult } from "@/lib/sala/queries";

import { BLOCK_BODY, Block, BlockError } from "./Block";
import { MineList } from "./MineList";

/**
 * Para mim: the open tasks assigned to the owner (ADR-0020 CR1), overdue and due today
 * first. The first ten show; the rest open in place ("Mostrar mais").
 */
export function MineBlock({
  result,
  now,
}: {
  readonly result: BlockResult<readonly MineItem[]>;
  readonly now: string;
}) {
  const count = result.ok ? result.data.length : 0;
  return (
    <Block
      id="mine"
      title={tr("For me")}
      aside={
        count > 0 ? (
          <span className="text-text-muted text-data tabular-nums">
            {count} {count === 1 ? tr("open", undefined, "one") : tr("open", undefined, "many")}
          </span>
        ) : null
      }
    >
      <div className={BLOCK_BODY}>
        {!result.ok ? (
          <BlockError what={tr("your tasks")} testId="sala-mine-error" />
        ) : result.data.length === 0 ? (
          <EmptyState
            data-testid="sala-mine-empty"
            className="py-6"
            title={tr("You have no open tasks")}
            description={tr("Tasks assigned to you, by you or by an agent, show up here.")}
          />
        ) : (
          <MineList items={result.data} now={now} />
        )}
      </div>
    </Block>
  );
}
