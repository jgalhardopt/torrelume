import { tr } from "@/i18n/pages";
import Link from "next/link";

import { EmptyState, MetaGroup, MetaText, cx } from "@/components/ui";
import { formatDateTime, formatRelative } from "@/lib/format";
import { queueCount, waitingHref, type QueueState, type WaitingItem } from "@/lib/sala/model";
import type { BlockResult } from "@/lib/sala/queries";

import { BLOCK_BODY, Block, BlockError, ROW_LINK } from "./Block";

/** Under the cap: quiet. At it: waiting on the owner (orange). Past it: urgency (terracotta). */
const QUEUE_TONE: Readonly<Record<QueueState, string>> = {
  ok: "text-text-muted",
  full: "text-orange",
  over: "text-terracotta",
};

function QueueCount({ count }: { readonly count: number }) {
  const { label, state } = queueCount(count);
  return (
    <p data-testid="sala-queue" data-state={state} className={cx("text-data", QUEUE_TONE[state])}>
      <span className="sr-only">{tr("In queue:")} </span>
      <span className="tabular-nums">{label}</span>
      {state === "ok" ? null : <span className="ml-2 font-medium">{tr("queue full")}</span>}
    </p>
  );
}

function WaitingRow({ item, now }: { readonly item: WaitingItem; readonly now: string }) {
  return (
    <li>
      <Link
        href={waitingHref(item)}
        data-testid="sala-waiting-row"
        data-kind={item.kind}
        className={cx(ROW_LINK, "flex min-h-11 flex-col justify-center gap-0.5 px-4 py-2.5")}
      >
        {/* The row is one link, so its name is its text: the lead words travel inside each
            piece and a space separates the pieces ("Pedido de Atlas em Obra à espera há 2 h"),
            where `MetaText label` would run them together ("deAtlasemObra"). */}
        <span className="text-text text-data line-clamp-2">{item.title}</span>{" "}
        <MetaGroup as="span">
          {item.by === null ? null : (
            <MetaText size="xs">{tr("from {by}", { by: item.by })}</MetaText>
          )}{" "}
          {item.projectName === null ? null : (
            <MetaText size="xs">
              {tr("in {projectName}", { projectName: item.projectName })}
            </MetaText>
          )}{" "}
          <MetaText size="xs">
            <time dateTime={item.since} title={formatDateTime(item.since)}>
              {tr("raised {since}", { since: formatRelative(item.since, now) })}
            </time>
          </MetaText>
        </MetaGroup>
      </Link>
    </li>
  );
}

/**
 * Esperam por mim: pending approvals and the HITL tasks without one, oldest first,
 * with the count against the queue limit of five (ADR-0020 CR1). An approval opens
 * Aprovações, where it is decided; a HITL task opens in its panel.
 */
export function WaitingBlock({
  result,
  now,
}: {
  readonly result: BlockResult<readonly WaitingItem[]>;
  readonly now: string;
}) {
  return (
    <Block
      id="waiting"
      title={tr("Waiting on me")}
      aside={result.ok ? <QueueCount count={result.data.length} /> : null}
    >
      <div className={BLOCK_BODY}>
        {!result.ok ? (
          <BlockError what={tr("what is waiting for you")} testId="sala-waiting-error" />
        ) : result.data.length === 0 ? (
          <EmptyState
            data-testid="sala-waiting-empty"
            className="py-6"
            title={tr("Nothing waiting for you")}
            description={tr("When an agent asks you for a decision, the request shows up here.")}
          />
        ) : (
          <ul className="divide-border divide-y" data-testid="sala-waiting-list">
            {result.data.map((item) => (
              <WaitingRow key={`${item.kind}:${item.id}`} item={item} now={now} />
            ))}
          </ul>
        )}
      </div>
    </Block>
  );
}
