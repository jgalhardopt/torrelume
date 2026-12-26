"use client";

/**
 * ADR-0021 D2b — the API meter: money spent through the gateway, today and this month,
 * against the caps. "Today" and "this month" are the UTC day and month, the gateway's budget
 * windows, and the labels say "dia (UTC)" / "mês (UTC)".
 *
 * Only API supply costs money (DeepSeek, OpenRouter, Gemini, …); the Claude subscription has its
 * own meter next to this one. The monthly cap is the sentinel's (its heartbeat), so the page and
 * the enforcement agree. For the first two weeks of measured use the cap only warns — the badge
 * says so, with the date it ends when the sentinel knows it.
 *
 * Breakdown by provider (against each provider's cap), by agent (against the sum of its live
 * mandates' monthly budgets) and by project (share of the month). Gateway calls reach a project
 * through their mandate (`projectSpendLabel`): its only project, or "vários projetos
 * (mandato …)"; "sem projeto" is only spend with no mandate at all.
 */
import { tr } from "@/i18n/sentinel";
import { useState } from "react";

import { spendTone, isMeasuring, type SentinelaOverview } from "@/lib/sentinel/overview";

import { dateOnly, eur, EYEBROW, PANEL, PANEL_TITLE, TONE_TEXT, UTC_WINDOWS_NOTE } from "./format";
import { Meter } from "./Meter";

type Breakdown = "provider" | "agent" | "project";
const BREAKDOWN_LABEL: Readonly<Record<Breakdown, string>> = {
  provider: tr("Provider"),
  agent: tr("Agent"),
  project: tr("Project"),
};

export interface SpendPanelProps {
  overview: SentinelaOverview;
  /** Sum of `eur_per_month` of each agent's live API mandates, by agent id. */
  agentBudgets: ReadonlyMap<string, number>;
  /** False when neither a sentinel nor a gateway was ever set up: there is no limit to talk about. */
  metered?: boolean;
}

interface Row {
  key: string;
  label: string;
  todayEur: number;
  monthEur: number;
  cap: number | null;
}

export function SpendPanel({ overview, agentBudgets, metered = true }: SpendPanelProps) {
  const [breakdown, setBreakdown] = useState<Breakdown>("provider");
  const { spend, caps } = overview;
  const measuring = isMeasuring(caps);
  const monthCap = caps.monthTotalEur;
  const monthTone = spendTone(spend.monthEur, monthCap);

  const rows: Row[] =
    breakdown === "provider"
      ? spend.byProvider.map((p) => ({
          key: p.provider,
          label: p.provider,
          todayEur: p.todayEur,
          monthEur: p.monthEur,
          cap: p.monthCapEur,
        }))
      : breakdown === "agent"
        ? spend.byAgent.map((a) => ({
            key: a.agentId ?? "∅",
            label: a.slug ?? tr("no agent"),
            todayEur: a.todayEur,
            monthEur: a.monthEur,
            cap: a.agentId === null ? null : (agentBudgets.get(a.agentId) ?? null),
          }))
        : spend.byProject.map((p) => ({
            key: p.projectId ?? (p.mandateId === null ? "∅" : `m:${p.mandateId}`),
            label: p.label,
            todayEur: p.todayEur,
            monthEur: p.monthEur,
            cap: null,
          }));

  return (
    <section className={PANEL} aria-labelledby="sentinela-spend" data-testid="spend-panel">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="sentinela-spend" className={PANEL_TITLE}>
            {tr("Spent")}
          </h2>
        </div>
        {!metered ? null : measuring ? (
          <span
            data-testid="soft-period"
            title={tr(
              "For the first two weeks of metered use the monthly limit only warns. Then you set the hard value.",
            )}
            className="border-orange/50 text-orange inline-flex items-center gap-1.5 rounded-control border border-dashed px-2 py-1 text-xs"
          >
            <span aria-hidden="true" className="bg-orange size-1.5 rounded-full" />
            {caps.softUntil === null
              ? tr("Measuring for the first 2 weeks")
              : tr("Measuring for the first 2 weeks, until {softUntil}", {
                  softUntil: dateOnly(caps.softUntil),
                })}
          </span>
        ) : (
          <span className="border-teal/40 text-teal inline-flex items-center rounded-control border px-2 py-1 text-xs">
            {tr("Hard limit")}
          </span>
        )}
      </div>

      <div className="mt-4 grid grid-cols-2 gap-4">
        <div>
          <p className={EYEBROW} title={UTC_WINDOWS_NOTE} data-testid="spend-today-label">
            {tr("Today (UTC)")}
          </p>
          <p className="text-text mt-1 font-mono text-2xl tabular-nums" data-testid="spend-today">
            {eur(spend.todayEur)}
          </p>
        </div>
        <div>
          <p className={EYEBROW} title={UTC_WINDOWS_NOTE} data-testid="spend-month-label">
            {tr("This month (UTC)")}
          </p>
          <p
            className={`mt-1 font-mono text-2xl tabular-nums ${monthCap === null ? "text-text" : TONE_TEXT[monthTone]}`}
            data-testid="spend-month"
          >
            {eur(spend.monthEur)}
          </p>
          <p className="text-text-muted mt-0.5 text-xs">
            {monthCap === null
              ? tr("no monthly limit set")
              : measuring
                ? tr("of {monthCap} (warning)", { monthCap: eur(monthCap) })
                : tr("of {monthCap}", { monthCap: eur(monthCap) })}
          </p>
        </div>
      </div>
      {monthCap === null ? null : (
        <Meter
          className="mt-3"
          percent={(spend.monthEur / monthCap) * 100}
          tone={monthTone}
          label={tr("Spend this month (UTC): {monthEur} of {monthCap}", {
            monthEur: eur(spend.monthEur),
            monthCap: eur(monthCap),
          })}
        />
      )}

      <div
        role="group"
        aria-label={tr("Breakdown")}
        className="border-border mt-5 inline-flex rounded-control border p-0.5"
      >
        {(Object.keys(BREAKDOWN_LABEL) as Breakdown[]).map((key) => (
          <button
            key={key}
            type="button"
            aria-pressed={breakdown === key}
            data-testid={`spend-by-${key}`}
            onClick={() => setBreakdown(key)}
            className={`focus-visible:ring-teal inline-flex control-sm items-center rounded-[calc(var(--radius-control)-2px)] px-2.5 text-xs outline-none focus-visible:ring-2 ${breakdown === key ? "bg-teal/15 text-teal" : "text-text-muted hover:text-text"}`}
          >
            {BREAKDOWN_LABEL[key]}
          </button>
        ))}
      </div>

      {rows.length === 0 ? (
        <p className="text-text-muted mt-3 text-xs italic" data-testid="spend-empty">
          {tr("No API spend this month (UTC).")}
        </p>
      ) : (
        <ul className="mt-3 space-y-3" data-testid="spend-rows">
          {rows.map((row) => {
            const share =
              row.cap !== null
                ? row.monthEur / row.cap
                : spend.monthEur > 0
                  ? row.monthEur / spend.monthEur
                  : 0;
            const tone = row.cap !== null ? spendTone(row.monthEur, row.cap) : "muted";
            return (
              <li key={row.key} className="space-y-1">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                  {/* A provider, agent or project name: words, so sans (ADR-0022 D2). */}
                  <span className="text-text min-w-0 truncate text-xs">{row.label}</span>
                  <span className="text-text-muted text-xs tabular-nums" title={UTC_WINDOWS_NOTE}>
                    {tr("today {todayEur}, month", { todayEur: eur(row.todayEur) })}{" "}
                    <span className={row.cap === null ? "text-text" : TONE_TEXT[tone]}>
                      {eur(row.monthEur)}
                    </span>
                    {row.cap === null ? null : <> / {eur(row.cap)}</>}
                  </span>
                </div>
                <Meter
                  percent={share * 100}
                  tone={tone}
                  label={
                    row.cap === null
                      ? tr("{label}: {value}% of spend this month (UTC)", {
                          label: row.label,
                          value: Math.round(share * 100),
                        })
                      : tr("{label}: {monthEur} of {cap}", {
                          label: row.label,
                          monthEur: eur(row.monthEur),
                          cap: eur(row.cap),
                        })
                  }
                />
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
