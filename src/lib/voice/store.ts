/**
 * What the call routes read and write (docs/01 §9.24), behind an interface so the
 * service is unit-tested against `memory-store.ts` and runs on `supabase-store.ts` (service role).
 *
 * The gate functions (`atlas_call_confirm_issue` / `_spend`, `approval_voice_decide`,
 * `mail_grant_voice_decide`, `atlas_call_record_usage`) are passed through as they are: the
 * database decides; the store only carries their jsonb answer back.
 */
import type { Enums } from "@/lib/db/types";

import type { CallUsageRow } from "./limits";
import type { TranscriptTurn } from "./redact";

export interface ToolEntry {
  readonly at: string;
  readonly tool: string;
  readonly outcome: "result" | "confirm" | "handoff" | "refused";
  readonly code?: string;
  readonly confirm_ref?: number;
  readonly handoff_id?: string;
}

export interface CallRow extends CallUsageRow {
  readonly model: string;
  readonly limits: Record<string, unknown>;
  readonly tokens_minted: number;
  readonly last_token_at: string;
  readonly end_reason: string | null;
  readonly input_tokens: number | null;
  readonly output_tokens: number | null;
  readonly cost_estimated: boolean;
  readonly transcript: TranscriptTurn[];
  readonly transcript_truncated: boolean;
  readonly tools: ToolEntry[];
  readonly summary_md: string | null;
  readonly summary_sent_at: string | null;
}

export type CallPatch = Partial<
  Pick<
    CallRow,
    | "ended_at"
    | "end_reason"
    | "seconds"
    | "input_tokens"
    | "output_tokens"
    | "cost_eur"
    | "cost_estimated"
    | "transcript"
    | "transcript_truncated"
    | "tools"
    | "summary_md"
    | "summary_sent_at"
    | "tokens_minted"
    | "last_token_at"
  >
>;

/** Conditional updates: the row changes only when it still matches (a compare-and-set). */
export interface CallGuard {
  readonly open?: boolean;
  readonly ended?: boolean;
  readonly costNull?: boolean;
  readonly summaryUnsent?: boolean;
  readonly tokensMinted?: number;
}

export interface HandoffPrompt {
  readonly request_id?: string;
  readonly command: string;
  readonly description: string;
  readonly raised_at: string;
  readonly choice: "once" | "deny" | null;
  readonly decided_at?: string;
  readonly decided_by?: "voice" | "server_after_hangup" | "server_mail";
  /** The command arrived cut (Hermes' 4000-character clip, or our 2000): never `once`. */
  readonly truncated?: boolean;
}

export type HandoffKind = "ler_correio" | "perguntar";
export type HandoffStatusValue =
  "running" | "done" | "failed" | "lost" | "denied_after_hangup" | "stopped";

export interface HandoffRow {
  readonly id: string;
  readonly call_id: string;
  readonly kind: HandoffKind;
  readonly request: string;
  readonly args: Record<string, unknown>;
  readonly confirm_ref: number | null;
  readonly status: HandoffStatusValue;
  readonly hermes_session_id: string | null;
  readonly hermes_run_id: string | null;
  readonly prompt: HandoffPrompt | null;
  readonly result_md: string | null;
  readonly error: string | null;
  readonly started_at: string;
  readonly finished_at: string | null;
  readonly delivered_at: string | null;
  readonly delivered_via: "call" | "telegram" | null;
  readonly stop_sent_at: string | null;
  readonly result_served_at: string | null;
}

export type HandoffPatch = Partial<
  Pick<
    HandoffRow,
    | "status"
    | "hermes_session_id"
    | "hermes_run_id"
    | "prompt"
    | "result_md"
    | "error"
    | "finished_at"
    | "delivered_at"
    | "delivered_via"
    | "stop_sent_at"
    | "result_served_at"
  >
>;

export interface HandoffGuard {
  readonly status?: HandoffStatusValue;
  readonly unserved?: boolean;
  readonly undelivered?: boolean;
  readonly stopUnsent?: boolean;
}

export interface HandoffQuery {
  readonly status?: HandoffStatusValue;
  readonly startedBefore?: string;
  /** `status = 'stopped' and stop_sent_at is null`. */
  readonly stopUnsent?: boolean;
  /** Finished and not delivered. */
  readonly undelivered?: boolean;
  readonly limit?: number;
}

export interface CallQuery {
  readonly open?: boolean;
  /** Open calls only: `started_at + max_seconds < before` is checked by the caller. */
  readonly startedBefore?: string;
  readonly endedBefore?: string;
  readonly endedAfter?: string;
  readonly costNull?: boolean;
  readonly summaryUnsent?: boolean;
  readonly limit?: number;
}

export interface AuditEntry {
  readonly action: string;
  readonly resource: string;
  readonly outcome: "allowed" | "refused";
  readonly reason?: string;
  readonly metadata: Record<string, unknown>;
}

/** The jsonb the gate functions answer, as is. */
export type GateAnswer = Record<string, unknown> & {
  readonly ok?: boolean;
  readonly reason?: string;
};

/* ----------------------------------------------------------------------------------------------
 * Lookups: real names for read-backs and short read results
 * -------------------------------------------------------------------------------------------- */

export interface ProjectRef {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly archived: boolean;
}
export interface TaskRef {
  readonly id: string;
  readonly title: string;
  readonly project_name: string | null;
  readonly status: string;
  /** What a worker gets when it is delegated without instructions, and who wrote the task. */
  readonly description?: string | null;
  readonly origin?: Enums<"task_origin">;
  readonly source?: string | null;
  /** Another person wrote it, changed its text or assigned it (ADR-0032 D7). */
  readonly colleague?: boolean;
}
export interface EventRef {
  readonly id: string;
  readonly title: string;
  readonly starts_at: string;
  readonly all_day: boolean;
  readonly status: string;
}
export interface ApprovalRef {
  readonly id: string;
  readonly decision: string;
  readonly question: string;
  readonly options: string[];
  readonly task_id: string;
  /** Who asks: the agent or key that raised it, else the project. */
  readonly asked_by: string | null;
  readonly project_name: string | null;
  readonly created_at: string;
}
export interface MailGrantRef {
  readonly id: string;
  readonly status: string;
  readonly scope: "headers" | "content";
  readonly minutes: number;
  readonly pending_until: string | null;
  readonly accounts: string[];
  readonly reason: string | null;
  readonly requested_at: string;
}
export interface ContactRef {
  readonly id: string;
  readonly name: string;
  readonly archived: boolean;
}
export interface InteractionRef {
  readonly id: string;
  readonly subject: string | null;
  readonly project_name: string | null;
}

export interface CallLookups {
  project(ref: string): Promise<ProjectRef | null>;
  /** Live projects, by name (instruction, vocabulary). */
  projects(limit: number): Promise<ProjectRef[]>;
  /** Organisation names (vocabulary). */
  organizations(limit: number): Promise<string[]>;
  agentExists(slug: string): Promise<boolean>;
  task(id: string): Promise<TaskRef | null>;
  event(id: string): Promise<EventRef | null>;
  approval(id: string): Promise<ApprovalRef | null>;
  pendingApprovals(limit: number): Promise<ApprovalRef[]>;
  mailGrant(id: string): Promise<MailGrantRef | null>;
  pendingMailGrants(limit: number): Promise<MailGrantRef[]>;
  contact(id: string): Promise<ContactRef | null>;
  interaction(id: string): Promise<InteractionRef | null>;
  /** An organisation's name by id (read-backs say names, not "a organização"). */
  organization(id: string): Promise<string | null>;
  /** A mail account by id or label (case and accents ignored); null when unknown. */
  mailAccount(ref: string): Promise<MailAccountRef | null>;
}

export interface MailAccountRef {
  readonly id: string;
  readonly label: string;
}

export interface CallStore {
  readonly lookups: CallLookups;

  voiceStopped(): Promise<boolean>;
  openCall(): Promise<CallRow | null>;
  /** Every call started at or after `iso` (the limits' month). */
  callsSince(iso: string): Promise<CallUsageRow[]>;
  insertCall(input: {
    readonly model: string;
    readonly max_seconds: number;
    readonly limits: Record<string, unknown>;
  }): Promise<
    | { readonly ok: true; readonly call: CallRow }
    | { readonly ok: false; readonly reason: "stopped" }
  >;
  getCall(id: string): Promise<CallRow | null>;
  /** Returns the updated row, or null when the guard did not match (or the row is gone). */
  updateCall(id: string, patch: CallPatch, guard?: CallGuard): Promise<CallRow | null>;
  listCalls(query: CallQuery): Promise<CallRow[]>;

  insertHandoff(input: {
    readonly call_id: string;
    readonly kind: HandoffKind;
    readonly request: string;
    readonly args: Record<string, unknown>;
    readonly confirm_ref: number | null;
    readonly hermes_session_id: string | null;
  }): Promise<HandoffRow>;
  getHandoff(id: string): Promise<HandoffRow | null>;
  updateHandoff(id: string, patch: HandoffPatch, guard?: HandoffGuard): Promise<HandoffRow | null>;
  listCallHandoffs(callId: string): Promise<HandoffRow[]>;
  listHandoffs(query: HandoffQuery): Promise<HandoffRow[]>;

  confirmIssue(input: {
    readonly callId: string;
    readonly confirmId: string;
    readonly tool: string;
    readonly args: Record<string, unknown>;
    readonly readback: string;
    readonly uiNonce: string | null;
    readonly requireTap: boolean;
    /** The relay's turn counter at the read-back (null when it sent none). */
    readonly turnSeq: number | null;
  }): Promise<GateAnswer>;
  /** The stored read-back of a live confirm of this call (to classify what the model said). */
  confirmReadback(callId: string, confirmId: string): Promise<string | null>;
  confirmSpend(input: SpendInput & { readonly tool: string }): Promise<GateAnswer>;
  approvalVoiceDecide(input: SpendInput): Promise<GateAnswer>;
  mailGrantVoiceDecide(input: SpendInput): Promise<GateAnswer>;
  recordUsage(callId: string): Promise<GateAnswer>;

  audit(entry: AuditEntry): Promise<void>;
}

export interface SpendInput {
  readonly callId: string;
  readonly confirmId: string;
  readonly args: Record<string, unknown>;
  readonly userTurn: string | null;
  readonly affirmed: boolean;
  readonly uiNonce: string | null;
  /** The route's classification that the model said the read-back (heard.ts). */
  readonly heard: boolean;
  readonly turnSeq: number | null;
}
