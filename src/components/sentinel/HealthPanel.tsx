/**
 * ADR-0021 D4 "Liveness" — is the watching machinery alive?
 *
 * One tile per companion service (the sentinel, the gateway's ledger puller, the gateway
 * reconciler): when it last beat, and whether that tick said ok. Fresh means under 15 minutes,
 * the sentinel's own liveness rule. Plus the gateway as the app sees it: installed or not.
 *
 * Both are optional. A service that was never set up is grey and says so, with where to read about it;
 * red is for one that worked and went silent (`serviceState`).
 */
import { tr } from "@/i18n/sentinel";
import type { Heartbeat, ServiceState } from "@/lib/sentinel/overview";
import { isWatched, SERVICE_LABEL, SERVICES, serviceState } from "@/lib/sentinel/overview";

import { CHIP, PANEL, PANEL_TITLE, relative, SETUP_DOC } from "./format";
import { Slot, SLOT } from "./Slot";

const GATEWAY_LABEL: Readonly<Record<string, string>> = {
  ok: tr("gateway working"),
  not_configured: tr("gateway not installed"),
  unreachable: tr("gateway unreachable"),
  timeout: tr("gateway not responding"),
  auth_failed: tr("credential rejected"),
  http_error: tr("gateway error"),
  bad_response: tr("unreadable response"),
  db_error: tr("database error"),
};

const DOT: Readonly<Record<ServiceState | "unknown", string>> = {
  ok: "bg-teal",
  down: "bg-terracotta",
  unset: "bg-text-muted/60",
  unknown: "bg-text-muted/60",
};

/** The panel's one-line verdict. */
function verdict(states: readonly ServiceState[], watched: boolean): string {
  const down = states.filter((state) => state === "down").length;
  if (down === 0 && !states.includes("ok")) return tr("Not set up");
  const health = down === 0 ? tr("All healthy") : tr("{down} silent", { down });
  return watched ? tr("{health}. Alerts after 15 min.", { health }) : `${health}.`;
}

export interface HealthPanelProps {
  /** Null = the read failed: the tiles say so, neither healthy nor silent. */
  heartbeats: readonly Heartbeat[] | null;
  gatewayConfigured: boolean;
  now: Date;
}

export function HealthPanel({ heartbeats, gatewayConfigured, now }: HealthPanelProps) {
  const tiles = (heartbeats ?? []).map((beat) => ({
    beat,
    state: serviceState(beat, gatewayConfigured),
  }));
  const watched = heartbeats === null || isWatched(heartbeats);
  return (
    <section className={PANEL} aria-labelledby="sentinela-health" data-testid="health-panel">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="sentinela-health" className={PANEL_TITLE}>
          {tr("Heartbeats")}
        </h2>
        <p className="text-text-muted text-data">
          {heartbeats === null
            ? tr("Could not read the heartbeats.")
            : verdict(
                tiles.map((tile) => tile.state),
                watched,
              )}
        </p>
      </div>
      <ul className="mt-4 grid gap-x-6 gap-y-4 sm:grid-cols-2 wide:grid-cols-4">
        {heartbeats === null
          ? SERVICES.map((service) => (
              <li
                key={service}
                data-testid="heartbeat"
                data-ok="0"
                data-state="unknown"
                className="flex min-w-0 flex-col gap-1"
              >
                <span className="flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className={`size-2 shrink-0 rounded-full ${DOT.unknown}`}
                  />
                  <span className="text-text truncate text-sm">
                    {SERVICE_LABEL[service] ?? service}
                  </span>
                </span>
                <span className="text-text-muted text-xs">{tr("could not read")}</span>
              </li>
            ))
          : null}
        {tiles.map(({ beat, state }) => (
          <li
            key={beat.service}
            data-testid="heartbeat"
            data-ok={beat.ok ? "1" : "0"}
            data-state={state}
            className="flex min-w-0 flex-col gap-1"
          >
            <span className="flex items-center gap-2">
              <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${DOT[state]}`} />
              <span className="text-text truncate text-sm">
                {SERVICE_LABEL[beat.service] ?? beat.service}
              </span>
            </span>
            <span className="text-text-muted text-xs">
              {beat.beatAt !== null
                ? relative(beat.beatAt, now)
                : state === "unset"
                  ? tr("not set up")
                  : tr("never reported")}
              {beat.detailOk === false ? (
                <span className="text-terracotta"> {tr("(last check failed)")}</span>
              ) : null}
              {state === "unset" ? null : (
                <span className="sr-only">
                  {state === "ok" ? tr(" — working") : tr(" — no heartbeat")}
                </span>
              )}
            </span>
            {beat.service === "reconciler" && beat.gateway !== null ? (
              <span className={`${CHIP} border-border text-text-muted self-start`}>
                {GATEWAY_LABEL[beat.gateway] ?? beat.gateway}
              </span>
            ) : null}
          </li>
        ))}
        <li data-testid="gateway-config" className="flex min-w-0 flex-col gap-1">
          <span className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className={`size-2 shrink-0 rounded-full ${gatewayConfigured ? "bg-teal" : "bg-text-muted/60"}`}
            />
            <span className="text-text truncate text-sm">{tr("Model gateway")}</span>
          </span>
          <span className="text-text-muted text-xs">
            {gatewayConfigured ? tr("connected to the app") : tr("not installed")}
          </span>
        </li>
      </ul>
      {watched && gatewayConfigured ? null : (
        <p className="text-text-muted mt-4 text-xs leading-relaxed" data-testid="health-optional">
          <Slot
            text={
              watched
                ? tr(
                    "The model gateway is optional: without it there are no mandates paid by API. To set it up: {doc}.",
                    { doc: SLOT },
                  )
                : tr(
                    "The sentinel and the model gateway are optional: the kill switch and the mandates work without them, but nothing watches spend or sends alerts. To set them up: {doc}.",
                    { doc: SLOT },
                  )
            }
          >
            <code className="font-mono">{SETUP_DOC}</code>
          </Slot>
        </p>
      )}
    </section>
  );
}
