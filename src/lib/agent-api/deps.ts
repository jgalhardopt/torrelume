import "server-only";

import { createApiKeyLookup } from "@/lib/auth/api-key-lookup";
import { keyThrottle } from "@/lib/auth/key-throttle";
import { torrelumeBotConfig, notifyMailRequestSafely } from "@/lib/torrelume-bot/mail";
import { delegateToHermes } from "@/lib/hermes/delegate-core";
import { resumeHermesAfterDecision } from "@/lib/hermes/resume";
import { loadSentinelaSection, sentinelHeartbeatState } from "@/lib/sentinel/deps";
import { loadMailCredentials } from "@/lib/mail/accounts";
import { appendAtlasDraft, buildAtlasDraft, fetchReplyParent } from "@/lib/mail/agent-draft";
import { loadMailDigestSection } from "@/lib/mail/digest-briefing";
import { fetchMessage, fetchSummary, searchMessages } from "@/lib/mail/imap";
import { createServiceClient } from "@/lib/supabase/service";

import packageJson from "../../../package.json";

import type { HealthDeps } from "./health";
import type { AgentDeps } from "./http";
import { createSupabaseCrmStore } from "./crm-supabase-store";
import { createSupabaseMailDraftUse } from "./mail-draft";
import { createSupabaseMailGate } from "./mail-gate";
import { createSupabaseMoneyStore } from "./money-supabase-store";
import { createSupabaseAgentRepository } from "./supabase-repository";

/**
 * The production wiring for the Agent API: a service-role client (RLS bypassed,
 * scope enforced in TypeScript — docs/01 §5) plus the `api_keys` lookup by hash
 * that `verifyApiKey` needs (docs/02 §1.2; it reads `revoked_at` and, for the
 * kill switch, `suspended_at`: `src/lib/auth/api-key-lookup.ts`).
 */
export function createAgentDeps(): AgentDeps {
  const client = createServiceClient();
  const mailGate = createSupabaseMailGate(client);

  return {
    repo: createSupabaseAgentRepository(client),
    now: () => new Date(),
    // The delegate route and the UI's *Delegar* button run the same code
    // (`src/lib/hermes/delegate-core.ts`); only the client differs.
    delegate: (input) => delegateToHermes(client, input),
    // An approval decided through the Agent API (Atlas on the owner's
    // instruction) resumes the blocked kanban card exactly like the UI does.
    resumeApproval: (input) => resumeHermesAfterDecision(input),
    // The Sentinela section of the 08:30 briefing (null on a database without 052).
    sentinelBriefing: (now) => loadSentinelaSection(client, now),
    // The calendar routes write through the calendar service with the same client.
    calendar: { db: client },
    // Atlas's mail routes: the mail-grant functions decide, Vault gives the password for
    // one request, IMAP reads without changing a flag.
    mail: {
      gate: mailGate,
      credentials: loadMailCredentials,
      imap: { search: searchMessages, summary: fetchSummary, message: fetchMessage },
      // Reply drafts: mail_draft_use decides, then one header fetch and one APPEND.
      draft: {
        use: createSupabaseMailDraftUse(client),
        parent: fetchReplyParent,
        build: buildAtlasDraft,
        append: appendAtlasDraft,
      },
      // Torrelume's own bot sends the owner the one-tap message (nothing without its token).
      notifyRequest: (grantId) =>
        notifyMailRequestSafely(() => {
          const config = torrelumeBotConfig();
          return config === null ? null : { db: client, config };
        }, grantId),
    },
    // Atlas's contacts and conversations (scopes contacts:read / interactions:write).
    crm: createSupabaseCrmStore(client),
    // A project's money for the person Atlas is answering (scope money:read).
    money: createSupabaseMoneyStore(client),
    // The latest scheduled digest, for Atlas's mail key only (the gate's own check).
    mailDigest: (keyId, now) =>
      loadMailDigestSection(client, keyId, (id) => mailGate.isMailKey(id), now),
    lookupApiKey: createApiKeyLookup(client),
    throttle: keyThrottle,
  };
}

/**
 * Health probe wiring. The client is built *inside* `pingDb` so a missing
 * environment variable shows up as a failed check instead of a thrown route.
 * `head: true` sends no rows back: the cheapest query that still proves the
 * database answered, and enough traffic to keep the free project awake.
 */
export function createHealthDeps(): HealthDeps {
  // Opt-in, so a database without the sentinel tables (one without those migrations) is unaffected.
  const sentinelCheck = process.env.SENTINEL_HEALTH_CHECK?.trim().toLowerCase() === "on";
  return {
    now: () => new Date(),
    version: packageJson.version,
    ...(sentinelCheck
      ? {
          sentinelHeartbeat: () => sentinelHeartbeatState(createServiceClient(), new Date()),
        }
      : {}),
    pingDb: async (): Promise<void> => {
      const client = createServiceClient();
      const { error } = await client
        .from("agents")
        .select("id", { count: "exact", head: true })
        .limit(1);
      if (error) throw new Error(error.message);
    },
  };
}
