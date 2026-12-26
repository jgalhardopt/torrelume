/**
 * ADR-0026 D2–D6, amendment A1 — the database side of Atlas's mail routes.
 *
 * Two security-definer functions decide everything (migration 102, docs/01 §9.17):
 *
 *   mail_grant_request(key_hash, …)   records a pending request (never opens a window)
 *   mail_grant_use(key_hash, …)       checks the window and writes one mail_grant_uses row and one
 *                                     audit_log row per call, allowed or refused (UIDs, never text)
 *
 * Both re-check the key on every call (a live global key with `mail:read` whose agent is the active
 * `atlas`). The reads below (`canList`, `status`, `isMailKey`) write nothing: they let a search find
 * out, before any IMAP connection, whether `mail_grant_use` would allow it (see mail.ts), and let
 * Atlas see its own accounts and windows. The service-role client only has SELECT on the three
 * tables, so this module cannot open, widen or extend a window even by mistake.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { Database } from "@/lib/db/types";

export type MailScope = "headers" | "content";
export type MailAction = "list" | "body";

/** The `mail_grant_use` answer. `reason` is one of its fixed codes, never database text. */
export type MailUseResult =
  | {
      ok: true;
      grant_id: string;
      scope: MailScope;
      expires_at: string;
      bodies_left: number;
    }
  | { ok: false; reason: string };

export type MailRequestResult =
  | { ok: true; grant_id: string; status: "pending"; pending_until: string }
  | { ok: false; reason: string; grant_id: string | null };

export interface MailUseInput {
  keyHash: string;
  /** Null only to record a refusal for a key that is not the mail key (no account to name). */
  accountId: string | null;
  action: MailAction;
  messages: number;
  folder: string | null;
  uids: number[] | null;
}

export interface MailRequestInput {
  keyHash: string;
  accountIds: string[];
  scope: MailScope;
  minutes: number;
  reason: string | null;
}

export interface MailAccountRef {
  id: string;
  label: string;
  email: string;
}

export interface MailWindow {
  grant_id: string;
  account_ids: string[];
  scope: MailScope;
  opened_by: string;
  opened_at: string;
  expires_at: string;
  bodies_left: number;
}

export interface MailPendingRequest {
  grant_id: string;
  account_ids: string[];
  scope: MailScope;
  minutes: number;
  pending_until: string;
}

export interface MailLatestRequest {
  grant_id: string;
  status: "pending" | "open" | "refused" | "closed";
  closed_reason: string | null;
  requested_at: string;
  decided_at: string | null;
}

export interface MailAccessStatus {
  accounts: MailAccountRef[];
  windows: MailWindow[];
  pending: MailPendingRequest | null;
  latest_request: MailLatestRequest | null;
}

export interface MailGate {
  /** `mail_grant_use`: the one call that allows a read and writes its audit rows. */
  use(input: MailUseInput): Promise<MailUseResult>;
  /** `mail_grant_request`: a pending request for the owner to decide in torrelume. */
  request(input: MailRequestInput): Promise<MailRequestResult>;
  /** Read-only: is this key (by id) Atlas's live mail key? */
  isMailKey(keyId: string): Promise<boolean>;
  /**
   * Read-only mirror of `mail_grant_use`'s checks for a `list` on this account, now: mail key,
   * account allowed for Atlas, under 10 calls in the last minute, an open unexpired window on it.
   * Writes nothing; a `true` is re-decided by `use` after the IMAP search.
   */
  canList(keyId: string, accountId: string, now: Date): Promise<boolean>;
  /** The accounts Atlas may ask for, and this key's open windows and requests. */
  status(keyId: string, now: Date): Promise<MailAccessStatus>;
}

/** The per-minute limit of `mail_grant_use` (D5), mirrored by `canList`. */
export const MAIL_CALLS_PER_MINUTE = 10;
/** D5: bodies per window. */
export const MAIL_BODIES_PER_WINDOW = 20;

const scopeSchema = z.enum(["headers", "content"]);

const useResultSchema = z.union([
  z.object({
    ok: z.literal(true),
    grant_id: z.string(),
    scope: scopeSchema,
    expires_at: z.string(),
    bodies_left: z.number().int(),
  }),
  z.object({ ok: z.literal(false), reason: z.string() }),
]);

const requestResultSchema = z.union([
  z.object({
    ok: z.literal(true),
    grant_id: z.string(),
    status: z.literal("pending"),
    pending_until: z.string(),
  }),
  z.object({ ok: z.literal(false), reason: z.string(), grant_id: z.string().nullish() }),
]);

/** The RPC answered something this code does not know: treat it as a refusal, never as an allow. */
function parseUse(data: unknown): MailUseResult {
  const parsed = useResultSchema.safeParse(data);
  return parsed.success ? parsed.data : { ok: false, reason: "unexpected_answer" };
}

function parseRequest(data: unknown): MailRequestResult {
  const parsed = requestResultSchema.safeParse(data);
  if (!parsed.success) return { ok: false, reason: "unexpected_answer", grant_id: null };
  return parsed.data.ok ? parsed.data : { ...parsed.data, grant_id: parsed.data.grant_id ?? null };
}

function fail(what: string, error: { message: string }): never {
  throw new Error(`supabase: ${what}: ${error.message}`);
}

/** The production gate over the service-role client (`deps.ts`). */
export function createSupabaseMailGate(client: SupabaseClient<Database>): MailGate {
  return {
    async use(input) {
      const { data, error } = await client.rpc("mail_grant_use", {
        p_key_hash: input.keyHash,
        // The function takes a null account (it records `mail_account:none`); the generated
        // type does not say so.
        p_account_id: input.accountId as string,
        p_action: input.action,
        p_messages: input.messages,
        ...(input.folder === null ? {} : { p_folder: input.folder }),
        ...(input.uids === null ? {} : { p_uids: input.uids }),
      });
      if (error) fail("mail_grant_use", error);
      return parseUse(data);
    },

    async request(input) {
      const { data, error } = await client.rpc("mail_grant_request", {
        p_key_hash: input.keyHash,
        p_account_ids: input.accountIds,
        p_scope: input.scope,
        p_minutes: input.minutes,
        ...(input.reason === null ? {} : { p_reason: input.reason }),
      });
      if (error) fail("mail_grant_request", error);
      return parseRequest(data);
    },

    async isMailKey(keyId) {
      const { data, error } = await client
        .from("api_keys")
        .select("scopes, mandate_id, revoked_at, suspended_at, agent_id")
        .eq("id", keyId)
        .maybeSingle();
      if (error) fail("api_keys", error);
      if (!data) return false;
      const row = data as {
        scopes: string[];
        mandate_id: string | null;
        revoked_at: string | null;
        suspended_at?: string | null;
        agent_id: string | null;
      };
      if (
        row.mandate_id !== null ||
        row.revoked_at !== null ||
        (row.suspended_at ?? null) !== null ||
        !row.scopes.includes("mail:read") ||
        row.agent_id === null
      ) {
        return false;
      }
      const agent = await client
        .from("agents")
        .select("slug, active")
        .eq("id", row.agent_id)
        .maybeSingle();
      if (agent.error) fail("agents", agent.error);
      return agent.data?.slug === "atlas" && agent.data.active === true;
    },

    async canList(keyId, accountId, now) {
      if (!(await this.isMailKey(keyId))) return false;

      const allowed = await client
        .from("mail_agent_accounts")
        .select("account_id")
        .eq("account_id", accountId)
        .maybeSingle();
      if (allowed.error) fail("mail_agent_accounts", allowed.error);
      if (!allowed.data) return false;

      const since = new Date(now.getTime() - 60_000).toISOString();
      const uses = await client
        .from("mail_grant_uses")
        .select("id", { count: "exact", head: true })
        .eq("api_key_id", keyId)
        .gt("at", since);
      if (uses.error) fail("mail_grant_uses", uses.error);
      if ((uses.count ?? 0) >= MAIL_CALLS_PER_MINUTE) return false;

      const open = await client
        .from("mail_grants")
        .select("id")
        .eq("api_key_id", keyId)
        .eq("status", "open")
        .gt("expires_at", now.toISOString())
        .contains("account_ids", [accountId])
        // A4 — a digest run's window is torrelume's, never Atlas's: mail_grant_use leaves
        // it out (migration 116), so this mirror does too. Open rows always have decided_via set.
        .neq("decided_via", "schedule")
        .limit(1);
      if (open.error) fail("mail_grants", open.error);
      return (open.data ?? []).length > 0;
    },

    async status(keyId, now) {
      const accounts = await client
        .from("mail_agent_accounts")
        .select("account_id, mail_accounts(id, label, email, sort_order)");
      if (accounts.error) fail("mail_agent_accounts", accounts.error);

      const grants = await client
        .from("mail_grants")
        .select(
          "id, account_ids, scope, status, minutes, opened_by, opened_at, expires_at, pending_until, closed_reason, requested_at, decided_at, bodies_read, decided_via",
        )
        .eq("api_key_id", keyId)
        // A4 — digest runs are not Atlas's windows, and must not push its own
        // requests out of the 20. A pending request has no decided_via: keep nulls.
        .or("decided_via.is.null,decided_via.neq.schedule")
        .order("requested_at", { ascending: false })
        .limit(20);
      if (grants.error) fail("mail_grants", grants.error);

      // PostgREST renders timestamptz as `…+00:00`; compare instants, not strings.
      const nowMs = now.getTime();
      const after = (iso: string | null) => iso !== null && Date.parse(iso) > nowMs;
      // Belt and braces: the query already left digest runs out.
      const rows = (grants.data ?? []).filter((g) => g.decided_via !== "schedule");
      type Joined = { id: string; label: string; email: string; sort_order: number };
      const refs = (accounts.data ?? [])
        .map((r) => r.mail_accounts as unknown as Joined | null)
        .filter((a): a is Joined => a !== null)
        .sort((a, b) => a.sort_order - b.sort_order || a.label.localeCompare(b.label))
        .map(({ id, label, email }) => ({ id, label, email }));

      const windows: MailWindow[] = rows
        .filter((g) => g.status === "open" && after(g.expires_at))
        .map((g) => ({
          grant_id: g.id,
          account_ids: g.account_ids,
          scope: g.scope,
          opened_by: g.opened_by,
          opened_at: g.opened_at ?? g.requested_at,
          expires_at: g.expires_at!,
          bodies_left: Math.max(0, MAIL_BODIES_PER_WINDOW - g.bodies_read),
        }));
      const waiting = rows.find((g) => g.status === "pending" && after(g.pending_until));
      // Atlas's own requests only (`opened_by = atlas`): the owner opening a window first is a window.
      const latest = rows.find((g) => g.opened_by === "atlas");

      return {
        accounts: refs,
        windows,
        pending: waiting
          ? {
              grant_id: waiting.id,
              account_ids: waiting.account_ids,
              scope: waiting.scope,
              minutes: waiting.minutes,
              pending_until: waiting.pending_until,
            }
          : null,
        latest_request: latest
          ? {
              grant_id: latest.id,
              // A request past its 15 minutes is refused at the next request; say so now.
              status:
                latest.status === "pending" && !after(latest.pending_until)
                  ? "refused"
                  : latest.status,
              closed_reason:
                latest.status === "pending" && !after(latest.pending_until)
                  ? "pending_expired"
                  : latest.closed_reason,
              requested_at: latest.requested_at,
              decided_at: latest.decided_at,
            }
          : null,
      };
    },
  };
}
