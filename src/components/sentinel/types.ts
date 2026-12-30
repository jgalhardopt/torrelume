/**
 * The shapes the Sentinela page renders. Built on the server
 * (`src/app/(app)/(admin)/sentinela/data.ts`) and passed down as plain data: no client component reads a
 * table, and none ever receives a key's plaintext except the one-time key dialog.
 */
import type {
  MandateCapability,
  MandateRole,
  MandateStatus,
  UsageMeter,
} from "@/lib/contracts/mandate";
import type { SentinelaOverview, SpendSplit } from "@/lib/sentinel/overview";
import type { VoicePanelData } from "@/lib/voice/calls-view";

export interface MandateKeyView {
  readonly prefix: string;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
  readonly revokedAt: string | null;
}

export interface MandateView {
  readonly id: string;
  readonly agentId: string;
  readonly agentSlug: string;
  readonly agentName: string;
  readonly agentActive: boolean;
  readonly role: MandateRole | null;
  readonly status: MandateStatus;
  readonly pausedReason: string | null;
  readonly meter: UsageMeter;
  readonly projectIds: readonly string[];
  readonly projectNames: readonly string[];
  readonly capabilities: readonly MandateCapability[];
  readonly allowedModels: readonly string[];
  readonly eurPerRun: number | null;
  readonly eurPerDay: number | null;
  readonly eurPerMonth: number | null;
  readonly tokensPerMinute: number | null;
  readonly expiresAt: string;
  readonly createdAt: string;
  readonly gatewayKeyId: string | null;
  readonly keys: readonly MandateKeyView[];
  readonly spend: SpendSplit;
}

export interface TemplateView {
  readonly role: MandateRole;
  readonly label: string;
  readonly description: string;
  readonly capabilities: readonly MandateCapability[];
  readonly allowedModels: readonly string[];
  readonly eurPerRun: number | null;
  readonly eurPerDay: number | null;
  readonly eurPerMonth: number | null;
  readonly tokensPerMinute: number | null;
  readonly meter: UsageMeter;
}

export interface AgentChoice {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly kind: string;
  readonly active: boolean;
}

export interface ProjectChoice {
  readonly id: string;
  readonly name: string;
}

export interface PricedModelView {
  readonly model: string;
  readonly provider: string;
  readonly eurInPerMtok: number;
  readonly eurOutPerMtok: number;
}

export interface EventView {
  readonly id: number;
  readonly createdAt: string;
  readonly rule: string;
  readonly severity: "digest" | "alert" | "critical";
  readonly actionTaken: string;
  readonly summary: string | null;
  readonly subjectMandateId: string | null;
  readonly notifiedAt: string | null;
  readonly resolvedAt: string | null;
}

/**
 * `agent_sessions` (migrations 060–061, Claude Code pack): `loadAgentSessions()` in
 * `src/app/(app)/(admin)/sentinela/data.ts` fills this shape and the panel lists them; `null` means
 * "not available yet".
 */
/** The latest Claude Code session of one mandate (`agent_sessions`). */
export interface AgentSessionView {
  readonly id: string;
  readonly mandateId: string;
  readonly agentSlug: string;
  readonly projectName: string | null;
  /** The working directory's basename only (the pack never sends a path). */
  readonly cwdName: string | null;
  readonly model: string | null;
  readonly startedAt: string | null;
  readonly lastEventAt: string | null;
  readonly endedAt: string | null;
}

/**
 * The global keys (api_keys.mandate_id null: the Hermes profiles, Atlas, ingest), not revoked:
 * how many work and how many "Parar tudo" suspended (migration 080).
 */
export interface GlobalKeysView {
  readonly live: number;
  readonly suspended: number;
}

/** The "Voz" panel's numbers, and whether calls can start at all (the model's key is set). */
export type VoiceView = VoicePanelData & { readonly configured?: boolean };

export interface SentinelaPageData {
  readonly now: string;
  readonly overview: SentinelaOverview | null;
  readonly mandates: readonly MandateView[];
  readonly templates: readonly TemplateView[];
  readonly agents: readonly AgentChoice[];
  readonly projects: readonly ProjectChoice[];
  readonly pricedModels: readonly PricedModelView[];
  readonly openEvents: readonly EventView[];
  readonly resolvedEvents: readonly EventView[];
  /** LLM_ADMIN_* present: the app can reach the gateway's admin API. */
  readonly gatewayConfigured: boolean;
  /** `SENTINEL_KILL_COMMAND`: the server command that also stops the agent containers, if there is one. */
  readonly killCommand?: string | null;
  readonly sessions: readonly AgentSessionView[] | null;
  /** Null when the read failed (the errors say so). */
  readonly globalKeys: GlobalKeysView | null;
  /** Reads that failed, in words; the rest of the page still renders. */
  readonly errors: readonly string[];
  /**
   * J (ADR-0022 D9) — which lists failed to load, so their panels say so instead of drawing the
   * empty state ("Nenhum mandato vivo") over a read that never answered.
   */
  readonly failed?: {
    readonly mandates: boolean;
    /** The agents read alone: mandates still list, without their agent's name. */
    readonly agents?: boolean;
    readonly events: boolean;
  };
}
