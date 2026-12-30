import { tr } from "@/i18n/pages";
import { EmptyState } from "@/components/ui";
import { formatDateTimeShort, formatMoney, formatNumber } from "@/lib/format";
import { atlasChannelLabel } from "@/lib/format/labels-extra";
import type { CostRollup, DecisionRow } from "@/app/(app)/(admin)/settings/data";

import { Cell } from "./Cell";
import { VerdictBadge } from "./VerdictBadge";

function CostFigure({ label, value }: { readonly label: string; readonly value: number }) {
  return (
    <div className="min-w-0">
      <dt className="label">{label}</dt>
      <dd className="text-teal mt-1 font-mono text-xl tabular-nums">{formatMoney(value, "USD")}</dd>
    </div>
  );
}

function DecisionTableRow({ decision }: { readonly decision: DecisionRow }) {
  return (
    <tr
      className="border-border/60 border-t max-sm:flex max-sm:flex-col max-sm:py-3"
      data-testid="decision-row"
    >
      <Cell label={tr("Time")} className="text-text-muted font-mono whitespace-nowrap">
        {formatDateTimeShort(decision.created_at)}
      </Cell>
      <Cell label={tr("Task")} className="text-text">
        {decision.task_title ?? "—"}
      </Cell>
      <Cell label={tr("Verdict")}>
        <VerdictBadge verdict={decision.verdict} />
      </Cell>
      <Cell label={tr("Summary")} className="text-text max-w-xs">
        {decision.summary}
      </Cell>
      <Cell label={tr("Channel")} className="text-text-muted">
        {atlasChannelLabel(decision.channel)}
      </Cell>
      <Cell label={tr("Model")} className="text-text-muted font-mono">
        {decision.model}
      </Cell>
      {/* Words in sans (figures tabular); it may wrap. */}
      <Cell label="Tokens" className="text-text-muted tabular-nums">
        {tr("{value} in, {value2} out", {
          value: formatNumber(decision.tokens_in ?? 0),
          value2: formatNumber(decision.tokens_out ?? 0),
        })}
      </Cell>
      <Cell label={tr("Cost")} className="text-text-muted font-mono whitespace-nowrap">
        {formatMoney(decision.cost_usd, "USD")}
      </Cell>
    </tr>
  );
}

export function DecisionLogPanel({
  decisions,
  rollup,
}: {
  readonly decisions: readonly DecisionRow[];
  readonly rollup: CostRollup;
}) {
  return (
    <section className="panel rounded-panel p-4 sm:p-6">
      <h2 className="text-text text-base font-semibold">{tr("Decision log")}</h2>
      <p className="text-text-muted mt-1 text-sm leading-relaxed">
        {tr("The last 50 Atlas triages: the decision, the channel used and the estimated cost.")}
      </p>

      <dl className="mt-4 flex flex-wrap gap-x-10 gap-y-3">
        <CostFigure label={tr("Cost over 7 days")} value={rollup.last7Days} />
        <CostFigure label={tr("Cost over 30 days")} value={rollup.last30Days} />
      </dl>

      {decisions.length === 0 ? (
        <EmptyState
          title={tr("Atlas has not triaged any task yet")}
          description={tr("Each new task Atlas reads leaves its verdict and cost here.")}
        />
      ) : (
        // From 40rem up the eight columns are a table that keeps a readable width
        // and scrolls inside its own region, never the page; under 40rem each row restacks
        // with its labels (`Cell`), and the region neither scrolls nor fades.
        <div
          className="torrelume-hscroll torrelume-hscroll--from-sm mt-4"
          role="region"
          aria-label={tr("Decision log (table)")}
          tabIndex={0}
          data-testid="decision-log-scroll"
        >
          <table className="text-data w-full border-collapse text-left sm:min-w-[56rem]">
            <thead className="max-sm:sr-only">
              <tr>
                <th className="label py-2 pr-4 font-medium">{tr("Time")}</th>
                <th className="label py-2 pr-4 font-medium">{tr("Task")}</th>
                <th className="label py-2 pr-4 font-medium">{tr("Verdict")}</th>
                <th className="label py-2 pr-4 font-medium">{tr("Summary")}</th>
                <th className="label py-2 pr-4 font-medium">{tr("Channel")}</th>
                <th className="label py-2 pr-4 font-medium">{tr("Model")}</th>
                <th className="label py-2 pr-4 font-medium">Tokens</th>
                <th className="label py-2 font-medium">{tr("Cost")}</th>
              </tr>
            </thead>
            <tbody>
              {decisions.map((decision) => (
                <DecisionTableRow key={decision.id} decision={decision} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
