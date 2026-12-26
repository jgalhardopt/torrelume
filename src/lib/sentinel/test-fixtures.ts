/**
 * Snapshot builders shared by the sentinel's unit tests. Not imported by production code.
 */
import { AUDIT_ACL_EXPECTED, AUDIT_FN_SHA256 } from "./config";
import type { HardeningState, MandateSnap, Snapshot } from "./types";

/** 11:30 Lisbon (WET, UTC+0) on Thursday 12 November 2026. */
export const NOW = new Date("2026-11-12T11:30:00.000Z");

export const AGENT_A = "aaaaaaaa-0000-4000-8000-000000000001";
export const AGENT_B = "aaaaaaaa-0000-4000-8000-000000000002";
export const AGENT_MAC = "aaaaaaaa-0000-4000-8000-000000000003";

export const M_BUILDER = "11111111-0000-4000-8000-000000000001";
export const M_REVIEWER = "11111111-0000-4000-8000-000000000002";
export const M_CI = "11111111-0000-4000-8000-000000000003";
export const M_MAC = "11111111-0000-4000-8000-000000000004";

export function mandate(overrides: Partial<MandateSnap> & { id: string }): MandateSnap {
  return {
    agentId: AGENT_A,
    role: "builder",
    meter: "api",
    status: "active",
    pausedReason: null,
    statusChangedAt: null,
    createdAt: "2026-11-01T09:00:00.000Z",
    expiresAt: "2026-12-01T09:00:00.000Z",
    eurPerDay: 5,
    eurPerMonth: 50,
    ...overrides,
  };
}

export const BUILDER = mandate({ id: M_BUILDER });
export const REVIEWER = mandate({ id: M_REVIEWER, agentId: AGENT_B, role: "reviewer" });
export const CI = mandate({
  id: M_CI,
  agentId: AGENT_B,
  role: "ci_claude",
  meter: "subscription",
  eurPerDay: null,
  eurPerMonth: null,
});
export const MAC = mandate({
  id: M_MAC,
  agentId: AGENT_MAC,
  role: "mac_sessions",
  meter: "subscription",
  eurPerDay: null,
  eurPerMonth: null,
});

export const HARDENED: HardeningState = {
  guard: { ok: true, message: "ok" },
  netPresent: true,
  netReachableBy: [],
  auditOwners: {
    "public.audit_log": "supabase_admin",
    "public.audit_log_id_seq": "supabase_admin",
    "public.audit_actor_kind": "supabase_admin",
    "public.audit_outcome": "supabase_admin",
    "public.audit_log_refuse_change()": "supabase_admin",
    "public.audit_log_guard_insert()": "supabase_admin",
  },
  auditFnSha256: { ...AUDIT_FN_SHA256 },
  auditAcl: [...AUDIT_ACL_EXPECTED],
  auditColumnWriters: [],
  auditTriggers: { audit_log_append_only: "A", audit_log_guard_insert: "A" },
  eventTriggers: {
    torrelume_protect_audit_log_drop: { enabled: "A", owner: "supabase_admin" },
    torrelume_protect_audit_log_schema: { enabled: "A", owner: "supabase_admin" },
  },
};

/** A quiet snapshot: four live mandates, fresh heartbeats, nothing to report. */
export function snapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  const fresh = new Date(NOW.getTime() - 60_000).toISOString();
  return {
    now: NOW,
    mandates: [BUILDER, REVIEWER, CI, MAC],
    spend: [],
    providerSpend: [],
    totalMonthEur: 0,
    firstApiUseAt: null,
    subscription: null,
    refusals: [],
    taskWork: [],
    taskCreates: [],
    tokens: [],
    unpriced: [],
    heartbeats: [
      { service: "ledger_puller", beatAt: fresh, detail: { gateway: "ok", gateway_ok_at: fresh } },
      {
        service: "reconciler",
        beatAt: fresh,
        detail: { gateway: "ok", gateway_ok_at: fresh, drift: [] },
      },
    ],
    hardening: null,
    ...overrides,
  };
}

export function minutesAgo(minutes: number): string {
  return new Date(NOW.getTime() - minutes * 60_000).toISOString();
}

export function daysAgo(days: number): string {
  return new Date(NOW.getTime() - days * 24 * 60 * 60_000).toISOString();
}
