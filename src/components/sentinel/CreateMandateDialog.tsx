"use client";

/**
 * ADR-0021 D1 — a mandate from a role template, in two clicks: pick the template (it fills
 * capabilities, models, budgets, meter and expiry), choose the agent and the projects, then
 * "Criar e gerar chave". The key appears once, in this same dialog, and is gone when it closes; on
 * the API meter the mandate's LLM-gateway key appears next to it, the same way.
 *
 * Rules the form keeps before the server does (the server and the database check them again):
 *   - projects are never preselected: a mandate names its projects, there is no "all";
 *   - on the API meter only models the gateway prices can be chosen (`gateway_priced_models`;
 *     `mint_mandate_key` refuses the rest); the template's models are the default, minus any the
 *     gateway does not price, which are shown as such;
 *   - the subscription meter carries no € and its models are the template's;
 *   - a template this install cannot run (paid by API with no gateway, or no price list) is shown
 *     after the others, switched off, with the reason;
 *   - the last day is the template's until the owner picks another.
 */
import { tr } from "@/i18n/sentinel";
import Link from "next/link";
import { timeZone } from "@/i18n/config";
import { useId, useMemo, useState, useTransition } from "react";

import type { CreateMandateResult, GatewayKey, MintedKey } from "@/actions/mandates";
import { BUTTON, BUTTON_PRIMARY, FIELD, FIELD_LABEL as LABEL, MetaText } from "@/components/ui";
import { addDays, localDate } from "@/lib/calendar/time";
import { MANDATE_CAPABILITY_LABEL } from "@/lib/format";
import {
  defaultMandateTtlDays,
  MANDATE_MAX_TTL_DAYS,
  splitPricedModels,
} from "@/lib/contracts/workspace-limits";
import { safeAction } from "@/lib/safe-action";

import type { SentinelaActions } from "./actions";
import { eur, METER_LABEL, METER_TITLE, SETUP_DOC } from "./format";
import { GatewayKeyOnce, KeyOnce } from "./KeyOnce";
import { SentinelDialog } from "./SentinelDialog";
import { Slot, SLOT } from "./Slot";
import type { AgentChoice, PricedModelView, ProjectChoice, TemplateView } from "./types";

export interface CreateMandateDialogProps {
  templates: readonly TemplateView[];
  agents: readonly AgentChoice[];
  projects: readonly ProjectChoice[];
  pricedModels: readonly PricedModelView[];
  /** False when there is no LLM gateway, so no api mandate can be made yet. */
  gatewayConfigured?: boolean;
  createMandate: SentinelaActions["createMandate"];
  onClose: () => void;
  onCreated?: () => void;
}

const SECTION = "text-text-muted text-xs";

function budgetLine(t: TemplateView): string {
  if (t.meter === "subscription") return tr("subscription, no €");
  const parts = [
    t.eurPerRun === null ? null : tr("{eurPerRun}/run", { eurPerRun: eur(t.eurPerRun) }),
    t.eurPerDay === null ? null : tr("{eurPerDay}/day", { eurPerDay: eur(t.eurPerDay) }),
    t.eurPerMonth === null ? null : tr("{eurPerMonth}/month", { eurPerMonth: eur(t.eurPerMonth) }),
  ].filter(Boolean);
  return parts.length === 0 ? tr("no limit") : parts.join(", ");
}

export function CreateMandateDialog({
  templates,
  agents,
  projects,
  pricedModels,
  gatewayConfigured = true,
  createMandate,
  onClose,
  onCreated,
}: CreateMandateDialogProps) {
  const ids = useId();
  const [role, setRole] = useState<TemplateView["role"] | null>(null);
  const [agentId, setAgentId] = useState("");
  const [projectIds, setProjectIds] = useState<ReadonlySet<string>>(new Set());
  const [models, setModels] = useState<ReadonlySet<string>>(new Set());
  /** The last day the owner picked; null = the template's. */
  const [pickedDay, setPickedDay] = useState<string | null>(null);
  const [today] = useState(() => localDate(new Date(), timeZone()));
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  /** The plaintexts, for as long as this dialog is open; dropped with it. */
  const [minted, setMinted] = useState<MintedKey | null>(null);
  const [gatewayKey, setGatewayKey] = useState<GatewayKey | null>(null);

  const blocked = (t: TemplateView): string | null => {
    if (t.meter !== "api") return null;
    if (!gatewayConfigured) return tr("Needs a model gateway, not set up here.");
    return pricedModels.length === 0 ? tr("Needs the gateway's price list, still empty.") : null;
  };
  const ordered = [
    ...templates.filter((t) => blocked(t) === null),
    ...templates.filter((t) => blocked(t) !== null),
  ];
  const someBlocked = templates.some((t) => blocked(t) !== null);

  const template = templates.find((t) => t.role === role) ?? null;
  const pricedSet = useMemo(() => new Set(pricedModels.map((p) => p.model)), [pricedModels]);
  const split = template === null ? null : splitPricedModels(template.allowedModels, pricedSet);
  const agent = agents.find((a) => a.id === agentId) ?? null;

  const pickTemplate = (next: TemplateView): void => {
    setRole(next.role);
    setPickedDay(null);
    setError(null);
    setModels(
      new Set(
        next.meter === "api"
          ? splitPricedModels(next.allowedModels, pricedSet).priced
          : next.allowedModels,
      ),
    );
  };

  const toggle = (set: ReadonlySet<string>, value: string): Set<string> => {
    const next = new Set(set);
    if (!next.delete(value)) next.add(value);
    return next;
  };

  const ready =
    template !== null &&
    agent !== null &&
    agent.active &&
    (template.meter === "subscription" || models.size > 0);

  const submit = (): void => {
    if (!ready || template === null) return;
    setError(null);
    startTransition(async () => {
      const result = await safeAction<CreateMandateResult>(() =>
        createMandate({
          role: template.role,
          agentId,
          projectIds: [...projectIds],
          models: [...models],
          ...(pickedDay === null ? {} : { lastDay: pickedDay }),
        }),
      );
      if (!result.ok) {
        setError(result.error.message);
        // The gateway key exists even though the torrelume key was not minted: now or never.
        if ("gatewayKey" in result && result.gatewayKey) setGatewayKey(result.gatewayKey);
        if ("mandateId" in result && result.mandateId) onCreated?.();
        return;
      }
      setGatewayKey(result.gatewayKey ?? null);
      setMinted(result.minted);
      onCreated?.();
    });
  };

  const close = (): void => {
    setMinted(null);
    setGatewayKey(null);
    onClose();
  };

  return (
    <SentinelDialog
      label={tr("New mandate")}
      onClose={close}
      testId="create-mandate"
      wide
      busy={pending}
    >
      {minted !== null ? (
        <KeyOnce
          agentLabel={agent?.name ?? tr("agent")}
          keyValue={minted.key}
          prefix={minted.prefix}
          name={minted.name}
          expiresAt={minted.expiresAt}
          gatewayKey={gatewayKey}
          onDone={close}
        />
      ) : gatewayKey !== null ? (
        <GatewayKeyOnce
          agentLabel={agent?.name ?? tr("agent")}
          gatewayKey={gatewayKey}
          notice={error}
          onDone={close}
        />
      ) : (
        <div className="space-y-5">
          <div>
            {/* ADR-0022 D3 — no eyebrow ("Mandato") above the title: the title is the label. */}
            <h2 className="text-text text-base font-semibold">
              {tr("New mandate from a template")}
            </h2>
            <p className="text-text-muted mt-1 text-xs leading-relaxed">
              {tr(
                "Choose the template, agent and projects. Capabilities, models and budget come from the template; the key is shown once.",
              )}
            </p>
          </div>

          <fieldset>
            <legend className={SECTION}>{tr("1. Template")}</legend>
            <div
              className="mt-2 grid gap-2 sm:grid-cols-2"
              role="radiogroup"
              aria-label={tr("Mandate template")}
            >
              {ordered.map((t, index) => {
                const selected = t.role === role;
                const reason = blocked(t);
                return (
                  <button
                    key={t.role}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-testid={`template-${t.role}`}
                    disabled={reason !== null}
                    data-autofocus={index === 0 ? true : undefined}
                    onClick={() => pickTemplate(t)}
                    className={`focus-visible:ring-teal flex min-w-0 flex-col items-start gap-1 rounded-control border p-3 text-left outline-none focus-visible:ring-2 disabled:cursor-not-allowed ${
                      selected
                        ? "border-teal bg-teal/10"
                        : reason === null
                          ? "border-border hover:border-teal/40 bg-black/30"
                          : "border-border/60 border-dashed"
                    }`}
                  >
                    <span className="flex w-full items-center justify-between gap-2">
                      <span
                        className={`truncate text-sm font-medium ${reason === null ? "text-text" : "text-text-muted"}`}
                      >
                        {t.label}
                      </span>
                      {/* ADR-0022 D4 — the meter is a kind, not a status: plain text. */}
                      <MetaText size="xs" title={METER_TITLE[t.meter]} className="shrink-0">
                        {METER_LABEL[t.meter]}
                      </MetaText>
                    </span>
                    <span className="text-text-muted text-xs">
                      {reason ?? (
                        <>
                          {budgetLine(t)}
                          {tr(", {role} days", { role: defaultMandateTtlDays(t.role) })}
                        </>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
            {someBlocked ? (
              <p className="text-text-muted mt-2 text-xs" data-testid="gateway-needed">
                <Slot
                  text={tr(
                    "Templates paid by API need the model gateway and its price list, which are optional ({doc}). The others work without them.",
                    { doc: SLOT },
                  )}
                >
                  <code className="font-mono">{SETUP_DOC}</code>
                </Slot>
              </p>
            ) : null}
          </fieldset>

          {template === null ? null : (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className={LABEL} htmlFor={`${ids}-agent`}>
                    {tr("2. Agent")}
                  </label>
                  <select
                    id={`${ids}-agent`}
                    data-testid="mandate-agent"
                    className={FIELD}
                    value={agentId}
                    onChange={(event) => setAgentId(event.target.value)}
                  >
                    <option value="">{tr("Choose the agent…")}</option>
                    {agents.map((a) => (
                      <option key={a.id} value={a.id} disabled={!a.active}>
                        {a.name} ({a.slug}){a.active ? "" : tr(" — inactive")}
                      </option>
                    ))}
                  </select>
                  <p className="text-text-muted mt-1 text-xs">
                    {tr("Not in the list?")}{" "}
                    <Link
                      href="/settings#agents"
                      prefetch={false}
                      className="text-teal focus-visible:ring-teal rounded-[2px] underline underline-offset-2 outline-none focus-visible:ring-2"
                    >
                      {tr("Add an agent in Settings")}
                    </Link>
                  </p>
                </div>
                <div>
                  <label className={LABEL} htmlFor={`${ids}-last-day`}>
                    {tr("Last day")}
                  </label>
                  <input
                    id={`${ids}-last-day`}
                    data-testid="mandate-last-day"
                    type="date"
                    className={FIELD}
                    value={pickedDay ?? addDays(today, defaultMandateTtlDays(template.role))}
                    min={today}
                    // One day short of the database's limit, which counts from the moment of creation.
                    max={addDays(today, MANDATE_MAX_TTL_DAYS - 1)}
                    required
                    onChange={(event) => setPickedDay(event.target.value || null)}
                  />
                </div>
                <div className="text-text-muted text-xs leading-relaxed sm:col-span-2">
                  <p className={LABEL}>{tr("Capabilities")}</p>
                  {/* What the mandate may do is a scope: plain text, not a row of pills. */}
                  <p className="text-text text-sm">
                    {template.capabilities.map((cap) => MANDATE_CAPABILITY_LABEL[cap]).join(", ")}
                  </p>
                </div>
              </div>

              <fieldset>
                <legend className={SECTION}>{tr("Projects")}</legend>
                <p className="text-text-muted mt-1 text-xs">
                  {tr("None by default: the mandate only sees the projects you check.")}
                </p>
                <div className="border-border mt-2 grid max-h-44 gap-1 overflow-y-auto rounded-control border p-2 sm:grid-cols-2">
                  {projects.length === 0 ? (
                    <p className="text-text-muted text-xs italic">{tr("No projects.")}</p>
                  ) : (
                    projects.map((p) => (
                      <label
                        key={p.id}
                        className="text-text flex control cursor-pointer items-center gap-2 text-sm"
                      >
                        <input
                          type="checkbox"
                          className="accent-teal size-4 shrink-0"
                          checked={projectIds.has(p.id)}
                          onChange={() => setProjectIds((current) => toggle(current, p.id))}
                        />
                        <span className="truncate">{p.name}</span>
                      </label>
                    ))
                  )}
                </div>
              </fieldset>

              <fieldset data-testid="mandate-models">
                <legend className={SECTION}>{tr("Models")}</legend>
                {template.meter === "api" ? (
                  <>
                    <p className="text-text-muted mt-1 text-xs">
                      {tr(
                        "Only models with a gateway price (€ per million tokens, input / output).",
                      )}
                    </p>
                    <div className="mt-2 grid gap-1 sm:grid-cols-2">
                      {pricedModels.map((p) => (
                        <label
                          key={p.model}
                          className="flex control cursor-pointer items-center gap-2"
                        >
                          <input
                            type="checkbox"
                            className="accent-teal size-4 shrink-0"
                            checked={models.has(p.model)}
                            onChange={() => setModels((current) => toggle(current, p.model))}
                          />
                          <span className="min-w-0">
                            <span className="text-text block truncate font-mono text-xs">
                              {p.model}
                            </span>
                            <span className="text-text-muted block font-mono text-xs">
                              {eur(p.eurInPerMtok)} / {eur(p.eurOutPerMtok)}
                            </span>
                          </span>
                        </label>
                      ))}
                    </div>
                    {split !== null && split.unpriced.length > 0 ? (
                      <p className="text-orange mt-2 text-xs" data-testid="unpriced-models">
                        {tr("From the template, no gateway price (not included): {value}", {
                          value: split.unpriced.join(", "),
                        })}
                      </p>
                    ) : null}
                  </>
                ) : (
                  // Model names are ids: mono, plain, one per line-break opportunity.
                  <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                    {template.allowedModels.map((model) => (
                      <li key={model} className="text-text font-mono text-xs">
                        {model}
                      </li>
                    ))}
                  </ul>
                )}
              </fieldset>
            </>
          )}

          {error === null ? null : (
            <p role="alert" className="text-terracotta text-xs">
              {error}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button type="button" className={BUTTON} onClick={close} disabled={pending}>
              {tr("Cancel")}
            </button>
            <button
              type="button"
              className={BUTTON_PRIMARY}
              disabled={!ready || pending}
              onClick={submit}
              data-testid="mandate-create"
            >
              {pending ? tr("Creating…") : tr("Create and generate key")}
            </button>
          </div>
        </div>
      )}
    </SentinelDialog>
  );
}
