/**
 * ADR-0029 D6, A1 (2): Sentinela, "Voz": the calls with Atlas against their caps.
 *
 *   - this month's voice spend (the `voice` ledger rows) against `ATLAS_CALL_MONTH_EUR`;
 *   - today's minutes against `ATLAS_CALL_DAY_MINUTES`, counted as the token route counts them
 *     (an open call at its maximum, so the number is what is reserved, not only what was spoken);
 *   - the per-call limit, how many calls were billed this month, and whether "Parar tudo" holds.
 *
 * The windows are the owner's day and month (`APP_TIMEZONE`, docs/02 §11.1), unlike the gateway's UTC windows in
 * "Gasto" next to it: the labels say so. `data === null`: the read failed, and the panel says so.
 */
import { tr } from "@/i18n/sentinel";
import Link from "next/link";

import { spendTone } from "@/lib/sentinel/overview";
import { formatMoney, formatNumber } from "@/lib/format";

import { EYEBROW, PANEL, PANEL_TITLE, TONE_TEXT, zoneLabel } from "./format";
import { Meter } from "./Meter";
import type { VoiceView } from "./types";

export interface VoicePanelProps {
  /** `configured`: false when the voice model's key is not set, so no call can start. */
  readonly data: VoiceView | null;
}

const UNREAD = tr("could not read");

export function VoicePanel({ data }: VoicePanelProps) {
  return (
    <section className={PANEL} aria-labelledby="sentinela-voice" data-testid="voice-panel">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="sentinela-voice" className={PANEL_TITLE}>
          {tr("Voice")}
        </h2>
        <Link href="/atlas/chamadas" className="text-text-muted text-xs underline">
          {tr("View calls")}
        </Link>
      </div>
      {data === null ? (
        <p className="text-text-muted mt-3 text-sm" data-testid="voice-unavailable">
          {tr("Could not read the voice calls.")}
        </p>
      ) : (
        <VoiceNumbers data={data} />
      )}
    </section>
  );
}

function VoiceNumbers({ data }: { readonly data: VoiceView }) {
  const { limits } = data;
  const zone = zoneLabel();
  const dayMinutes = data.daySeconds === null ? null : data.daySeconds / 60;
  const monthTone = data.monthEur === null ? "muted" : spendTone(data.monthEur, limits.monthEur);
  const dayTone = dayMinutes === null ? "muted" : spendTone(dayMinutes, limits.dayMinutes);
  const monthPct =
    data.monthEur === null || limits.monthEur <= 0 ? 0 : (data.monthEur / limits.monthEur) * 100;
  const dayPct =
    dayMinutes === null || limits.dayMinutes <= 0 ? 0 : (dayMinutes / limits.dayMinutes) * 100;

  return (
    <div className="mt-3 space-y-4">
      <p className="text-sm" data-testid="voice-stopped">
        {data.stopped === null ? (
          <span className="text-text-muted">{tr("Voice status: {UNREAD}.", { UNREAD })}</span>
        ) : data.stopped ? (
          <span className="text-terracotta">
            {tr(
              'Voice stopped by "Stop everything": no new calls until you reactivate the global keys.',
            )}
          </span>
        ) : data.configured === false ? (
          <span className="text-text-muted">
            {tr("Voice is not set up: calls need GEMINI_VOICE_API_KEY.")}
          </span>
        ) : (
          <span className="text-teal">{tr("Voice available.")}</span>
        )}
      </p>

      <div className="space-y-1.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className={EYEBROW}>{tr("This month ({zone})", { zone })}</span>
          <span
            className={`text-sm tabular-nums ${TONE_TEXT[monthTone]}`}
            data-testid="voice-month"
          >
            {data.monthEur === null
              ? UNREAD
              : tr("{monthEur} of {monthEur2}", {
                  monthEur: formatMoney(data.monthEur),
                  monthEur2: formatMoney(limits.monthEur),
                })}
          </span>
        </div>
        <Meter
          percent={monthPct}
          tone={monthTone}
          label={
            data.monthEur === null
              ? tr("Voice spend this month ({zone}): no data", { zone })
              : tr("Voice spend this month ({zone}): {monthEur} of {monthEur2}", {
                  zone,
                  monthEur: formatMoney(data.monthEur),
                  monthEur2: formatMoney(limits.monthEur),
                })
          }
        />
      </div>

      <div className="space-y-1.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className={EYEBROW}>{tr("Today ({zone})", { zone })}</span>
          <span className={`text-sm tabular-nums ${TONE_TEXT[dayTone]}`} data-testid="voice-day">
            {dayMinutes === null
              ? UNREAD
              : tr("{dayMinutes} of {dayMinutes2} min", {
                  dayMinutes: formatNumber(dayMinutes, dayMinutes % 1 === 0 ? 0 : 1),
                  dayMinutes2: formatNumber(limits.dayMinutes),
                })}
          </span>
        </div>
        <Meter
          percent={dayPct}
          tone={dayTone}
          label={
            dayMinutes === null
              ? tr("Voice minutes today ({zone}): no data", { zone })
              : tr("Voice minutes today ({zone}): {dayMinutes} of {dayMinutes2}", {
                  zone,
                  dayMinutes: formatNumber(dayMinutes, dayMinutes % 1 === 0 ? 0 : 1),
                  dayMinutes2: formatNumber(limits.dayMinutes),
                })
          }
        />
        {data.openCall ? (
          <p className="text-orange text-xs" data-testid="voice-open-call">
            {tr("A call is open: it counts at the maximum until it ends.")}
          </p>
        ) : null}
      </div>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
        <dt className="text-text-muted">{tr("Per call")}</dt>
        <dd className="text-text text-right tabular-nums" data-testid="voice-call-limit">
          {tr("up to {maxMinutes} min", { maxMinutes: formatNumber(limits.maxMinutes) })}
        </dd>
        <dt className="text-text-muted">{tr("Calls this month")}</dt>
        <dd className="text-text text-right tabular-nums" data-testid="voice-calls">
          {data.callsThisMonth === null ? UNREAD : formatNumber(data.callsThisMonth)}
        </dd>
      </dl>
    </div>
  );
}
