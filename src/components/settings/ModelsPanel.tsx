"use client";

/**
 * Settings → "Modelos · triage do Atlas" (ADR-0010 §3).
 *
 * The triage chain (`app_settings` row `llm.triage`) is the one LLM call the app makes, and
 * until now it was three env vars in the hosting panel. Here it is two rows of data: **Principal** and
 * **Reserva**, each a provider from `LLM_CATALOG` plus a model — a catalog id or, behind
 * "outro…", any id the provider accepts (the catalog is a convenience, never a whitelist).
 *
 * Three rules this panel keeps:
 *
 *   1. **Keys are never shown, only presence.** `providersConfigured` is computed on the server
 *      from `catalogProvider(id).envKey`; a provider without a key is still listed — so the
 *      owner can see what exists — but disabled, with the variable name to set in the hosting panel.
 *   2. **Cost before the call, not after.** Each row prints what one triage call would cost at
 *      the shape the monitor actually sends (~900 in / 120 out), from the catalog prices, so a
 *      switch is a decision with a number next to it. Qwen's Token Plan bills credits, so its
 *      models say "custo por chamada desconhecido" rather than guess a dollar figure.
 *   3. **Nothing is saved until "Guardar".** "Testar" is a live round-trip against the env key
 *      and persists nothing; "Repor predefinição" only loads `DEFAULT_LLM_TRIAGE_SETTINGS` into
 *      the form. The Hermes-side Atlas model on the Hermes host is out of scope (ADR-0010 §3) and the
 *      footer says so, because "modelo do Atlas" means two different things in this operation.
 */

import { tr } from "@/i18n/pages";
import { useId, useState } from "react";

import {
  testLlmModel,
  updateLlmTriageSettings,
  type TestLlmModelResult,
} from "@/actions/llm-settings";
import { BUTTON, BUTTON_PRIMARY, FIELD, FIELD_LABEL as LABEL, MetaGroup } from "@/components/ui";
import { relativeTime } from "@/lib/attachments";
import { formatMoney, formatNumber } from "@/lib/format";
import { catalogProvider, LLM_CATALOG, type CatalogModel } from "@/lib/llm/catalog";
import {
  DEFAULT_LLM_TRIAGE_SETTINGS,
  type LlmChoice,
  type LlmProviderId,
  type LlmTriageSettings,
} from "@/lib/settings/llm";
import { safeAction } from "@/lib/safe-action";

import type { LastLlmDecision } from "@/app/(app)/(admin)/settings/data";

/** Sentinel values for the two `<select>`s — never a provider or model id. */
const CUSTOM_MODEL = "__custom__";
const NO_FALLBACK = "__none__";

/** The shape `/api/jarvis/monitor` actually sends: one task plus the triage prompt. */
const SAMPLE_CALL = { input: 900, output: 120 } as const;

/** Calls per quoted price: one triage call costs a fraction of a cent. */
const PER_CALLS = 1000;

/**
 * A triage call costs a fraction of a cent,
 * where "< 0,01 US$" would hide a 10x price gap and six decimals break the money rule. So the
 * price is quoted per 1000 calls ("0,41 US$ por 1000 chamadas"): two decimals, and the gap shows.
 */
function perThousandCalls(costPerCall: number): string {
  return tr("{value} per {PER_CALLS} calls", {
    value: formatMoney(costPerCall * PER_CALLS, "USD"),
    PER_CALLS: formatNumber(PER_CALLS),
  });
}

/** USD for one triage call, or `null` when the model is free text or priced in credits. */
function callCostUsd(choice: LlmChoice): number | null {
  const model = catalogProvider(choice.provider).models.find((entry) => entry.id === choice.model);
  if (model === undefined || model.input === null || model.output === null) return null;
  return (model.input * SAMPLE_CALL.input + model.output * SAMPLE_CALL.output) / 1_000_000;
}

function modelPriceLabel(model: CatalogModel): string {
  if (model.input === null || model.output === null) return model.note ?? tr("price not published");
  return tr("{input} / {output} US$ per million", {
    input: formatNumber(model.input, 2),
    output: formatNumber(model.output, 2),
  });
}

type ChoiceRowProps = {
  readonly title: string;
  readonly hint: string;
  readonly choice: LlmChoice | null;
  readonly allowNone: boolean;
  readonly providersConfigured: Readonly<Record<LlmProviderId, boolean>>;
  readonly onChange: (next: LlmChoice | null) => void;
};

function ChoiceRow({
  title,
  hint,
  choice,
  allowNone,
  providersConfigured,
  onChange,
}: ChoiceRowProps) {
  const fieldId = useId();
  const [result, setResult] = useState<TestLlmModelResult | null>(null);
  const [testing, setTesting] = useState(false);

  const models = choice === null ? [] : catalogProvider(choice.provider).models;
  // "outro…" is derived, not stored: any model id the catalog does not know is free text.
  const isCustom = choice !== null && !models.some((model) => model.id === choice.model);
  const cost = choice === null || choice.model.trim().length === 0 ? null : callCostUsd(choice);

  function pickProvider(value: string) {
    if (value === NO_FALLBACK) {
      setResult(null);
      onChange(null);
      return;
    }
    const provider = value as LlmProviderId;
    setResult(null);
    onChange({ provider, model: catalogProvider(provider).models[0]?.id ?? "" });
  }

  function pickModel(value: string) {
    if (choice === null) return;
    setResult(null);
    onChange({ provider: choice.provider, model: value === CUSTOM_MODEL ? "" : value });
  }

  async function runTest() {
    if (choice === null || choice.model.trim().length === 0) return;
    setTesting(true);
    setResult(null);
    try {
      setResult(await safeAction(() => testLlmModel(choice)));
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="border-border border-t pt-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-text text-sm font-medium">{title}</h3>
        <p className="text-text-muted text-xs">{hint}</p>
      </div>

      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor={`${fieldId}-provider`} className={LABEL}>
            {tr("Provider")}
          </label>
          <select
            id={`${fieldId}-provider`}
            className={FIELD}
            value={choice?.provider ?? NO_FALLBACK}
            onChange={(event) => pickProvider(event.target.value)}
          >
            {allowNone ? <option value={NO_FALLBACK}>{tr("no fallback")}</option> : null}
            {LLM_CATALOG.map((provider) => (
              <option
                key={provider.id}
                value={provider.id}
                disabled={!providersConfigured[provider.id]}
              >
                {provider.label}
                {providersConfigured[provider.id]
                  ? ""
                  : tr(" (no key: {envKey})", { envKey: provider.envKey })}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor={`${fieldId}-model`} className={LABEL}>
            {tr("Model")}
          </label>
          <select
            id={`${fieldId}-model`}
            className={FIELD}
            disabled={choice === null}
            value={choice === null ? CUSTOM_MODEL : isCustom ? CUSTOM_MODEL : choice.model}
            onChange={(event) => pickModel(event.target.value)}
          >
            {models.map((model) => (
              <option key={model.id} value={model.id}>
                {model.label}, {modelPriceLabel(model)}
              </option>
            ))}
            <option value={CUSTOM_MODEL}>{tr("other…")}</option>
          </select>
        </div>
      </div>

      {choice !== null && isCustom ? (
        <div className="mt-3">
          <label htmlFor={`${fieldId}-custom`} className={LABEL}>
            {tr("Model ID")}
          </label>
          <input
            id={`${fieldId}-custom`}
            type="text"
            className={`${FIELD} font-mono`}
            value={choice.model}
            maxLength={120}
            placeholder={tr("vendor/model")}
            onChange={(event) => onChange({ provider: choice.provider, model: event.target.value })}
          />
        </div>
      ) : null}

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <p className="text-text-muted text-xs">
          {choice === null
            ? tr("no fallback call")
            : cost === null
              ? tr("cost per call unknown")
              : tr("≈ {cost} ({input} in, {output} out each)", {
                  cost: perThousandCalls(cost),
                  input: SAMPLE_CALL.input,
                  output: SAMPLE_CALL.output,
                })}
        </p>
        <button
          type="button"
          className={BUTTON}
          disabled={choice === null || choice.model.trim().length === 0 || testing}
          onClick={() => void runTest()}
        >
          {testing ? tr("Testing…") : tr("Test")}
        </button>
      </div>

      {result === null ? null : result.ok ? (
        <MetaGroup as="p" className="mt-2 break-all">
          {/* A word, not "ok"; the sentences in sans, the figures tabular. */}
          <span className="text-teal">{tr("Responded")}</span>
          <span className="tabular-nums">
            {tr("in {latencyMs} ms", { latencyMs: formatNumber(result.latencyMs) })}
          </span>
          <span className="tabular-nums">
            {tr("{tokensIn} in, {tokensOut} out", {
              tokensIn: formatNumber(result.tokensIn),
              tokensOut: formatNumber(result.tokensOut),
            })}
          </span>
          <span className="tabular-nums">
            {result.costUsd === null
              ? tr("unknown cost")
              : tr("≈ {costUsd} like this one", { costUsd: perThousandCalls(result.costUsd) })}
          </span>
          {/* What the model answered is its raw output: code, so mono. */}
          <span className="font-mono">{result.sample}</span>
        </MetaGroup>
      ) : (
        <p role="alert" className="mt-2">
          <MetaGroup as="span" className="text-terracotta break-all">
            <span className="font-mono">{result.error.code}</span>
            <span>{result.error.message}</span>
          </MetaGroup>
        </p>
      )}
    </div>
  );
}

type SaveState =
  | { readonly status: "idle" }
  | { readonly status: "saved" }
  | { readonly status: "error"; readonly message: string };

export type ModelsPanelProps = {
  readonly settings: LlmTriageSettings;
  readonly providersConfigured: Readonly<Record<LlmProviderId, boolean>>;
  readonly lastDecision: LastLlmDecision | null;
};

export function ModelsPanel({ settings, providersConfigured, lastDecision }: ModelsPanelProps) {
  const [primary, setPrimary] = useState<LlmChoice>(settings.primary);
  const [fallback, setFallback] = useState<LlmChoice | null>(settings.fallback);
  const [saving, setSaving] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>({ status: "idle" });

  const incomplete =
    primary.model.trim().length === 0 || (fallback !== null && fallback.model.trim().length === 0);

  async function save() {
    if (incomplete) return;
    setSaving(true);
    setSaveState({ status: "idle" });
    try {
      const result = await safeAction(() => updateLlmTriageSettings({ primary, fallback }));
      setSaveState(
        result.ok ? { status: "saved" } : { status: "error", message: result.error.message },
      );
    } finally {
      setSaving(false);
    }
  }

  function resetToDefault() {
    setPrimary(DEFAULT_LLM_TRIAGE_SETTINGS.primary);
    setFallback(DEFAULT_LLM_TRIAGE_SETTINGS.fallback);
    setSaveState({ status: "idle" });
  }

  return (
    <section className="panel rounded-panel p-4 sm:p-6">
      <h2 className="text-text text-base font-semibold">{tr("Atlas triage models")}</h2>
      <p className="text-text-muted mt-1 text-sm leading-relaxed">
        {tr(
          "Which model reads each new task and gives the verdict. The fallback steps in when the primary fails. Keys live in the server environment; here you only see whether they exist.",
        )}
      </p>

      <div className="mt-4 flex flex-col gap-4">
        <ChoiceRow
          title={tr("Primary")}
          hint={tr("first attempt of each triage")}
          choice={primary}
          allowNone={false}
          providersConfigured={providersConfigured}
          onChange={(next) => {
            if (next !== null) setPrimary(next);
            setSaveState({ status: "idle" });
          }}
        />
        <ChoiceRow
          title={tr("Fallback")}
          hint={tr("used only when the primary fails")}
          choice={fallback}
          allowNone
          providersConfigured={providersConfigured}
          onChange={(next) => {
            setFallback(next);
            setSaveState({ status: "idle" });
          }}
        />
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={BUTTON_PRIMARY}
          disabled={saving || incomplete}
          onClick={() => void save()}
        >
          {saving ? tr("Saving…") : tr("Save")}
        </button>
        {/* A disabled "Guardar" with no reason used to be a dead end; the button says
            what is missing. */}
        {!saving && incomplete ? (
          <p className="text-text-muted text-xs">
            {tr("A model still needs to be chosen (type the ID after “other…”).")}
          </p>
        ) : null}
        <button type="button" className={BUTTON} disabled={saving} onClick={resetToDefault}>
          {tr("Reset to default")}
        </button>

        {saveState.status === "saved" ? <p className="text-teal text-xs">{tr("Saved.")}</p> : null}
        {saveState.status === "error" ? (
          <p role="alert" className="text-terracotta text-xs">
            {saveState.message}
          </p>
        ) : null}
      </div>

      <div className="border-border/60 text-text-muted mt-4 border-t pt-3 text-xs leading-relaxed">
        <p>
          {lastDecision === null ? (
            tr("Last decision: none yet.")
          ) : (
            <>
              {tr("Last decision: {value},", {
                value:
                  LLM_CATALOG.find((entry) => entry.id === lastDecision.provider)?.label ??
                  lastDecision.provider,
              })}{" "}
              <span className="font-mono">{lastDecision.model}</span>,{" "}
              {relativeTime(lastDecision.at)}
            </>
          )}
        </p>
        <p className="mt-1">
          {tr("The Atlas voice assistant (Telegram, server) runs its own Hermes model")}{" "}
          <span className="font-mono">deepseek-flash</span>
          {tr(", changed in")} <span className="font-mono">profiles/atlas/config.yaml</span>{" "}
          {tr("on the server, not here.")}
        </p>
      </div>
    </section>
  );
}
