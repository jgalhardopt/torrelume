import type { Tables } from "@/lib/db/types";
import "server-only";

/**
 * Read side of the settings page: `api_keys` and `atlas_decisions`.
 *
 * Both go through the cookie-backed client (`src/lib/supabase/server.ts`), so RLS decides what
 * comes back — only the admin session sees anything (docs/01 §5), same as
 * `src/lib/data/loaders.ts` does for the canvas. This module owns nothing shared: it lives
 * under the settings route because nothing else needs these two reads.
 */
import { LLM_CATALOG } from "@/lib/llm/catalog";
import { providerKeyPresence } from "@/lib/llm/env";
import { resolveTriageSettings } from "@/lib/settings/store";
import { estimateCostUsd } from "@/lib/llm/pricing";
import { type LlmProviderId, type LlmTriageSettings } from "@/lib/settings/llm";
import type { LlmProviderName } from "@/lib/llm/types";
import { readAll } from "@/lib/db/read-all";
import { createClient } from "@/lib/supabase/server";
import { getAdminUser } from "@/lib/supabase/session";
import {
  MAIL_DIGEST_SETTING_KEY,
  parseStoredDigestSettings,
  type MailDigestSettings,
} from "@/lib/mail/digest-settings";
import type { Enums } from "@/lib/db/types";

export type ApiKeyRow = {
  readonly id: string;
  readonly name: string;
  readonly scopes: readonly string[];
  readonly key_prefix: string;
  readonly created_at: string;
  readonly last_used_at: string | null;
  readonly revoked_at: string | null;
  /** Set while "Parar tudo" has the key suspended; null on a database without 080. */
  readonly suspended_at: string | null;
  /** Null = a global key (bypasses mandates); set = minted from a mandate on the Sentinela page. */
  readonly mandate_id: string | null;
};

export type DecisionRow = {
  readonly id: string;
  readonly created_at: string;
  readonly verdict: Enums<"atlas_verdict">;
  readonly summary: string;
  readonly action: string | null;
  readonly channel: string | null;
  readonly model: string;
  readonly tokens_in: number | null;
  readonly tokens_out: number | null;
  readonly task_title: string | null;
  readonly cost_usd: number;
};

export type CostRollup = {
  readonly last7Days: number;
  readonly last30Days: number;
};

const fail = (what: string, message: string): never => {
  throw new Error(`torrelume settings: failed to load ${what} — ${message}`);
};

/**
 * `atlas_decisions.model` is a bare model id (docs/01 §3), not the provider — pricing is keyed
 * by both (`src/lib/llm/pricing.ts`). The model ids in `.env.example` are unambiguous by prefix,
 * so this is enough to attribute a cost without a schema change.
 */
function inferProvider(model: string): LlmProviderName {
  return model.startsWith("gemini") ? "gemini" : "deepseek";
}

function decisionCostUsd(model: string, tokensIn: number | null, tokensOut: number | null): number {
  // `estimateCostUsd` returns null for a model it has no published price for; an unpriced decision contributes nothing to the roll-up rather than breaking it.
  return (
    estimateCostUsd(
      inferProvider(model),
      { input: tokensIn ?? 0, output: tokensOut ?? 0 },
      model,
    ) ?? 0
  );
}

export type AgentRow = Pick<
  Tables<"agents">,
  "id" | "slug" | "name" | "kind" | "hermes_profile" | "active"
>;

/** Every agent, the active ones first: the panel is where an inactive one is switched on again. */
export async function loadAgents(): Promise<AgentRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("agents")
    .select("id, slug, name, kind, hermes_profile, active")
    .order("active", { ascending: false })
    .order("name");
  if (error !== null) return fail("agents", error.message);
  return data ?? [];
}

/**
 * All API keys, newest first — the table on the settings page. `*` and an explicit mapping, so
 * `suspended_at` and `mandate_id` are read where they exist and the page still loads on a
 * database without them; the hash never leaves this function.
 */
export async function loadApiKeys(): Promise<ApiKeyRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("api_keys")
    .select("*")
    .order("created_at", { ascending: false });

  if (error !== null) fail("api_keys", error.message);
  return (data ?? []).map((row) => {
    const r = row as Partial<ApiKeyRow> &
      Pick<ApiKeyRow, "id" | "name" | "scopes" | "key_prefix" | "created_at">;
    return {
      id: r.id,
      name: r.name,
      scopes: r.scopes,
      key_prefix: r.key_prefix,
      created_at: r.created_at,
      last_used_at: r.last_used_at ?? null,
      revoked_at: r.revoked_at ?? null,
      suspended_at: r.suspended_at ?? null,
      mandate_id: r.mandate_id ?? null,
    };
  });
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The last 50 `atlas_decisions` (with the task title joined in) plus a 7/30-day cost roll-up.
 * The roll-up is computed over every decision in the last 30 days, not just the 50 shown, so it
 * stays accurate once Atlas has triaged more than 50 tasks in a month.
 */
export async function loadDecisionLog(): Promise<{
  decisions: readonly DecisionRow[];
  rollup: CostRollup;
}> {
  const supabase = await createClient();
  const now = Date.now();
  const since30 = new Date(now - 30 * DAY_MS).toISOString();
  const since7 = new Date(now - 7 * DAY_MS).toISOString();

  const [recent, rollupRows] = await Promise.all([
    supabase
      .from("atlas_decisions")
      .select(
        "id, created_at, verdict, summary, action, channel, model, tokens_in, tokens_out, tasks(title)",
      )
      .order("created_at", { ascending: false })
      .limit(50),
    readAll(() =>
      supabase
        .from("atlas_decisions")
        .select("id, created_at, model, tokens_in, tokens_out")
        .gte("created_at", since30),
    ),
  ]);

  if (recent.error !== null) fail("atlas_decisions", recent.error.message);
  if (rollupRows.error !== null) fail("atlas_decisions rollup", rollupRows.error.message);

  const decisions: DecisionRow[] = (recent.data ?? []).map((row) => {
    // PostgREST embeds a to-one relation (atlas_decisions.task_id -> tasks.id) as an object.
    const task = row.tasks as { title: string } | null;
    return {
      id: row.id,
      created_at: row.created_at,
      verdict: row.verdict,
      summary: row.summary,
      action: row.action,
      channel: row.channel,
      model: row.model,
      tokens_in: row.tokens_in,
      tokens_out: row.tokens_out,
      task_title: task?.title ?? null,
      cost_usd: decisionCostUsd(row.model, row.tokens_in, row.tokens_out),
    };
  });

  let last7Days = 0;
  let last30Days = 0;
  for (const row of rollupRows.data ?? []) {
    const cost = decisionCostUsd(row.model, row.tokens_in, row.tokens_out);
    last30Days += cost;
    if (row.created_at >= since7) last7Days += cost;
  }

  return { decisions, rollup: { last7Days, last30Days } };
}

/** Tags and their project links for the TagManager panel. */
export async function loadTags(): Promise<{
  tags: Tables<"tags">[];
  projectTags: Tables<"project_tags">[];
}> {
  const supabase = await createClient();
  const [tags, projectTags] = await Promise.all([
    supabase.from("tags").select("*").order("name"),
    supabase.from("project_tags").select("*"),
  ]);
  if (tags.error) throw tags.error;
  if (projectTags.error) throw projectTags.error;
  return { tags: tags.data, projectTags: projectTags.data };
}

/** Boards and their member projects for the BoardManager panel. */
export async function loadBoards(): Promise<{
  boards: Tables<"boards">[];
  boardProjects: Tables<"board_projects">[];
}> {
  const supabase = await createClient();
  const [boards, boardProjects] = await Promise.all([
    supabase.from("boards").select("*").order("title"),
    supabase.from("board_projects").select("*"),
  ]);
  if (boards.error) throw boards.error;
  if (boardProjects.error) throw boardProjects.error;
  return { boards: boards.data, boardProjects: boardProjects.data };
}

/** The provider/model that served the most recent triage — the footer line of the Modelos panel. */
export type LastLlmDecision = {
  readonly provider: string;
  readonly model: string;
  readonly at: string;
};

/**
 * ADR-0010 — what the Modelos panel needs: the stored triage chain, which providers
 * have a key in this deployment, and what served the last verdict.
 *
 * The chain comes from `resolveTriageSettings()` (row → legacy env → default, 15 s cache) and
 * key presence from `providerKeyPresence()`, the same two answers the actions and `triage()` use.
 */
export async function loadLlmSettings(): Promise<{
  settings: LlmTriageSettings;
  providersConfigured: Record<LlmProviderId, boolean>;
  lastDecision: LastLlmDecision | null;
}> {
  // The chain is read with the service role, and the layout's redirect does not stop this page
  // from rendering into the same response, so the admin is checked here too.
  if ((await getAdminUser()) === null) fail("llm_settings", "admin session required");
  const supabase = await createClient();

  const [settings, decision] = await Promise.all([
    resolveTriageSettings(),
    supabase
      .from("atlas_decisions")
      .select("model, created_at")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  if (decision.error !== null) fail("atlas_decisions (last)", decision.error.message);

  const providersConfigured = providerKeyPresence();

  return {
    settings,
    providersConfigured,
    lastDecision:
      decision.data === null
        ? null
        : {
            // `atlas_decisions` stores the bare model id (docs/01 §3), so the provider is read
            // back off the catalog; unknown ids (free text) fall back to the prefix rule above.
            provider: providerOfModel(decision.data.model),
            model: decision.data.model,
            at: decision.data.created_at,
          },
  };
}

/** Catalog lookup first (ids are unique across providers), prefix inference as the fallback. */
function providerOfModel(model: string): string {
  const owner = LLM_CATALOG.find((provider) => provider.models.some((entry) => entry.id === model));
  return owner?.id ?? inferProvider(model);
}

/* Correio → Resumo agendado ------------------------------------------------------- */

export type DigestAccountOption = {
  readonly id: string;
  readonly label: string;
  readonly email: string;
};

export type DigestRunRow = {
  readonly slot_at: string;
  readonly status: string;
  readonly reason: string | null;
  readonly total: number | null;
};

export type MailDigestPanelData = {
  readonly settings: MailDigestSettings;
  /** Only the accounts the owner allowed for Atlas (Correio): the run refuses any other. */
  readonly accounts: readonly DigestAccountOption[];
  /** The last few runs, newest first (status and a count, never a subject). */
  readonly runs: readonly DigestRunRow[];
};

/** The setting, the accounts it may name, and the last five runs — all through RLS. */
export async function loadMailDigest(): Promise<MailDigestPanelData> {
  const supabase = await createClient();
  const [setting, accounts, runs] = await Promise.all([
    supabase.from("app_settings").select("value").eq("key", MAIL_DIGEST_SETTING_KEY).maybeSingle(),
    supabase
      .from("mail_agent_accounts")
      .select("account_id, mail_accounts(id, label, email, sort_order)"),
    supabase
      .from("mail_digests")
      .select("slot_at, status, reason, digest->total")
      .order("slot_at", { ascending: false })
      .limit(5),
  ]);
  if (setting.error !== null) fail("app_settings.mail_digest", setting.error.message);
  if (accounts.error !== null) fail("mail_agent_accounts", accounts.error.message);
  if (runs.error !== null) fail("mail_digests", runs.error.message);

  type Joined = { id: string; label: string; email: string; sort_order: number };
  const options = (accounts.data ?? [])
    .map((row) => row.mail_accounts as unknown as Joined | null)
    .filter((a): a is Joined => a !== null)
    .sort((a, b) => a.sort_order - b.sort_order || a.label.localeCompare(b.label))
    .map(({ id, label, email }) => ({ id, label, email }));

  return {
    settings: parseStoredDigestSettings(setting.data?.value ?? null),
    accounts: options,
    runs: (runs.data ?? []).map((row) => {
      const r = row as { slot_at: string; status: string; reason: string | null; total: unknown };
      return {
        slot_at: r.slot_at,
        status: r.status,
        reason: r.reason,
        total: typeof r.total === "number" ? r.total : null,
      };
    }),
  };
}
