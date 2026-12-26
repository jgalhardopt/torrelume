/**
 * ADR-0021 D2b — the subscription meter: how much of the Claude plan's 5-hour and 7-day
 * windows is used, from the latest sample a Claude Code session forwarded (its status-line
 * forwarder), and when each window resets.
 *
 * No money here: the plan costs the same however much it is used. What matters is the limit —
 * automation on the subscription pauses at 70 % (5 h) / 80 % (7 d) so the owner's own work keeps its
 * headroom. The tick on each bar is that limit.
 */
import { tr } from "@/i18n/sentinel";
import { windowTone, type SentinelaOverview } from "@/lib/sentinel/overview";

import { PANEL, PANEL_TITLE, percent, relative, timeOnly, dateTime, TONE_TEXT } from "./format";
import { Meter } from "./Meter";

export interface SubscriptionMeterProps {
  sample: SentinelaOverview["subscription"];
  limits: SentinelaOverview["subscriptionLimits"];
  now: Date;
}

function Window({
  label,
  pct,
  limit,
  resetsAt,
  now,
  testId,
}: {
  label: string;
  pct: number | null;
  limit: number;
  resetsAt: string | null;
  now: Date;
  testId: string;
}) {
  const tone = windowTone(pct, limit);
  return (
    <div className="space-y-1.5" data-testid={testId}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="text-text text-sm">{label}</span>
        <span className={`font-mono text-xl tabular-nums ${TONE_TEXT[tone]}`}>
          {pct === null ? "—" : percent(pct)}
        </span>
      </div>
      <Meter
        percent={pct ?? 0}
        tone={tone}
        marker={limit}
        label={tr("{label}: {value}, automation limit {limit}%", {
          label,
          value: pct === null ? tr("no data") : percent(pct),
          limit,
        })}
      />
      <p className="text-text-muted flex flex-wrap justify-between gap-x-3 text-xs">
        <span>{tr("automation stops at {limit}%", { limit })}</span>
        <span>
          {resetsAt === null
            ? tr("reset time unknown")
            : tr("resets {value} ({resetsAt})", {
                value:
                  Date.parse(resetsAt) - now.getTime() < 86_400_000
                    ? tr("at {resetsAt}", { resetsAt: timeOnly(resetsAt) })
                    : dateTime(resetsAt),
                resetsAt: relative(resetsAt, now),
              })}
        </span>
      </p>
    </div>
  );
}

export function SubscriptionMeter({ sample, limits, now }: SubscriptionMeterProps) {
  return (
    <section
      className={PANEL}
      aria-labelledby="sentinela-subscription"
      data-testid="subscription-meter"
    >
      <h2 id="sentinela-subscription" className={`${PANEL_TITLE}`}>
        {tr("Claude (plan)")}
      </h2>
      {sample === null ? (
        <p
          className="text-text-muted mt-4 text-sm leading-relaxed"
          data-testid="subscription-empty"
        >
          {tr(
            "No samples yet. They come from Claude Code sessions with the {app} package, at most one per minute.",
          )}
        </p>
      ) : (
        <div className="mt-4 space-y-5">
          <Window
            label={tr("5-hour window")}
            pct={sample.fiveHourPct}
            limit={limits.fiveHourPct}
            resetsAt={sample.fiveHourResetsAt}
            now={now}
            testId="window-5h"
          />
          <Window
            label={tr("7-day window")}
            pct={sample.sevenDayPct}
            limit={limits.sevenDayPct}
            resetsAt={sample.sevenDayResetsAt}
            now={now}
            testId="window-7d"
          />
          <p className="text-text-muted text-xs">
            {tr("sample {occurredAt}", { occurredAt: relative(sample.occurredAt, now) })}
            {sample.agentSlug === null ? "" : ` (${sample.agentSlug})`}
          </p>
        </div>
      )}
    </section>
  );
}
