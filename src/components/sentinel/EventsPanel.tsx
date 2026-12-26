"use client";

/**
 * ADR-0021 D4/D5 — what the sentinel found: open events first (critical, alert, digest),
 * what it did about each (paused a mandate, paused everything, the kill switch) and whether the owner was
 * told; "marcar resolvido" closes one (an audited RPC, the owner only). The last resolved ones sit in
 * their own tab.
 */
import { tr } from "@/i18n/sentinel";
import { useState, useTransition } from "react";
import Link from "next/link";

import type { ResolveEventResult } from "@/actions/mandates";
import { BUTTON, ErrorState, MetaGroup, MetaText } from "@/components/ui";
import { SENTINEL_ACTION_LABEL, SENTINEL_SEVERITY_LABEL, humanizeEnum } from "@/lib/format";
import { safeAction } from "@/lib/safe-action";

import type { SentinelaActions } from "./actions";
import { CHIP, dateTime, PANEL, PANEL_TITLE, relative } from "./format";
import type { EventView, MandateView } from "./types";

const SEVERITY_CLASS: Readonly<Record<EventView["severity"], string>> = {
  critical: "border-terracotta bg-terracotta/20 text-terracotta",
  alert: "border-orange/50 bg-orange/10 text-orange",
  digest: "border-border text-text-muted",
};

const actionLabel = (action: string): string =>
  (SENTINEL_ACTION_LABEL as Readonly<Record<string, string>>)[action] ?? humanizeEnum(action);

export interface EventsPanelProps {
  open: readonly EventView[];
  resolved: readonly EventView[];
  mandates: readonly MandateView[];
  now: Date;
  resolveEvent: SentinelaActions["resolveEvent"];
  onChanged?: () => void;
  /** False when no sentinel ever ran: nobody is looking, so the panel does not say all is well. */
  watched?: boolean;
  /** The events read failed: say so, never "a sentinela não viu nada" (ADR-0022 D9). */
  failed?: boolean;
}

export function EventsPanel({
  open,
  resolved,
  mandates,
  now,
  resolveEvent,
  onChanged,
  watched = true,
  failed = false,
}: EventsPanelProps) {
  const [tab, setTab] = useState<"open" | "resolved">("open");
  const [hidden, setHidden] = useState<ReadonlySet<number>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [, startTransition] = useTransition();

  const agentOf = new Map(mandates.map((m) => [m.id, m.agentSlug]));
  const visibleOpen = open.filter((event) => !hidden.has(event.id));
  const rows = tab === "open" ? visibleOpen : resolved;

  const resolve = (event: EventView): void => {
    setError(null);
    setBusyId(event.id);
    startTransition(async () => {
      const result = await safeAction<ResolveEventResult>(() => resolveEvent(event.id));
      setBusyId(null);
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setHidden((current) => new Set(current).add(event.id));
      onChanged?.();
    });
  };

  const counts = {
    critical: visibleOpen.filter((e) => e.severity === "critical").length,
    alert: visibleOpen.filter((e) => e.severity === "alert").length,
  };

  return (
    <section className={PANEL} aria-labelledby="sentinela-events" data-testid="events-panel">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="sentinela-events" className={`${PANEL_TITLE}`}>
            {tr("Events")}
          </h2>
          <p className="text-text-muted text-data mt-1">
            {counts.critical > 0 ? tr("{critical} critical. ", { critical: counts.critical }) : ""}
            {counts.alert === 0
              ? ""
              : counts.alert === 1
                ? tr("{alert} alert. ", { alert: counts.alert })
                : tr("{alert} alerts. ", { alert: counts.alert })}
            {watched ? tr("The rest waits for the next briefing.") : ""}
          </p>
        </div>
        <div
          role="tablist"
          aria-label={tr("Events")}
          className="border-border flex rounded-control border p-0.5"
        >
          {(
            [
              // No "(0)" over a list that was never read.
              [
                "open",
                failed
                  ? tr("Open", undefined, "filter")
                  : tr("Open ({count})", { count: visibleOpen.length }),
              ],
              ["resolved", tr("Resolved")],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              data-testid={`events-tab-${key}`}
              onClick={() => setTab(key)}
              className={`focus-visible:ring-teal inline-flex control-sm items-center rounded-[calc(var(--radius-control)-2px)] px-2.5 text-xs outline-none focus-visible:ring-2 ${tab === key ? "bg-teal/15 text-teal" : "text-text-muted hover:text-text"}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {error === null ? null : (
        <p role="alert" className="text-terracotta mt-3 text-xs">
          {error}
        </p>
      )}

      {failed ? (
        <ErrorState
          className="mt-4"
          data-testid="events-error"
          title={tr("Could not read the events.")}
          description={tr("Only the read failed. Try again shortly.")}
          // The same retry as Aprovações and the other pages (ADR-0022 D9).
          action={
            <Link className={BUTTON} href="/sentinela">
              {tr("Try again")}
            </Link>
          }
        />
      ) : rows.length === 0 ? (
        <p className="text-text-muted mt-4 text-sm" data-testid="events-empty">
          {tab === "open"
            ? watched
              ? tr("No open events. The sentinel saw nothing unusual.")
              : tr("No open events.")
            : tr("No resolved events yet.")}
        </p>
      ) : (
        <ul className="divide-border border-border mt-4 divide-y border-t" role="tabpanel">
          {rows.map((event) => {
            const agent =
              event.subjectMandateId === null ? null : agentOf.get(event.subjectMandateId);
            return (
              <li
                key={event.id}
                data-testid="event-row"
                data-severity={event.severity}
                className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between"
              >
                <div className="min-w-0 space-y-1">
                  <p className="flex flex-wrap items-center gap-1.5">
                    <span className={`${CHIP} ${SEVERITY_CLASS[event.severity]}`}>
                      {SENTINEL_SEVERITY_LABEL[event.severity]}
                    </span>
                    <span className="text-text font-mono text-xs wrap-anywhere">{event.rule}</span>
                    {/* The agent slug is an id (mono), named, not painted orange (ADR-0022 D5). */}
                    {agent ? (
                      <span className="text-text-muted font-mono text-xs">{agent}</span>
                    ) : null}
                  </p>
                  {event.summary === null ? null : (
                    <p className="text-text-muted text-xs leading-relaxed wrap-anywhere">
                      {event.summary}
                    </p>
                  )}
                  <MetaGroup as="p" className="text-xs">
                    <MetaText mono size="xs">
                      #{event.id}
                    </MetaText>
                    <span>{relative(event.createdAt, now)}</span>
                    <span>{actionLabel(event.actionTaken)}</span>
                    {event.severity === "critical" ? (
                      <span>
                        {event.notifiedAt === null ? tr("Not notified yet") : tr("Notified")}
                      </span>
                    ) : null}
                    {event.resolvedAt === null ? null : (
                      <span>
                        {tr("Resolved {resolvedAt}", { resolvedAt: dateTime(event.resolvedAt) })}
                      </span>
                    )}
                  </MetaGroup>
                </div>
                {tab === "open" ? (
                  <button
                    type="button"
                    className={`${BUTTON} shrink-0 self-start`}
                    disabled={busyId === event.id}
                    onClick={() => resolve(event)}
                    data-testid="event-resolve"
                  >
                    {busyId === event.id ? tr("Marking…") : tr("Mark resolved")}
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
