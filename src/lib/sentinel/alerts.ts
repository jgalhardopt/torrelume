/**
 * ADR-0021 D5: four reasons to interrupt the owner, grouped, at most 6 messages a day.
 *
 * Which events interrupt: every `critical` event that nobody has told the owner about yet and that is
 * not resolved — the sentinel's own (kill switch, hard budget stops, repeated out-of-mandate
 * attempts, a service down, an unpriced model, a gateway key outside its mandate) and any other work
 * package's (a leaked secret or a production security finding is written as a critical event and
 * goes out the same way). `alert` and `digest` wait for the morning briefing.
 *
 * Grouping: everything pending goes out as one message, but only once the newest event is
 * `groupWindowSeconds` old, so a burst (the gateway down → the puller and the reconciler both stale)
 * is one message, not three. The cap: one message = one "send"; the messages sent today are the
 * distinct `notified_at` values of today (the notifier stamps every event of a message in one
 * transaction, so they share one). When the cap is reached nothing is pushed; the events stay
 * un-notified and the briefing lists them. Events older than `maxAgeHours` are left to the briefing.
 */
import { tr } from "@/i18n/sentinel";
import { isCapExempt, type SentinelConfig } from "./config";
import { redactSecrets } from "./redact";
import { ageMs } from "./time";
import type { PendingEvent } from "./types";

export interface AlertPlan {
  /** Events this message covers (every one gets notified_at on success). */
  readonly events: readonly PendingEvent[];
  readonly subject: string;
  readonly text: string;
  /** This message is the last one allowed today. */
  readonly lastOfDay: boolean;
}

export type AlertDecision =
  | { readonly send: true; readonly plan: AlertPlan }
  | { readonly send: false; readonly reason: "nothing_pending" | "grouping" | "daily_cap" };

export interface AlertContext {
  readonly now: Date;
  /** Messages already sent today (the owner's day). */
  readonly sentToday: number;
  /** Link to the Sentinela page; null when the app URL is not configured. */
  readonly siteUrl: string | null;
}

const RULE_LABEL: Record<string, string> = {
  kill_switch: "Kill switch",
  "mandate.out_of_scope": tr("Outside the mandate"),
  "cost.unpriced_model": tr("Model without price"),
  "liveness.ledger_puller": tr("Service down"),
  "liveness.reconciler": tr("Service down"),
  "liveness.gateway": tr("Gateway down"),
  "liveness.ledger_lag": tr("Ledger behind"),
  "mandate.out_of_scope_daily": tr("Outside the mandate"),
  "gateway.orphan_key": tr("Key without mandate"),
  "gateway.key_wider": tr("Key wider than mandate"),
  "gateway.key_budget": tr("Key without the mandate budget"),
  "mail.non_atlas_key": tr("Mail requested by another key"),
};

function labelOf(rule: string): string {
  if (RULE_LABEL[rule]) return RULE_LABEL[rule];
  if (rule.startsWith("spend.")) return tr("Budget stop");
  if (rule.startsWith("security.") || rule.startsWith("secret.")) return tr("Security");
  if (rule.startsWith("hardening.")) return "Hardening";
  return rule;
}

export function planAlert(
  pending: readonly PendingEvent[],
  context: AlertContext,
  config: SentinelConfig,
): AlertDecision {
  const maxAge = config.alerts.maxAgeHours * 3_600_000;
  const due = pending
    .filter(
      (event) => event.severity === "critical" && ageMs(context.now, event.createdAt) <= maxAge,
    )
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id - b.id);
  if (due.length === 0) return { send: false, reason: "nothing_pending" };

  const newest = due.at(-1) as PendingEvent;
  const oldest = due[0] as PendingEvent;
  const wait = config.alerts.groupWindowSeconds * 1000;
  // A slow trickle must not hold the first alert back for ever: 5 windows at most.
  if (
    ageMs(context.now, newest.createdAt) < wait &&
    ageMs(context.now, oldest.createdAt) < 5 * wait
  ) {
    return { send: false, reason: "grouping" };
  }
  if (context.sentToday >= config.alerts.maxPerDay) {
    // The cap is spent, but a kill switch, a leaked secret, a security or hardening finding and the
    // sentinel degraded still go out. The rest waits for the briefing.
    const exempt = due.filter((event) => isCapExempt(event.rule));
    if (exempt.length === 0) return { send: false, reason: "daily_cap" };
    return { send: true, plan: formatAlert(exempt, context, config, "beyond_cap") };
  }

  const lastOfDay = context.sentToday + 1 >= config.alerts.maxPerDay;
  return { send: true, plan: formatAlert(due, context, config, lastOfDay ? "last" : "normal") };
}

function minutesAgo(now: Date, iso: string): string {
  const minutes = Math.max(0, Math.floor(ageMs(now, iso) / 60_000));
  if (minutes < 1) return tr("now");
  if (minutes < 60) return tr("{minutes} min ago", { minutes });
  return tr("{value} h ago", { value: Math.floor(minutes / 60) });
}

export function formatAlert(
  events: readonly PendingEvent[],
  context: AlertContext,
  config: SentinelConfig,
  slot: "normal" | "last" | "beyond_cap",
): AlertPlan {
  const lastOfDay = slot === "last";
  const n = events.length;
  const listed = events.slice(0, config.alerts.maxListed);
  const lines = [
    n === 1
      ? tr("[CRITICAL] {app} Sentinel: 1 alert")
      : tr("[CRITICAL] {app} Sentinel: {n} alerts", { n }),
  ];
  for (const event of listed) {
    const summary = event.summary ? oneLine(event.summary) : event.rule;
    lines.push(
      `- ${labelOf(event.rule)}: ${summary} (${minutesAgo(context.now, event.createdAt)})`,
    );
  }
  if (n > listed.length)
    lines.push(tr("- and {value} more on the Sentinel page", { value: n - listed.length }));
  if (context.siteUrl) lines.push(`${context.siteUrl.replace(/\/+$/, "")}/sentinela`);
  const count = context.sentToday + 1;
  lines.push(
    slot === "beyond_cap"
      ? tr("(over the limit of {maxPerDay} per day: security, kill switch or sentinel)", {
          maxPerDay: config.alerts.maxPerDay,
        })
      : lastOfDay
        ? tr("({count}/{maxPerDay} today: the rest waits for the next briefing)", {
            count,
            maxPerDay: config.alerts.maxPerDay,
          })
        : tr("({count}/{maxPerDay} today)", { count, maxPerDay: config.alerts.maxPerDay }),
  );

  const subject =
    n === 1
      ? tr("[{app} Sentinel] {value}", { value: labelOf(events[0]?.rule ?? "") })
      : tr("[{app} Sentinel] {n} alerts", { n });
  return {
    events,
    subject: redactSecrets(oneLine(subject)).slice(0, 150),
    text: redactSecrets(lines.join("\n")).slice(0, 3500),
    lastOfDay,
  };
}

function oneLine(text: string): string {
  return text
    .replace(/\p{Cc}+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}
