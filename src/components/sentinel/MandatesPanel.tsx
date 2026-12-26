"use client";

/**
 * ADR-0021 D1, D4 — every mandate: who, which projects and models, until when, how much
 * of its budget is used, its keys (prefix only), and the owner's levers.
 *
 *   active  → Pausar (with a reason) · Prolongar · Editar orçamento (api) · Nova chave · Revogar
 *   paused  → Retomar (the owner only; the sentinel never resumes) · Prolongar · Editar orçamento (api)
 *             · Revogar
 *   expired / revoked → read-only (a mandate ends; a new one is made from a template)
 *
 * Pausing and revoking take access away at once (database first, then the gateway reconciler);
 * resuming re-enables only this mandate's gateway key. Revoking is final and asks for a reason in a
 * confirm step whose button is the danger colour. "Nova chave" rotates: a confirm
 * step says the mandate's previous keys stop working, then `mandate_rotate_key` revokes them and
 * mints the new one in one transaction.
 *
 * Over its cap: "Retomar" on an api mandate whose spend today (UTC,
 * the gateway's day) or this month has reached its cap opens a warning with the numbers first — the
 * gateway would answer 402 and the sentinel pause it again within a minute — and offers "Editar
 * orçamento" (€ per day, € per month, tokens/min; `mandate_set_budget` then the gateway key). Under
 * the caps, resuming stays one click. Editing a budget never resumes a mandate.
 */
import { langTag, locale } from "@/i18n/config";
import { tr } from "@/i18n/sentinel";
import { useId, useState, useTransition } from "react";
import Link from "next/link";

import type {
  ExtendResult,
  GatewayKey,
  LeverResult,
  MandateBudget,
  MintKeyResult,
  MintedKey,
  ResumeResult,
  SetBudgetResult,
} from "@/actions/mandates";
import {
  BUTTON,
  BUTTON_DANGER,
  BUTTON_PRIMARY,
  FIELD,
  ErrorState,
  FIELD_LABEL as LABEL,
  MetaText,
} from "@/components/ui";
import { MANDATE_ROLE_LABEL } from "@/lib/format";
import { MANDATE_REASON_MAX, maxMandateExpiry } from "@/lib/contracts/workspace-limits";
import { safeAction } from "@/lib/safe-action";
import { spendTone } from "@/lib/sentinel/overview";
import type { GatewayStep } from "@/lib/sentinel/gateway-grant";

import type { SentinelaActions } from "./actions";
import { CreateMandateDialog } from "./CreateMandateDialog";
import {
  CHIP,
  dateOnly,
  daysUntil,
  eur,
  METER_LABEL,
  METER_TITLE,
  MONTH_UTC,
  PANEL,
  PANEL_TITLE,
  pausedReasonLabel,
  relative,
  STATUS_CLASS,
  STATUS_LABEL,
  TONE_TEXT,
} from "./format";
import { GatewayKeyOnce, KeyOnce } from "./KeyOnce";
import { Meter } from "./Meter";
import { SentinelDialog } from "./SentinelDialog";
import type {
  AgentChoice,
  MandateView,
  PricedModelView,
  ProjectChoice,
  TemplateView,
} from "./types";

export interface MandatesPanelProps {
  mandates: readonly MandateView[];
  templates: readonly TemplateView[];
  agents: readonly AgentChoice[];
  projects: readonly ProjectChoice[];
  pricedModels: readonly PricedModelView[];
  now: Date;
  actions: Pick<
    SentinelaActions,
    "createMandate" | "mintKey" | "pause" | "resume" | "revoke" | "extend" | "setBudget"
  >;
  onChanged?: () => void;
  /** False when there is no LLM gateway: an api template says it needs one. */
  gatewayConfigured?: boolean;
  /** The mandates read failed: say so, never "Nenhum mandato vivo" (ADR-0022 D9). */
  failed?: boolean;
  /**
   * Only the agents read failed: the mandates still draw (as "agente desconhecido", with
   * "Retomar" off and no agent to choose for a new one), under a notice that says why.
   */
  agentsFailed?: boolean;
}

type Dialog =
  | { kind: "pause" | "revoke" | "extend"; mandate: MandateView }
  /** "Nova chave": the confirm step before the rotation. */
  | { kind: "mint"; mandate: MandateView }
  | { kind: "key"; mandate: MandateView; minted: MintedKey; gatewayKey: GatewayKey | null }
  /** A gateway key repaired by resume or extend, shown once. */
  | { kind: "gateway"; mandate: MandateView; gatewayKey: GatewayKey }
  /** "Retomar" on a mandate over its day or month cap: the numbers first. */
  | { kind: "resume"; mandate: MandateView }
  /** "Editar orçamento". */
  | { kind: "budget"; mandate: MandateView }
  | { kind: "create" };

type RowAction = "pause" | "resume" | "revoke" | "extend" | "key" | "budget";

const GATEWAY_STEP: Readonly<Record<GatewayStep, string>> = {
  done: tr("gateway key updated"),
  not_needed: "",
  not_configured: tr("gateway not installed yet"),
  failed: tr("the gateway did not respond — try again or check the heartbeats"),
};

const DAY = 86_400_000;

/* -------------------------------------------------------------------------- */
/* over the cap, and the budget editor          */
/* -------------------------------------------------------------------------- */

const EUR_4 = new Intl.NumberFormat(langTag(), {
  style: "currency",
  currency: "EUR",
  minimumFractionDigits: 4,
  maximumFractionDigits: 4,
});
const EUR_CAP = new Intl.NumberFormat(langTag(), {
  style: "currency",
  currency: "EUR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});
const INTEGER = new Intl.NumberFormat(langTag(), { maximumFractionDigits: 0 });

/** Spend next to its cap: always 4 decimals, so 1,0012 € never reads as the 1,00 € cap. */
export const eurSpent = (value: number): string => EUR_4.format(value);
/** A cap: 2 decimals (up to the 4 the database keeps); under €0.01, 4 (0,0020 €). */
export const eurCap = (value: number): string =>
  value > 0 && value < 0.01 ? EUR_4.format(value) : EUR_CAP.format(value);

export interface OverCap {
  readonly period: "day" | "month";
  readonly spent: number;
  readonly cap: number;
}

/**
 * The caps an api mandate has reached: the gateway refuses (402) once the spend is at the cap, and the
 * sentinel pauses at 100 %. The day is the gateway's, 00:00 UTC.
 */
export function overCaps(
  m: Pick<MandateView, "meter" | "eurPerDay" | "eurPerMonth" | "spend">,
): OverCap[] {
  if (m.meter !== "api") return [];
  const over: OverCap[] = [];
  if (m.eurPerDay !== null && m.spend.todayEur >= m.eurPerDay) {
    over.push({ period: "day", spent: m.spend.todayEur, cap: m.eurPerDay });
  }
  if (m.eurPerMonth !== null && m.spend.monthEur >= m.eurPerMonth) {
    over.push({ period: "month", spent: m.spend.monthEur, cap: m.eurPerMonth });
  }
  return over;
}

/** "Gasto hoje (UTC) 1,0500 € de 1,00 €: retomar agora volta a pausar dentro de um minuto. …" */
export function overCapText(over: readonly OverCap[]): string {
  // The day comes first when both are over (`overCaps`), so only the month can be the second part.
  const parts = over.map((o, i) => {
    const amounts = { spent: eurSpent(o.spent), cap: eurCap(o.cap) };
    if (o.period === "day") return tr("Spent today (UTC) {spent} of {cap}", amounts);
    return i === 0
      ? tr("Spent this month (UTC) {spent} of {cap}", amounts)
      : tr("spent this month (UTC) {spent} of {cap}", amounts);
  });
  return tr("{value}: resuming now pauses it again within a minute. Edit the budget first?", {
    value: parts.join("; "),
  });
}

/**
 * A € field: empty = no cap; "2,5" or "2.5"; at most 4 decimals (numeric(12,4)). In English "1,000" is
 * a thousand, never €1.
 */
export function parseEurField(text: string): number | null | "invalid" {
  const compact = text.replace(/\s/g, "");
  const grouped = locale() === "en" && /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(compact);
  const t = grouped ? compact.replaceAll(",", "") : compact.replace(",", ".");
  if (t === "") return null;
  if (!/^\d{1,8}(\.\d{1,4})?$/.test(t)) return "invalid";
  return Number(t);
}

/**
 * Tokens per minute: a whole number above 0. "200 000" reads as 200000, and so does the language's own
 * grouping: "200.000" in Portuguese, "200,000" in English.
 */
export function parseTokensField(text: string): number | "invalid" {
  const t = text.replace(locale() === "en" ? /[\s,]/g : /[\s.]/g, "");
  if (!/^\d{1,10}$/.test(t)) return "invalid";
  const n = Number(t);
  return n > 0 && n <= 2_147_483_647 ? n : "invalid";
}

const fieldText = (value: number | null): string =>
  value === null ? "" : locale() === "en" ? String(value) : String(value).replace(".", ",");

function budgetSummary(budget: MandateBudget): string {
  const cap = (value: number | null) => (value === null ? tr("no limit") : eurCap(value));
  return tr("{eurPerDay} per day (UTC), {eurPerMonth} per month, {tokensPerMinute} tokens/min", {
    eurPerDay: cap(budget.eurPerDay),
    eurPerMonth: cap(budget.eurPerMonth),
    tokensPerMinute: INTEGER.format(budget.tokensPerMinute),
  });
}

/** Why the editor's figures cannot be sent, in words (the action and the RPC check again). */
function budgetFormError(
  day: number | null | "invalid",
  month: number | null | "invalid",
  tokens: number | "invalid",
  run: number | null,
): string | null {
  if (day === "invalid") return tr("€ per day: a value such as 2.5 (at most 4 decimal places).");
  if (month === "invalid") return tr("€ per month: a value such as 50 (at most 4 decimal places).");
  if (day === null && month === null) {
    return tr("An API mandate needs a daily or monthly limit.");
  }
  if (day !== null && month !== null && day > month) {
    return tr("The daily limit cannot exceed the monthly limit.");
  }
  if (run !== null && ((day !== null && run > day) || (month !== null && run > month))) {
    return tr("The per-run limit ({run}) cannot exceed the daily or monthly limit.", {
      run: eurCap(run),
    });
  }
  if (tokens === "invalid") return tr("Tokens per minute: a whole number greater than 0.");
  return null;
}

function BudgetEditor({
  mandate,
  setBudget,
  onClose,
  onSaved,
}: {
  mandate: MandateView;
  setBudget: SentinelaActions["setBudget"];
  onClose: () => void;
  onSaved: (result: Extract<SetBudgetResult, { ok: true }>) => void;
}) {
  const ids = useId();
  const [day, setDay] = useState(fieldText(mandate.eurPerDay));
  const [month, setMonth] = useState(fieldText(mandate.eurPerMonth));
  const [tokens, setTokens] = useState(
    mandate.tokensPerMinute === null ? "" : String(mandate.tokensPerMinute),
  );
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const save = (): void => {
    const parsedDay = parseEurField(day);
    const parsedMonth = parseEurField(month);
    const parsedTokens = parseTokensField(tokens);
    const problem = budgetFormError(parsedDay, parsedMonth, parsedTokens, mandate.eurPerRun);
    if (problem !== null) {
      setError(problem);
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await safeAction<SetBudgetResult>(() =>
        setBudget(mandate.id, {
          eurPerDay: parsedDay as number | null,
          eurPerMonth: parsedMonth as number | null,
          tokensPerMinute: parsedTokens as number,
          ...(note.trim() ? { note: note.trim() } : {}),
        }),
      );
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      onSaved(result);
    });
  };

  return (
    <SentinelDialog
      label={tr("Edit budget")}
      onClose={onClose}
      testId="budget-dialog"
      busy={pending}
    >
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <h2 className="text-text text-base font-semibold">
          {tr("Budget for {agentName}", { agentName: mandate.agentName })}
        </h2>
        <p className="text-text-muted text-sm leading-relaxed" data-testid="budget-spend">
          {tr(
            "Spent today (UTC) {todayEur}, this month (UTC) {monthEur}. Empty = no limit for that period; at least one is required.",
            {
              todayEur: eurSpent(mandate.spend.todayEur),
              monthEur: eurSpent(mandate.spend.monthEur),
            },
          )}
          {mandate.eurPerRun === null
            ? null
            : tr(" The per-run limit ({eurPerRun}) does not change here.", {
                eurPerRun: eurCap(mandate.eurPerRun),
              })}
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label className={LABEL} htmlFor={`${ids}-day`}>
              {tr("€ per day (UTC)")}
            </label>
            <input
              id={`${ids}-day`}
              data-autofocus
              className={FIELD}
              inputMode="decimal"
              autoComplete="off"
              value={day}
              onChange={(event) => setDay(event.target.value)}
            />
          </div>
          <div>
            <label className={LABEL} htmlFor={`${ids}-month`}>
              {tr("€ per month")}
            </label>
            <input
              id={`${ids}-month`}
              className={FIELD}
              inputMode="decimal"
              autoComplete="off"
              value={month}
              onChange={(event) => setMonth(event.target.value)}
            />
          </div>
          <div>
            <label className={LABEL} htmlFor={`${ids}-tokens`}>
              tokens/min
            </label>
            <input
              id={`${ids}-tokens`}
              className={FIELD}
              inputMode="numeric"
              autoComplete="off"
              value={tokens}
              onChange={(event) => setTokens(event.target.value)}
            />
          </div>
        </div>
        <div>
          <label className={LABEL} htmlFor={`${ids}-note`}>
            {tr("Note (optional)")}
          </label>
          <input
            id={`${ids}-note`}
            className={FIELD}
            maxLength={MANDATE_REASON_MAX}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
        <p className="text-text-muted text-xs leading-relaxed">
          {tr(
            "The gateway key gets the same limits. Saving does not resume the mandate: a paused mandate stays paused until you resume it.",
          )}
        </p>
        {error === null ? null : (
          <p role="alert" className="text-terracotta text-xs">
            {error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={BUTTON} onClick={onClose} disabled={pending}>
            {tr("Cancel")}
          </button>
          <button
            type="submit"
            className={BUTTON_PRIMARY}
            disabled={pending}
            data-testid="budget-save"
          >
            {pending ? tr("Saving…") : tr("Save budget")}
          </button>
        </div>
      </form>
    </SentinelDialog>
  );
}

/** The extend presets: +30 d and +90 d from the later of now and the current expiry, and the max. */
export function extendOptions(m: Pick<MandateView, "createdAt" | "expiresAt">, now: Date) {
  const max = maxMandateExpiry(m.createdAt).getTime();
  const from = Math.max(now.getTime(), Date.parse(m.expiresAt));
  return [
    { label: tr("+30 days"), at: Math.min(from + 30 * DAY, max) },
    { label: tr("+90 days"), at: Math.min(from + 90 * DAY, max) },
    { label: tr("Maximum"), at: max },
  ].map((option) => ({ ...option, useful: option.at > Date.parse(m.expiresAt) + 60_000 }));
}

function BudgetLine({ label, used, cap }: { label: string; used: number; cap: number | null }) {
  const tone = spendTone(used, cap);
  return (
    <div className="min-w-0 space-y-1">
      <p className="text-text-muted flex justify-between gap-2 text-xs">
        <span>{label}</span>
        <span className="tabular-nums">
          <span className={cap === null ? "text-text" : TONE_TEXT[tone]}>{eur(used)}</span>
          {cap === null ? tr(", no limit") : ` / ${eur(cap)}`}
        </span>
      </p>
      {cap === null ? null : (
        <Meter
          percent={(used / cap) * 100}
          tone={tone}
          label={tr("{label}: {used} of {cap}", { label, used: eur(used), cap: eur(cap) })}
        />
      )}
    </div>
  );
}

function MandateRow({
  mandate,
  now,
  busy,
  onAction,
}: {
  mandate: MandateView;
  now: Date;
  busy: boolean;
  onAction: (kind: RowAction, mandate: MandateView) => void;
}) {
  const days = daysUntil(mandate.expiresAt, now);
  const live = mandate.status === "active" || mandate.status === "paused";
  const activeKeys = mandate.keys.filter((key) => key.revokedAt === null);
  const lastUse = activeKeys
    .map((key) => key.lastUsedAt)
    .filter((at): at is string => at !== null)
    .sort()
    .at(-1);
  const reason = pausedReasonLabel(mandate.pausedReason);

  return (
    <li data-testid="mandate-row" data-status={mandate.status} className="space-y-3 py-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <p className="flex flex-wrap items-center gap-2">
            <span
              className={`${CHIP} ${STATUS_CLASS[mandate.status]}`}
              data-testid="mandate-status"
            >
              {STATUS_LABEL[mandate.status]}
            </span>
            <span className="text-text text-sm font-medium">{mandate.agentName}</span>
            <span className="text-text-muted font-mono text-xs">{mandate.agentSlug}</span>
            {/* The status is the only pill: the role and the meter are kinds,
                so they are plain muted text, not chips in teal/orange. */}
            {mandate.role === null ? null : (
              <MetaText size="xs">{MANDATE_ROLE_LABEL[mandate.role]}</MetaText>
            )}
            <MetaText size="xs" title={METER_TITLE[mandate.meter]}>
              {METER_LABEL[mandate.meter]}
            </MetaText>
          </p>
          {reason === null || mandate.status === "active" ? null : (
            <p className="text-orange text-xs">
              {mandate.status === "paused" ? tr("paused", undefined, "state") : tr("reason")}:{" "}
              {reason}
            </p>
          )}
        </div>
        {live ? (
          <div className="flex flex-wrap gap-1.5">
            {mandate.status === "active" ? (
              <button
                type="button"
                className={BUTTON}
                disabled={busy}
                onClick={() => onAction("pause", mandate)}
              >
                {tr("Pause")}
              </button>
            ) : (
              <button
                type="button"
                className={BUTTON_PRIMARY}
                disabled={busy || !mandate.agentActive}
                title={mandate.agentActive ? undefined : tr("The agent is inactive")}
                data-testid="mandate-resume"
                onClick={() => onAction("resume", mandate)}
              >
                {tr("Resume")}
              </button>
            )}
            <button
              type="button"
              className={BUTTON}
              disabled={busy}
              onClick={() => onAction("extend", mandate)}
            >
              {tr("Extend")}
            </button>
            {mandate.meter === "api" ? (
              <button
                type="button"
                className={BUTTON}
                disabled={busy}
                data-testid="mandate-budget-edit"
                onClick={() => onAction("budget", mandate)}
              >
                {tr("Edit budget")}
              </button>
            ) : null}
            {mandate.status === "active" ? (
              <button
                type="button"
                className={BUTTON}
                disabled={busy}
                data-testid="mandate-mint"
                onClick={() => onAction("key", mandate)}
              >
                {tr("New key")}
              </button>
            ) : null}
            <button
              type="button"
              className={`${BUTTON} hover:border-terracotta hover:text-terracotta`}
              disabled={busy}
              onClick={() => onAction("revoke", mandate)}
            >
              {tr("Revoke")}
            </button>
          </div>
        ) : null}
      </div>

      <dl className="text-text-muted grid gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
        <div className="flex min-w-0 gap-1.5">
          <dt className="shrink-0">{tr("projects")}</dt>
          <dd className="text-text min-w-0 wrap-anywhere">
            {mandate.projectNames.length === 0 ? tr("none") : mandate.projectNames.join(", ")}
          </dd>
        </div>
        <div className="flex min-w-0 gap-1.5">
          <dt className="shrink-0">{tr("expires")}</dt>
          <dd className={days < 14 && live ? "text-orange" : "text-text"}>
            {dateOnly(mandate.expiresAt)}{" "}
            {live ? (days < 0 ? tr("(past)") : days === 0 ? tr("(today)") : `(${days} d)`) : null}
          </dd>
        </div>
        <div className="flex min-w-0 gap-1.5 sm:col-span-2">
          <dt className="shrink-0">{tr("models")}</dt>
          <dd className="text-text min-w-0 font-mono wrap-anywhere">
            {mandate.allowedModels.join(", ") || "—"}
          </dd>
        </div>
        <div className="flex min-w-0 gap-1.5 sm:col-span-2">
          <dt className="shrink-0">{tr("keys")}</dt>
          <dd className="min-w-0 wrap-anywhere">
            {activeKeys.length === 0 ? (
              <span className={live ? "text-orange" : ""}>{tr("none active")}</span>
            ) : (
              <span className="text-text">
                {activeKeys.map((key) => `${key.prefix}…`).join(", ")}
                <span className="text-text-muted">
                  {" "}
                  (
                  {lastUse === undefined
                    ? tr("never used")
                    : tr("used {lastUse}", { lastUse: relative(lastUse, now) })}
                  )
                </span>
              </span>
            )}
          </dd>
        </div>
      </dl>

      {mandate.meter === "api" ? (
        <div className="grid gap-3 sm:grid-cols-2" data-testid="mandate-budget">
          <BudgetLine
            label={tr("day (UTC)")}
            used={mandate.spend.todayEur}
            cap={mandate.eurPerDay}
          />
          <BudgetLine label={MONTH_UTC} used={mandate.spend.monthEur} cap={mandate.eurPerMonth} />
        </div>
      ) : null}
    </li>
  );
}

/** The mandate's live keys by prefix, for the "Nova chave" confirm step. */
function liveKeysLabel(mandate: MandateView): string {
  const live = mandate.keys.filter((key) => key.revokedAt === null);
  return live.length === 0 ? tr("none is active") : live.map((key) => `${key.prefix}…`).join(", ");
}

export function MandatesPanel({
  mandates,
  templates,
  agents,
  projects,
  pricedModels,
  now,
  actions,
  onChanged,
  gatewayConfigured = true,
  failed = false,
  agentsFailed = false,
}: MandatesPanelProps) {
  const ids = useId();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [showEnded, setShowEnded] = useState(false);

  const live = mandates.filter((m) => m.status === "active" || m.status === "paused");
  const ended = mandates.filter((m) => m.status === "revoked" || m.status === "expired");

  const done = (text: string): void => {
    setMessage({ tone: "ok", text });
    setDialog(null);
    setDialogError(null);
    onChanged?.();
  };

  /** A repaired gateway key: shown once in its own dialog; the lever's outcome on the panel. */
  const showGatewayKey = (mandate: MandateView, gatewayKey: GatewayKey, text: string): void => {
    setMessage({ tone: "ok", text });
    setDialogError(null);
    setDialog({ kind: "gateway", mandate, gatewayKey });
    onChanged?.();
  };

  const resume = (mandate: MandateView): void => {
    startTransition(async () => {
      const result = await safeAction<ResumeResult>(() => actions.resume(mandate.id));
      if (!result.ok) {
        setMessage({ tone: "error", text: result.error.message });
        return;
      }
      const gateway = GATEWAY_STEP[result.gateway];
      const text = result.changed
        ? tr("{agentSlug} mandate resumed{value}.", {
            agentSlug: mandate.agentSlug,
            value: gateway ? `; ${gateway}` : "",
          })
        : tr("The mandate was already active.");
      if (result.gatewayKey) {
        showGatewayKey(mandate, result.gatewayKey, text);
        return;
      }
      done(text);
    });
  };

  /** "Editar orçamento" saved: what changed, what the gateway did, and that a pause stays a pause. */
  const budgetSaved = (
    mandate: MandateView,
    result: Extract<SetBudgetResult, { ok: true }>,
  ): void => {
    setDialog(null);
    setDialogError(null);
    onChanged?.();
    if (result.gateway === "failed") {
      // The database kept the change; the reconciler disables a key whose budgets differ, and only
      // "Retomar" ever enables one again.
      const next =
        result.status === "paused"
          ? tr("Save again before resuming.")
          : tr(
              "Save again; if the key gets turned off in the meantime, pause and resume the mandate.",
            );
      setMessage({
        tone: "error",
        text: tr(
          "{agentSlug} budget saved, but the gateway did not respond: the key still has the old limits and the reconciler turns it off until they match. {next}",
          { agentSlug: mandate.agentSlug, next },
        ),
      });
      return;
    }
    const gateway = GATEWAY_STEP[result.gateway];
    const head = result.changed
      ? tr("{agentSlug} budget: {budget}", {
          agentSlug: mandate.agentSlug,
          budget: budgetSummary(result.budget),
        })
      : tr("{agentSlug} already had this budget", { agentSlug: mandate.agentSlug });
    const paused =
      result.status === "paused"
        ? tr(" The mandate is still paused: resume it when you want.")
        : "";
    setMessage({ tone: "ok", text: `${head}${gateway ? `; ${gateway}` : ""}.${paused}` });
  };

  const onAction = (kind: RowAction, mandate: MandateView): void => {
    setMessage(null);
    setDialogError(null);
    if (kind === "pause") {
      setReason(tr("paused by {owner} (Sentinel page)"));
      setDialog({ kind, mandate });
    } else if (kind === "revoke") {
      setReason("");
      setDialog({ kind, mandate });
    } else if (kind === "extend" || kind === "budget") {
      setDialog({ kind, mandate });
    } else if (kind === "key") {
      setDialog({ kind: "mint", mandate });
    } else if (overCaps(mandate).length > 0) {
      // Over a cap: resuming now would be undone within a minute. Say so with the numbers first.
      setDialog({ kind: "resume", mandate });
    } else {
      resume(mandate);
    }
  };

  /** After the confirm step: revoke the old keys and mint one (one transaction in the database). */
  const confirmMint = (mandate: MandateView): void => {
    setDialogError(null);
    startTransition(async () => {
      const result = await safeAction<MintKeyResult>(() => actions.mintKey(mandate.id));
      if (!result.ok) {
        setDialogError(result.error.message);
        return;
      }
      setDialog({
        kind: "key",
        mandate,
        minted: result.minted,
        gatewayKey: result.gatewayKey ?? null,
      });
      if (result.gateway === "failed" || result.gateway === "not_configured") {
        setMessage({
          tone: "error",
          text: tr("LLM gateway key still to be created: {value}.", {
            value: GATEWAY_STEP[result.gateway],
          }),
        });
      } else {
        setMessage({
          tone: "ok",
          text:
            result.revoked === 0
              ? tr("New key for {agentSlug}.", { agentSlug: mandate.agentSlug })
              : result.revoked === 1
                ? tr("New key for {agentSlug}; {revoked} previous key revoked.", {
                    agentSlug: mandate.agentSlug,
                    revoked: result.revoked,
                  })
                : tr("New key for {agentSlug}; {revoked} previous keys revoked.", {
                    agentSlug: mandate.agentSlug,
                    revoked: result.revoked,
                  }),
        });
      }
      onChanged?.();
    });
  };

  const confirmLever = (kind: "pause" | "revoke", mandate: MandateView): void => {
    setDialogError(null);
    startTransition(async () => {
      const call = kind === "pause" ? actions.pause : actions.revoke;
      const result = await safeAction<LeverResult>(() => call(mandate.id, reason));
      if (!result.ok) {
        setDialogError(result.error.message);
        return;
      }
      const { agentSlug } = mandate;
      const later = result.gateway === null;
      const applied =
        kind === "pause"
          ? later
            ? tr("{agentSlug} mandate paused; the gateway follows within a minute.", { agentSlug })
            : tr("{agentSlug} mandate paused.", { agentSlug })
          : later
            ? tr("{agentSlug} mandate revoked; the gateway follows within a minute.", { agentSlug })
            : tr("{agentSlug} mandate revoked.", { agentSlug });
      done(
        result.changed
          ? applied
          : kind === "pause"
            ? tr("Nothing changed: the mandate was no longer active.")
            : tr("Nothing changed: the mandate was no longer live."),
      );
    });
  };

  const confirmExtend = (mandate: MandateView, at: number): void => {
    setDialogError(null);
    startTransition(async () => {
      const result = await safeAction<ExtendResult>(() =>
        actions.extend(mandate.id, new Date(at).toISOString()),
      );
      if (!result.ok) {
        setDialogError(result.error.message);
        return;
      }
      const gateway = GATEWAY_STEP[result.gateway];
      const text = tr("Valid until {expiresAt}{value}.", {
        expiresAt: dateOnly(result.expiresAt),
        value: gateway ? `; ${gateway}` : "",
      });
      if (result.gatewayKey) {
        showGatewayKey(mandate, result.gatewayKey, text);
        return;
      }
      done(text);
    });
  };

  return (
    <section className={PANEL} aria-labelledby="sentinela-mandates" data-testid="mandates-panel">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="sentinela-mandates" className={`${PANEL_TITLE}`}>
            {/* No "(0)" over a list that was never read. */}
            {failed ? tr("Mandates") : tr("Mandates ({count})", { count: live.length })}
          </h2>
        </div>
        <button
          type="button"
          className={BUTTON_PRIMARY}
          onClick={() => {
            setMessage(null);
            setDialog({ kind: "create" });
          }}
          data-testid="mandate-new"
        >
          {tr("＋ New mandate")}
        </button>
      </div>

      {message === null ? null : (
        <p
          role={message.tone === "error" ? "alert" : "status"}
          // A confirmation is a sentence: sans (ADR-0022 D2).
          className={`mt-3 text-sm ${message.tone === "error" ? "text-terracotta" : "text-teal"}`}
        >
          {message.text}
        </p>
      )}

      {!failed && agentsFailed ? (
        <div
          className="mt-4 flex flex-wrap items-center justify-between gap-3"
          data-testid="mandates-agents-error"
        >
          <p className="text-terracotta max-w-prose text-sm">
            {tr(
              "Could not read the agents: mandates show no agent name and, until the read works again, you cannot resume or create mandates.",
            )}
          </p>
          <Link className={BUTTON} href="/sentinela">
            {tr("Try again")}
          </Link>
        </div>
      ) : null}

      {failed ? (
        <ErrorState
          className="mt-4"
          data-testid="mandates-error"
          title={tr("Could not read the mandates.")}
          // Nothing is listed, so the sentence says what failed and what to do.
          description={tr(
            "Only the read failed; the mandates were not changed. Try again shortly.",
          )}
          action={
            <Link className={BUTTON} href="/sentinela">
              {tr("Try again")}
            </Link>
          }
        />
      ) : live.length === 0 ? (
        <p className="text-text-muted mt-4 text-sm" data-testid="mandates-empty">
          {tr("No live mandates. No agent can use {app} or the models until you create one.")}
        </p>
      ) : (
        <ul className="divide-border border-border mt-4 divide-y border-t">
          {live.map((mandate) => (
            <MandateRow
              key={mandate.id}
              mandate={mandate}
              now={now}
              busy={pending}
              onAction={onAction}
            />
          ))}
        </ul>
      )}

      {ended.length === 0 ? null : (
        <div className="mt-4">
          <button
            type="button"
            aria-expanded={showEnded}
            onClick={() => setShowEnded((open) => !open)}
            className="text-text-muted hover:text-teal focus-visible:ring-teal inline-flex control items-center gap-1.5 rounded-control text-xs outline-none focus-visible:ring-2"
          >
            <span aria-hidden="true">{showEnded ? "▾" : "▸"}</span>
            {tr("Ended ({count})", { count: ended.length }, "state")}
          </button>
          {showEnded ? (
            <ul className="mt-2 space-y-2 opacity-75">
              {ended.map((mandate) => (
                <MandateRow
                  key={mandate.id}
                  mandate={mandate}
                  now={now}
                  busy={pending}
                  onAction={onAction}
                />
              ))}
            </ul>
          ) : null}
        </div>
      )}

      {dialog?.kind === "create" ? (
        <CreateMandateDialog
          templates={templates}
          agents={agents}
          projects={projects}
          pricedModels={pricedModels}
          gatewayConfigured={gatewayConfigured}
          createMandate={actions.createMandate}
          onClose={() => setDialog(null)}
          onCreated={onChanged}
        />
      ) : null}

      {dialog?.kind === "mint" ? (
        <SentinelDialog
          label={tr("New key")}
          onClose={() => setDialog(null)}
          testId="mint-confirm-dialog"
          busy={pending}
        >
          <div className="space-y-3">
            <h2 className="text-text text-base font-semibold">
              {tr("New key for {agentName}?", { agentName: dialog.mandate.agentName })}
            </h2>
            <p className="text-text-muted text-sm leading-relaxed" data-testid="mint-confirm-text">
              {tr(
                "The previous keys of this mandate stop working ({mandate}): they are revoked now and stay on record. Update the key where the agent uses it (TORRELUME_KEY). The new one is shown only once.",
                { mandate: liveKeysLabel(dialog.mandate) },
              )}
            </p>
            {dialogError === null ? null : (
              <p role="alert" className="text-terracotta text-xs">
                {dialogError}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className={BUTTON}
                onClick={() => setDialog(null)}
                disabled={pending}
              >
                {tr("Cancel")}
              </button>
              <button
                type="button"
                className={BUTTON_DANGER}
                disabled={pending}
                onClick={() => confirmMint(dialog.mandate)}
                data-testid="mint-confirm"
              >
                {pending ? tr("Generating…") : tr("Revoke old keys and generate")}
              </button>
            </div>
          </div>
        </SentinelDialog>
      ) : null}

      {dialog?.kind === "key" ? (
        <SentinelDialog label={tr("New key")} onClose={() => setDialog(null)} testId="mint-dialog">
          <KeyOnce
            agentLabel={dialog.mandate.agentName}
            keyValue={dialog.minted.key}
            prefix={dialog.minted.prefix}
            name={dialog.minted.name}
            expiresAt={dialog.minted.expiresAt}
            gatewayKey={dialog.gatewayKey}
            onDone={() => setDialog(null)}
          />
        </SentinelDialog>
      ) : null}

      {dialog?.kind === "gateway" ? (
        <SentinelDialog
          label={tr("LLM gateway key")}
          onClose={() => setDialog(null)}
          testId="gateway-key-dialog"
        >
          <GatewayKeyOnce
            agentLabel={dialog.mandate.agentName}
            gatewayKey={dialog.gatewayKey}
            onDone={() => setDialog(null)}
          />
        </SentinelDialog>
      ) : null}

      {dialog?.kind === "pause" || dialog?.kind === "revoke" ? (
        <SentinelDialog
          label={dialog.kind === "pause" ? tr("Pause mandate") : tr("Revoke mandate")}
          onClose={() => setDialog(null)}
          testId={`${dialog.kind}-dialog`}
          busy={pending}
        >
          <div className="space-y-3">
            <h2 className="text-text text-base font-semibold">
              {dialog.kind === "pause"
                ? tr("Pause the mandate of {agentName}?", { agentName: dialog.mandate.agentName })
                : tr("Revoke the mandate of {agentName}?", { agentName: dialog.mandate.agentName })}
            </h2>
            <p className="text-text-muted text-sm leading-relaxed">
              {dialog.kind === "pause"
                ? tr(
                    "The keys stop working now and the gateway key is turned off. Resume whenever you want.",
                  )
                : tr(
                    "Final: the keys are revoked and the gateway key deleted. To return, create a new mandate.",
                  )}
            </p>
            <div>
              <label className={LABEL} htmlFor={`${ids}-reason`}>
                {tr("Reason")}
              </label>
              <input
                id={`${ids}-reason`}
                data-autofocus
                className={FIELD}
                maxLength={MANDATE_REASON_MAX}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </div>
            {dialogError === null ? null : (
              <p role="alert" className="text-terracotta text-xs">
                {dialogError}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className={BUTTON}
                onClick={() => setDialog(null)}
                disabled={pending}
              >
                {tr("Cancel")}
              </button>
              <button
                type="button"
                className={dialog.kind === "pause" ? BUTTON_PRIMARY : BUTTON_DANGER}
                disabled={pending || reason.trim().length === 0}
                onClick={() => confirmLever(dialog.kind as "pause" | "revoke", dialog.mandate)}
                data-testid={`${dialog.kind}-confirm`}
              >
                {pending
                  ? tr("Applying…")
                  : dialog.kind === "pause"
                    ? tr("Pause")
                    : tr("Revoke for good")}
              </button>
            </div>
          </div>
        </SentinelDialog>
      ) : null}

      {dialog?.kind === "resume" ? (
        <SentinelDialog
          label={tr("Resume mandate")}
          onClose={() => setDialog(null)}
          testId="resume-dialog"
          busy={pending}
        >
          <div className="space-y-3">
            <h2 className="text-text text-base font-semibold">
              {tr("Resume the mandate of {agentName}?", { agentName: dialog.mandate.agentName })}
            </h2>
            <p className="text-orange text-sm leading-relaxed" data-testid="resume-over-cap">
              {overCapText(overCaps(dialog.mandate))}
            </p>
            <p className="text-text-muted text-xs leading-relaxed">
              {tr(
                "The gateway rejects calls above the limit (402) and the sentinel pauses the mandate again. The gateway day starts at 00:00 UTC.",
              )}
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className={BUTTON}
                onClick={() => setDialog(null)}
                disabled={pending}
              >
                {tr("Cancel")}
              </button>
              <button
                type="button"
                className={BUTTON}
                disabled={pending}
                data-testid="resume-anyway"
                onClick={() => {
                  const { mandate } = dialog;
                  setDialog(null);
                  resume(mandate);
                }}
              >
                {tr("Resume anyway")}
              </button>
              <button
                type="button"
                data-autofocus
                className={BUTTON_PRIMARY}
                disabled={pending}
                data-testid="resume-edit-budget"
                onClick={() => setDialog({ kind: "budget", mandate: dialog.mandate })}
              >
                {tr("Edit budget")}
              </button>
            </div>
          </div>
        </SentinelDialog>
      ) : null}

      {dialog?.kind === "budget" ? (
        <BudgetEditor
          key={dialog.mandate.id}
          mandate={dialog.mandate}
          setBudget={actions.setBudget}
          onClose={() => setDialog(null)}
          onSaved={(result) => budgetSaved(dialog.mandate, result)}
        />
      ) : null}

      {dialog?.kind === "extend" ? (
        <SentinelDialog
          label={tr("Extend mandate")}
          onClose={() => setDialog(null)}
          testId="extend-dialog"
          busy={pending}
        >
          <div className="space-y-3">
            <h2 className="text-text text-base font-semibold">{tr("Extend expiry")}</h2>
            <p className="text-text-muted text-sm leading-relaxed">
              {tr(
                "Now until {expiresAt}. A mandate lasts at most 366 days from when it was created ({value}).",
                {
                  expiresAt: dateOnly(dialog.mandate.expiresAt),
                  value: dateOnly(maxMandateExpiry(dialog.mandate.createdAt).toISOString()),
                },
              )}
            </p>
            <div className="grid gap-2 sm:grid-cols-3">
              {extendOptions(dialog.mandate, now).map((option) => (
                <button
                  key={option.label}
                  type="button"
                  className={`${BUTTON} flex-col items-start`}
                  disabled={pending || !option.useful}
                  onClick={() => confirmExtend(dialog.mandate, option.at)}
                >
                  <span>{option.label}</span>
                  <span className="text-text-muted normal-case">
                    {tr("until {value}", { value: dateOnly(new Date(option.at).toISOString()) })}
                  </span>
                </button>
              ))}
            </div>
            {dialogError === null ? null : (
              <p role="alert" className="text-terracotta text-xs">
                {dialogError}
              </p>
            )}
            <div className="flex justify-end">
              <button
                type="button"
                className={BUTTON}
                onClick={() => setDialog(null)}
                disabled={pending}
              >
                {tr("Cancel")}
              </button>
            </div>
          </div>
        </SentinelDialog>
      ) : null}
    </section>
  );
}
