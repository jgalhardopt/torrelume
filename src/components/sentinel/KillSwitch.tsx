"use client";

/**
 * ADR-0021 D4 — "Parar tudo" and the way back for the owner's own sessions and the global keys.
 *
 * Parar tudo pauses every active mandate (the Mac sessions too: it is meant to stop everything),
 * suspends every live global key (the Hermes profiles, Atlas, ingest: migration 080), writes one critical event the sentinel pushes to the owner, and runs the gateway reconciler at
 * once so the gateway keys stop too. The dialog says what it does NOT stop: the Hermes profiles'
 * own spend at the model providers (their provider keys are not torrelume's), which only the
 * providers' limits cap. It is behind a confirm step that wants a word typed (`KILL_WORD`; a
 * stray click or a double tap cannot fire it); the confirm button is the one place on the page in
 * `--color-danger` (docs/03: destructive confirmations only). The result says what happened,
 * including the gateway's part.
 *
 * Undo is per mandate (the list below). Two shortcuts: "Retomar as minhas sessões do Mac" when a
 * `mac_sessions` mandate is paused, so the owner's own Claude Code is back with one click, and "Reativar
 * chaves globais" while global keys are suspended (`global_keys_resume`, audited).
 */
import { tr } from "@/i18n/sentinel";
import { useId, useState, useTransition } from "react";

import type { KillSwitchResult, ResumeGlobalKeysResult } from "@/actions/sentinel";
import type { ResumeMacResult } from "@/actions/mandates";
import { BUTTON, BUTTON_DANGER, FIELD, FIELD_LABEL as LABEL } from "@/components/ui";
import { safeAction } from "@/lib/safe-action";

import type { SentinelaActions } from "./actions";
import { SentinelDialog } from "./SentinelDialog";
import { Slot, SLOT } from "./Slot";
import type { GlobalKeysView } from "./types";

/** The word that arms the button, in the instance's language. */
export const KILL_WORD = tr("STOP");

const GATEWAY_STATE: Readonly<Record<string, string>> = {
  ok: tr("gateway updated"),
  not_configured: tr("gateway not installed yet"),
  unreachable: tr("gateway unreachable — the reconciler retries every minute"),
  timeout: tr("gateway not responding — the reconciler retries every minute"),
  auth_failed: tr("gateway rejected the admin credential"),
  http_error: tr("gateway returned an error"),
  bad_response: tr("unreadable gateway response"),
  db_error: tr("the reconciler could not read the database"),
};

export interface KillSwitchProps {
  activeCount: number;
  /** Paused `mac_sessions` mandates: shows "Retomar as minhas sessões do Mac". */
  pausedMacCount: number;
  /** Live and suspended global keys; `suspended > 0` shows "Reativar chaves globais". */
  globalKeys: GlobalKeysView | null;
  actions: Pick<SentinelaActions, "killSwitch" | "resumeMac" | "resumeGlobalKeys">;
  /**
   * The command that also stops the agent containers on the server (`SENTINEL_KILL_COMMAND`); null =
   * this install has none, and the dialog does not mention it.
   */
  killCommand?: string | null;
  /** False when there is no LLM gateway: its keys are not mentioned. */
  gatewayConfigured?: boolean;
  /** False when no sentinel ever ran: nothing will push the critical event to the owner. */
  watched?: boolean;
  onDone?: () => void;
}

type Outcome = Extract<KillSwitchResult, { ok: true }>;

const pausedText = (n: number): string =>
  n === 1 ? tr("{n} mandate paused", { n }) : tr("{n} mandates paused", { n });
const suspendedText = (n: number): string =>
  n === 1 ? tr("{n} global key suspended", { n }) : tr("{n} global keys suspended", { n });
const macResumedText = (n: number): string =>
  n === 1 ? tr("{n} Mac mandate resumed", { n }) : tr("{n} Mac mandates resumed", { n });

/** The global keys line, with how many are active when that could be read. */
function globalKeysText(live: number | null): string {
  if (live === null) {
    return tr("Suspends the global keys (Hermes, Atlas, ingest): they stop working now.");
  }
  return live === 1
    ? tr(
        "Suspends the global keys (Hermes, Atlas, ingest), {n} active: they stop working now.",
        {
          n: live,
        },
        "one",
      )
    : tr("Suspends the global keys (Hermes, Atlas, ingest), {n} active: they stop working now.", {
        n: live,
      });
}

function gatewayText(gateway: NonNullable<Outcome["gateway"]>): string {
  const state = GATEWAY_STATE[gateway.state] ?? gateway.state;
  if (gateway.state === "not_configured") return state;
  const n = gateway.disabled;
  return n === 1
    ? tr("{state}: {n} key turned off", { state, n })
    : tr("{state}: {n} keys turned off", { state, n });
}

export function KillSwitch({
  activeCount,
  pausedMacCount,
  globalKeys,
  actions,
  killCommand = null,
  gatewayConfigured = true,
  watched = true,
  onDone,
}: KillSwitchProps) {
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [macMessage, setMacMessage] = useState<string | null>(null);
  const [keysMessage, setKeysMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [macPending, startMac] = useTransition();
  const [keysPending, startKeys] = useTransition();

  const armed = typed.trim().toUpperCase() === KILL_WORD;

  const close = (): void => {
    setOpen(false);
    setTyped("");
    setReason("");
    setError(null);
    setOutcome(null);
  };

  const fire = (): void => {
    if (!armed) return;
    setError(null);
    startTransition(async () => {
      const result = await safeAction<KillSwitchResult>(() =>
        actions.killSwitch({ reason: reason.trim() || undefined }),
      );
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setOutcome(result);
      onDone?.();
    });
  };

  const resumeMac = (): void => {
    setMacMessage(null);
    startMac(async () => {
      const result = await safeAction<ResumeMacResult>(() => actions.resumeMac());
      if (!result.ok) {
        setMacMessage(result.error.message);
        return;
      }
      setMacMessage(
        result.resumed === 0
          ? tr("No Mac session was paused.")
          : `${macResumedText(result.resumed)}${result.refused > 0 ? tr(", {refused} refused", { refused: result.refused }) : ""}.`,
      );
      onDone?.();
    });
  };

  const resumeKeys = (): void => {
    setKeysMessage(null);
    startKeys(async () => {
      const result = await safeAction<ResumeGlobalKeysResult>(() => actions.resumeGlobalKeys());
      if (!result.ok) {
        setKeysMessage(result.error.message);
        return;
      }
      setKeysMessage(
        result.resumed === 0
          ? tr("No global key was suspended.")
          : result.resumed === 1
            ? tr("{n} global key reactivated.", { n: result.resumed })
            : tr("{n} global keys reactivated.", { n: result.resumed }),
      );
      onDone?.();
    });
  };

  const suspendedKeys = globalKeys?.suspended ?? 0;

  return (
    <div className="flex flex-col items-stretch gap-2 sm:items-end" data-testid="kill-switch">
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-testid="kill-switch-open"
        className="border-terracotta/60 bg-terracotta/10 text-terracotta hover:bg-terracotta/20 focus-visible:ring-terracotta inline-flex control items-center justify-center gap-2 rounded-control border px-4 text-xs font-semibold outline-none focus-visible:ring-2"
      >
        <span aria-hidden="true" className="bg-terracotta inline-block size-2 rounded-full" />
        {tr("Stop everything")}
      </button>
      {pausedMacCount > 0 ? (
        <button
          type="button"
          onClick={resumeMac}
          disabled={macPending}
          data-testid="resume-mac"
          className={`${BUTTON} justify-center`}
        >
          {macPending
            ? tr("Resuming…")
            : tr("Resume my Mac sessions ({pausedMacCount})", { pausedMacCount })}
        </button>
      ) : null}
      {macMessage === null ? null : (
        <p role="status" className="text-text-muted text-xs">
          {macMessage}
        </p>
      )}
      {suspendedKeys > 0 ? (
        <button
          type="button"
          onClick={resumeKeys}
          disabled={keysPending}
          data-testid="resume-global-keys"
          className={`${BUTTON} justify-center`}
        >
          {keysPending
            ? tr("Reactivating…")
            : tr("Reactivate global keys ({suspendedKeys})", { suspendedKeys })}
        </button>
      ) : null}
      {keysMessage === null ? null : (
        <p role="status" className="text-text-muted text-xs">
          {keysMessage}
        </p>
      )}

      {open ? (
        <SentinelDialog
          label={tr("Stop everything")}
          onClose={close}
          testId="kill-switch-dialog"
          busy={pending}
        >
          {outcome === null ? (
            <div className="space-y-3">
              {/* ADR-0022 D3 — no eyebrow ("Kill switch") above the title. */}
              <h2 className="text-text text-base font-semibold">{tr("Stop everything?")}</h2>
              <p className="label">{tr("What stops")}</p>
              <ul
                className="text-text-muted list-disc space-y-1 pl-5 text-sm leading-relaxed"
                data-testid="kill-switch-stops"
              >
                <li>
                  <Slot
                    text={tr(
                      "Pauses all active mandates ({count}, including your Mac sessions if active): the keys of those mandates stop working now.",
                      { count: SLOT },
                    )}
                  >
                    <strong className="text-text">{activeCount}</strong>
                  </Slot>
                </li>
                <li>{globalKeysText(globalKeys === null ? null : globalKeys.live)}</li>
                {gatewayConfigured ? (
                  <li>{tr("Turns off the gateway keys now (and again every minute).")}</li>
                ) : null}
                {killCommand === null ? null : (
                  <li>
                    <Slot
                      text={tr(
                        "On the server, {command} also stops the session and loop containers.",
                        { command: SLOT },
                      )}
                    >
                      <code className="font-mono">{killCommand}</code>
                    </Slot>
                  </li>
                )}
              </ul>
              <p
                className="border-orange/40 bg-orange/10 text-text rounded-control border p-2.5 text-sm leading-relaxed"
                data-testid="kill-switch-does-not-stop"
              >
                <strong className="text-orange">{tr("What does not stop:")}</strong>{" "}
                {tr(
                  "what agents spend with their own provider keys, as Hermes does. Only the limits you set at each provider hold that back.",
                )}
              </p>
              <p className="text-text-muted text-sm leading-relaxed">
                {tr(
                  'To undo: mandate by mandate, here, by you; global keys with "Reactivate global keys".',
                )}
              </p>
              <div>
                <label className={LABEL} htmlFor={`${ids}-reason`}>
                  {tr("Reason (optional)")}
                </label>
                <input
                  id={`${ids}-reason`}
                  className={FIELD}
                  maxLength={300}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  placeholder={tr("e.g. unusual spend on DeepSeek")}
                />
              </div>
              <div>
                <label className={LABEL} htmlFor={`${ids}-confirm`}>
                  {tr("Type {KILL_WORD} to confirm", { KILL_WORD })}
                </label>
                <input
                  id={`${ids}-confirm`}
                  data-autofocus
                  data-testid="kill-switch-confirm-input"
                  className={`${FIELD}`}
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  value={typed}
                  onChange={(event) => setTyped(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") fire();
                  }}
                />
              </div>
              {error === null ? null : (
                <p role="alert" className="text-terracotta text-xs">
                  {error}
                </p>
              )}
              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" className={BUTTON} onClick={close} disabled={pending}>
                  {tr("Cancel")}
                </button>
                <button
                  type="button"
                  className={BUTTON_DANGER}
                  disabled={!armed || pending}
                  onClick={fire}
                  data-testid="kill-switch-fire"
                >
                  {pending ? tr("Stopping…") : tr("Stop everything now")}
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3" data-testid="kill-switch-result" role="status">
              <h2 className="text-text text-base font-semibold">
                {pausedText(outcome.paused)}, {suspendedText(outcome.suspendedKeys)}
              </h2>
              <ul className="text-text-muted space-y-1 text-xs">
                <li>
                  {watched
                    ? tr("critical event #{eventId}: an alert is on its way to you", {
                        eventId: outcome.eventId,
                      })
                    : tr("critical event #{eventId}: listed below, under Events", {
                        eventId: outcome.eventId,
                      })}
                </li>
                <li>
                  {outcome.gateway === null
                    ? tr(
                        "gateway: the immediate step did not run; the reconciler handles it in the next minute",
                      )
                    : gatewayText(outcome.gateway)}
                </li>
                {killCommand === null ? null : (
                  <li>{tr("containers: run {command} on the server", { command: killCommand })}</li>
                )}
                <li>
                  {tr("agents with their own provider keys keep spending: check the limits there")}
                </li>
              </ul>
              <div className="flex justify-end">
                <button type="button" className={BUTTON} onClick={close}>
                  {tr("Close")}
                </button>
              </div>
            </div>
          )}
        </SentinelDialog>
      ) : null}
    </div>
  );
}
