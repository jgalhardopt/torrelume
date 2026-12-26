"use client";

/**
 * A mandate key, shown exactly once — and the mandate's LLM-gateway key
 * next to it when one was just created (an api mandate, or a repair by «Nova chave», resume or
 * extend).
 *
 * The plaintext lives only in the caller's dialog state for as long as this is on screen; the
 * caller drops it when the dialog closes (`onDone`), and nothing here logs, stores or re-sends it
 * (no console, no storage, no URL). The database keeps only its sha256 and the 8-character prefix,
 * so after this the table can only ever show `gsk_abcd…`; of the gateway key it keeps only the id.
 * The copy box is the settings page's (`CopyBox`), without its hand-off sentence:
 * this dialog is the owner's own. The variable is `TORRELUME_KEY`, the one the Claude Code pack and
 * the manual use.
 */
import { tr } from "@/i18n/sentinel";
import type { GatewayKey } from "@/actions/mandates";
import { CopyBox } from "@/components/settings/CopyBox";
import { BUTTON_PRIMARY, MetaGroup, MetaText, SectionLabel } from "@/components/ui";

import { dateTime } from "./format";

export interface KeyOnceProps {
  agentLabel: string;
  keyValue: string;
  prefix: string;
  name: string;
  expiresAt: string;
  /** The gateway key created by the same action, if any: a second copy box. */
  gatewayKey?: GatewayKey | null;
  onDone: () => void;
}

/** The gateway key's copy box and how to use it (no heading of its own). */
function GatewayKeyBox({ gatewayKey }: { gatewayKey: GatewayKey }) {
  return (
    <div className="space-y-1" data-testid="gateway-key-once">
      <SectionLabel as="h3">{tr("LLM gateway key")}</SectionLabel>
      <MetaText label="id" mono size="xs">
        {gatewayKey.id}
      </MetaText>
      <CopyBox value={gatewayKey.value} englishNote={false} />
      <p className="text-text-muted text-xs leading-relaxed">
        {tr("This is the credential for model calls: the agent sends it in the header")}{" "}
        <code className="text-teal font-mono">Authorization: Bearer sk-bf-…</code>{" "}
        {tr(
          "(never in a repository file). It covers this mandate's models, budget and expiry; pausing turns it off, revoking deletes it.",
        )}
      </p>
    </div>
  );
}

export function KeyOnce({
  agentLabel,
  keyValue,
  prefix,
  name,
  expiresAt,
  gatewayKey,
  onDone,
}: KeyOnceProps) {
  return (
    <div className="space-y-3" data-testid="key-once">
      <div>
        {/* ADR-0022 D3 — no eyebrow ("Chave gerada") above the title. */}
        <h2 className="text-text text-base font-semibold">
          {tr("MCP key for {agentLabel}", { agentLabel })}
        </h2>
        <MetaGroup as="p" className="mt-1">
          <span>{name}</span>
          <MetaText mono size="xs">
            {prefix}…
          </MetaText>
          <span>{tr("Valid until {expiresAt}", { expiresAt: dateTime(expiresAt) })}</span>
        </MetaGroup>
      </div>
      <CopyBox value={keyValue} englishNote={false} />
      <p className="text-text-muted text-xs leading-relaxed">
        {tr("Put it in the agent's")} <code className="text-teal font-mono">TORRELUME_KEY</code>{" "}
        {tr(
          'variable (never in a repository file). Pausing or revoking the mandate turns it off; for another one, use "New key".',
        )}
      </p>
      {gatewayKey ? <GatewayKeyBox gatewayKey={gatewayKey} /> : null}
      <div className="flex justify-end">
        <button
          type="button"
          className={BUTTON_PRIMARY}
          onClick={onDone}
          data-testid="key-once-done"
        >
          {gatewayKey ? tr("I saved them") : tr("I saved it")}
        </button>
      </div>
    </div>
  );
}

export interface GatewayKeyOnceProps {
  agentLabel: string;
  gatewayKey: GatewayKey;
  /** A line above the key, e.g. why the torrelume key is missing. */
  notice?: string | null;
  onDone: () => void;
}

/** Only the gateway key (a repair on resume or extend, or a create whose torrelume mint failed). */
export function GatewayKeyOnce({ agentLabel, gatewayKey, notice, onDone }: GatewayKeyOnceProps) {
  return (
    <div className="space-y-3" data-testid="key-once">
      <div>
        <h2 className="text-text text-base font-semibold">
          {tr("LLM gateway key for {agentLabel}", { agentLabel })}
        </h2>
        {notice ? (
          <p role="alert" className="text-terracotta mt-1 text-xs">
            {notice}
          </p>
        ) : null}
      </div>
      <GatewayKeyBox gatewayKey={gatewayKey} />
      <div className="flex justify-end">
        <button
          type="button"
          className={BUTTON_PRIMARY}
          onClick={onDone}
          data-testid="key-once-done"
        >
          {tr("I saved it")}
        </button>
      </div>
    </div>
  );
}
