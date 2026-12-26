import { tr } from "@/i18n/pages";
import type { Metadata } from "next";
import Link from "next/link";

import {
  BUTTON,
  Chip,
  EmptyState,
  ErrorState,
  PageContainer,
  PageHeader,
  SectionLabel,
} from "@/components/ui";
import { loadAnalytics } from "@/lib/analytics/load";
import { WINDOW_DAYS_OPTIONS, parseWindowDays, windowHref } from "@/lib/analytics/window";
import { AGENT_KIND_LABEL, formatHours, formatNumber } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: tr("Analytics"),
  robots: { index: false, follow: false },
};

// Cookies decide what RLS returns (tasks/approvals/atlas_decisions), so this page is never static.
export const dynamic = "force-dynamic";

/**
 * Colour means "needs attention" (docs/03 §2), so it is only applied when the
 * value is non-zero. F15: figures sit in one compact row, not one card each.
 */
interface StatItem {
  readonly label: string;
  readonly value: number | string;
  readonly tone?: string;
}

const TONE_TEAL = "text-teal";
const TONE_TERRACOTTA = "text-terracotta";
const TONE_ORANGE = "text-orange";

/** A row of figures in one panel, dividers between them. Nothing here is a card of its own. */
function StatRow({ items, testId }: { items: readonly StatItem[]; testId?: string }) {
  return (
    <dl
      data-testid={testId}
      className="divide-border grid grid-cols-2 gap-y-4 sm:flex sm:flex-wrap sm:divide-x sm:gap-y-0"
    >
      {items.map((item) => (
        <div key={item.label} className="min-w-0 sm:flex-1 sm:px-5 sm:first:pl-0 sm:last:pr-0">
          <dt className="label">{item.label}</dt>
          <dd className={`mt-1 font-mono text-xl tabular-nums ${item.tone ?? "text-text"}`}>
            {typeof item.value === "number" ? formatNumber(item.value) : item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Drops the zero-only figures (docs/03 §8.1 rule 12); `null` when nothing is left to show. */
function nonZero(items: readonly StatItem[]): StatItem[] {
  return items.filter((item) => item.value !== 0);
}

export default async function AnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<{ dias?: string }>;
}) {
  const { dias } = await searchParams;
  const windowDays = parseWindowDays(dias);
  const result = await loadAnalytics(await createClient(), windowDays);
  const suffix = `(${windowDays} d)`;

  if (!result.ok) {
    // A failed read is an error with a retry, never zeros and "Ainda não há …".
    return (
      <PageContainer>
        <PageHeader title={tr("Analytics")} />
        <ErrorState
          framed
          data-testid="analytics-error"
          title={tr("Could not read the analytics.")}
          description={tr(
            "Reload the page. If it continues, check the Supabase status in Sentinel.",
          )}
          action={
            <Link href={windowHref(windowDays)} className={BUTTON}>
              {tr("Try again")}
            </Link>
          }
        />
      </PageContainer>
    );
  }
  const { report } = result;

  const decided = nonZero([
    {
      label: tr("Pending approval requests"),
      value: report.approvals.pending,
      tone: report.approvals.pending > 0 ? TONE_TERRACOTTA : undefined,
    },
    {
      label: tr("Approved {suffix}", { suffix }),
      value: report.approvals.approved,
      tone: report.approvals.approved > 0 ? TONE_TEAL : undefined,
    },
    { label: tr("Rejected {suffix}", { suffix }), value: report.approvals.rejected },
    { label: tr("Answered {suffix}", { suffix }), value: report.approvals.answered },
  ]);
  const triage = nonZero([
    { label: tr("Triaged {suffix}", { suffix }), value: report.decisions.total },
    {
      label: tr("Critical"),
      value: report.decisions.critical,
      tone: report.decisions.critical > 0 ? TONE_TERRACOTTA : undefined,
    },
    {
      label: tr("Notified"),
      value: report.decisions.notify,
      tone: report.decisions.notify > 0 ? TONE_ORANGE : undefined,
    },
    { label: tr("Ignored"), value: report.decisions.ignore },
  ]);

  return (
    <PageContainer>
      <PageHeader
        title={tr("Analytics")}
        description={tr("Status of work and agents. Atlas: last {windowDays} days.", {
          windowDays,
        })}
        actions={
          <>
            {/* 7/30/90 d, in the URL so a window is shareable. */}
            <nav
              aria-label={tr("Analysis window")}
              data-testid="analytics-window"
              className="flex items-center gap-2"
            >
              {WINDOW_DAYS_OPTIONS.map((days) => (
                <Chip key={days} selected={days === windowDays} href={windowHref(days)}>
                  {days} d
                </Chip>
              ))}
            </nav>
            <Link href="/activity" className={BUTTON}>
              {tr("Activity")}
            </Link>
          </>
        }
      />

      <section className="panel rounded-panel p-4 sm:p-6" aria-label={tr("Work summary")}>
        <StatRow
          testId="analytics-totals"
          items={[
            { label: tr("Open"), value: report.totals.open },
            {
              label: tr("Done"),
              value: report.totals.done,
              tone: report.totals.done > 0 ? TONE_TEAL : undefined,
            },
            {
              // Second person, like the Sala; it counts every blocked task (the Sala
              // counts the requests apart and names the rest "sem pedido").
              label: tr("Blocked tasks waiting for you"),
              value: report.totals.hitl,
              tone: report.totals.hitl > 0 ? TONE_TERRACOTTA : undefined,
            },
            // Rule 12: no data, no stat. "Ciclo mediano —" drew an empty figure.
            ...(report.cycle.medianHours === null
              ? []
              : [{ label: tr("Median cycle"), value: formatHours(report.cycle.medianHours) }]),
          ]}
        />
      </section>

      <section className="flex flex-col gap-2">
        <SectionLabel>{tr("Assignees")}</SectionLabel>
        {report.agents.length === 0 ? (
          <EmptyState
            framed
            title={tr("No tasks assigned yet")}
            description={tr("When a task has an assignee, each one's workload shows up here.")}
          />
        ) : (
          // The container is 70rem now, so the four columns fit; under 40rem each row
          // restacks into a labelled block instead of scrolling sideways.
          <div data-testid="analytics-executors" className="panel rounded-panel px-4 sm:px-6">
            <table className="text-data w-full border-collapse">
              <thead className="max-sm:sr-only">
                <tr>
                  <th className="label py-3 text-left font-medium">{tr("Assignee")}</th>
                  <th className="label py-3 text-right font-medium">{tr("Open")}</th>
                  <th className="label py-3 text-right font-medium">{tr("Blocked")}</th>
                  <th className="label py-3 text-right font-medium">{tr("Done")}</th>
                </tr>
              </thead>
              <tbody>
                {report.agents.map((agent) => (
                  <tr
                    key={agent.id ?? "unassigned"}
                    className="border-border max-sm:grid max-sm:grid-cols-3 max-sm:gap-x-3 max-sm:py-3 border-t"
                  >
                    <th
                      scope="row"
                      className="text-text py-2.5 text-left font-normal max-sm:col-span-3 max-sm:py-0 max-sm:pb-1.5"
                    >
                      {agent.name}
                      {agent.kind === "unassigned" ? null : (
                        <span className="text-text-muted text-xs">
                          {" "}
                          {AGENT_KIND_LABEL[agent.kind as keyof typeof AGENT_KIND_LABEL] ??
                            agent.kind}
                        </span>
                      )}
                    </th>
                    <Figure label={tr("Open")} value={agent.open} />
                    <Figure label={tr("Blocked")} value={agent.blocked} tone={TONE_TERRACOTTA} />
                    <Figure label={tr("Done")} value={agent.done} tone={TONE_TEAL} />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {decided.length > 0 || triage.length > 0 ? (
        <section className="panel rounded-panel flex flex-col gap-5 p-4 sm:p-6">
          {decided.length > 0 ? (
            <div>
              <SectionLabel className="mb-2">{tr("Approvals")}</SectionLabel>
              <StatRow items={decided} />
            </div>
          ) : null}
          {triage.length > 0 ? (
            <div className={decided.length > 0 ? "border-border border-t pt-5" : undefined}>
              <SectionLabel className="mb-2">{tr("Atlas triage")}</SectionLabel>
              <StatRow items={triage} />
            </div>
          ) : null}
        </section>
      ) : null}
    </PageContainer>
  );
}

/** A table figure; on a phone it carries its own label, and a zero is plain, never coloured. */
function Figure({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return (
    <td
      className={`text-right font-mono tabular-nums max-sm:text-left ${value > 0 && tone ? tone : ""}`}
    >
      <span className="label mr-1.5 font-sans sm:hidden">{label}</span>
      {formatNumber(value)}
    </td>
  );
}
