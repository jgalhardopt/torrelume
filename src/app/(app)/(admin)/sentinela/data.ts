import { tr } from "@/i18n/sentinel";
import "server-only";

/**
 * The Sentinela page's reads.
 *
 * The `(admin)` layout already gated the route; this checks `getAdminUser()` again before reading
 * anything (it is the authority, and the overview below runs as service_role). Two kinds of read:
 *
 *   - the admin's cookie session, so RLS decides (`is_admin()`): mandates, templates, agents,
 *     projects, the price list, sentinel events, the mandate keys' prefixes (never a hash, never
 *     a plaintext: `api_keys` has none) and how many global keys are live or suspended
 *     ("Parar tudo" suspends them, "Reativar chaves globais" brings them back);
 *   - `sentinela_overview()` (migration 071, service_role only): the sums PostgREST cannot do —
 *     € today and this month per provider, agent, project and mandate, the latest subscription
 *     window sample and the heartbeats.
 *
 * A failed read becomes a line in `errors` and an empty section, never a fake "nothing here" or a
 * thrown page.
 */
import type {
  AgentChoice,
  AgentSessionView,
  EventView,
  MandateKeyView,
  MandateView,
  PricedModelView,
  ProjectChoice,
  SentinelaPageData,
  TemplateView,
} from "@/components/sentinel/types";
import { DEMO_MODE } from "@/lib/demo/flag";
import { bifrostAdminFromEnv } from "@/lib/sentinel/deps";
import { parseSentinelaOverview, type SentinelaOverview } from "@/lib/sentinel/overview";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { getAdminUser } from "@/lib/supabase/session";

const EVENTS_OPEN_LIMIT = 100;
const EVENTS_RESOLVED_LIMIT = 30;

const ZERO = { todayEur: 0, monthEur: 0 } as const;

const SESSIONS_SCAN = 200;

type SessionsClient = Awaited<ReturnType<typeof createClient>>;

/**
 * The Claude Code sessions (`agent_sessions`, migrations 060–061): the
 * latest one per mandate, newest first, with its agent, project, the working directory's basename,
 * when it started, its last event and whether it ended. The admin's cookie session reads the table
 * (RLS `admin_read`). Null only when the read fails (the panel then says it is unavailable).
 */
export async function loadAgentSessions(
  supabase: SessionsClient,
  agentSlugs: ReadonlyMap<string, string>,
  projectNames: ReadonlyMap<string, string>,
): Promise<readonly AgentSessionView[] | null> {
  const { data, error } = await supabase
    .from("agent_sessions")
    .select(
      "id, mandate_id, agent_id, project_id, cwd_name, model, started_at, last_event_at, ended_at",
    )
    .order("last_event_at", { ascending: false })
    .limit(SESSIONS_SCAN);
  if (error !== null) return null;
  const latest = new Map<string, AgentSessionView>();
  for (const row of data ?? []) {
    if (latest.has(row.mandate_id)) continue; // newest first: the first row of a mandate is its latest
    latest.set(row.mandate_id, {
      id: row.id,
      mandateId: row.mandate_id,
      agentSlug: agentSlugs.get(row.agent_id) ?? "?",
      projectName: row.project_id === null ? null : (projectNames.get(row.project_id) ?? null),
      cwdName: row.cwd_name,
      model: row.model,
      startedAt: row.started_at,
      lastEventAt: row.last_event_at,
      endedAt: row.ended_at,
    });
  }
  return [...latest.values()];
}

export async function loadSentinelaPage(now: Date = new Date()): Promise<SentinelaPageData> {
  const empty: SentinelaPageData = {
    now: now.toISOString(),
    overview: null,
    mandates: [],
    templates: [],
    agents: [],
    projects: [],
    pricedModels: [],
    openEvents: [],
    resolvedEvents: [],
    gatewayConfigured: false,
    sessions: null,
    globalKeys: null,
    errors: [],
    failed: { mandates: false, agents: false, events: false },
  };
  const admin = await getAdminUser();
  if (admin === null) return { ...empty, errors: [tr("Admin session required.")] };

  const supabase = await createClient();
  const errors: string[] = [];

  const [
    mandatesRes,
    templatesRes,
    agentsRes,
    projectsRes,
    pricedRes,
    openRes,
    resolvedRes,
    keysRes,
    globalKeysRes,
  ] = await Promise.all([
    supabase
      .from("mandates")
      .select(
        "id, agent_id, role, status, paused_reason, meter, project_ids, capabilities, allowed_models, eur_per_run, eur_per_day, eur_per_month, tokens_per_minute, expires_at, created_at, gateway_key_id",
      )
      .order("created_at", { ascending: false })
      .limit(200),
    supabase
      .from("mandate_templates")
      .select(
        "role, label, description, capabilities, allowed_models, eur_per_run, eur_per_day, eur_per_month, tokens_per_minute, meter",
      )
      .order("role"),
    supabase.from("agents").select("id, slug, name, kind, active").order("name"),
    supabase.from("projects").select("id, name, status").neq("status", "archived").order("name"),
    supabase
      .from("gateway_priced_models")
      .select("model, provider, eur_in_per_mtok, eur_out_per_mtok")
      .order("provider")
      .order("model"),
    supabase
      .from("sentinel_events")
      .select(
        "id, created_at, rule, severity, action_taken, summary:detail->>summary, subject_mandate_id, notified_at, resolved_at",
      )
      .is("resolved_at", null)
      .order("created_at", { ascending: false })
      .limit(EVENTS_OPEN_LIMIT),
    supabase
      .from("sentinel_events")
      .select(
        "id, created_at, rule, severity, action_taken, summary:detail->>summary, subject_mandate_id, notified_at, resolved_at",
      )
      .not("resolved_at", "is", null)
      .order("resolved_at", { ascending: false })
      .limit(EVENTS_RESOLVED_LIMIT),
    supabase
      .from("api_keys")
      .select("mandate_id, key_prefix, created_at, last_used_at, revoked_at")
      .not("mandate_id", "is", null)
      .order("created_at", { ascending: false }),
    supabase
      .from("api_keys")
      .select("id, suspended_at")
      .is("mandate_id", null)
      .is("revoked_at", null)
      .limit(500),
  ]);

  let overview: SentinelaOverview | null = null;
  try {
    const { data, error } = await createServiceClient().rpc("sentinela_overview", {
      p_now: now.toISOString(),
    });
    if (error !== null) errors.push(tr("Could not read spend and heartbeats."));
    else overview = parseSentinelaOverview(data, now);
  } catch {
    errors.push(tr("Could not read spend and heartbeats."));
  }

  if (mandatesRes.error) errors.push(tr("Could not read the mandates."));
  if (templatesRes.error) errors.push(tr("Could not read the mandate templates."));
  if (agentsRes.error) errors.push(tr("Could not read the agents."));
  if (projectsRes.error) errors.push(tr("Could not read the projects."));
  if (pricedRes.error) errors.push(tr("Could not read the priced models."));
  if (openRes.error || resolvedRes.error) errors.push(tr("Could not read the events."));
  if (keysRes.error) errors.push(tr("Could not read the mandate keys."));
  if (globalKeysRes.error) errors.push(tr("Could not read the global keys."));
  const globalKeys = globalKeysRes.error
    ? null
    : {
        live: (globalKeysRes.data ?? []).filter((key) => key.suspended_at === null).length,
        suspended: (globalKeysRes.data ?? []).filter((key) => key.suspended_at !== null).length,
      };

  const agents: AgentChoice[] = (agentsRes.data ?? []).map((agent) => ({
    id: agent.id,
    slug: agent.slug,
    name: agent.name,
    kind: agent.kind,
    active: agent.active,
  }));
  const agentById = new Map(agents.map((agent) => [agent.id, agent]));
  const projects: ProjectChoice[] = (projectsRes.data ?? []).map((project) => ({
    id: project.id,
    name: project.name,
  }));
  const projectName = new Map(projects.map((project) => [project.id, project.name]));

  const keysByMandate = new Map<string, MandateKeyView[]>();
  for (const key of keysRes.data ?? []) {
    if (key.mandate_id === null) continue;
    const bucket = keysByMandate.get(key.mandate_id) ?? [];
    bucket.push({
      prefix: key.key_prefix,
      createdAt: key.created_at,
      lastUsedAt: key.last_used_at,
      revokedAt: key.revoked_at,
    });
    keysByMandate.set(key.mandate_id, bucket);
  }

  const sessions = await loadAgentSessions(
    supabase,
    new Map(agents.map((agent) => [agent.id, agent.slug])),
    projectName,
  );
  if (sessions === null) errors.push(tr("Could not read the sessions."));

  const mandates: MandateView[] = (mandatesRes.data ?? []).map((m) => {
    const agent = agentById.get(m.agent_id);
    return {
      id: m.id,
      agentId: m.agent_id,
      agentSlug: agent?.slug ?? "?",
      agentName: agent?.name ?? tr("unknown agent"),
      agentActive: agent?.active ?? false,
      role: m.role,
      status: m.status,
      pausedReason: m.paused_reason,
      meter: m.meter,
      projectIds: m.project_ids,
      projectNames: m.project_ids.map((id) => projectName.get(id) ?? tr("archived project")),
      capabilities: m.capabilities,
      allowedModels: m.allowed_models,
      eurPerRun: m.eur_per_run,
      eurPerDay: m.eur_per_day,
      eurPerMonth: m.eur_per_month,
      tokensPerMinute: m.tokens_per_minute,
      expiresAt: m.expires_at,
      createdAt: m.created_at,
      gatewayKeyId: m.gateway_key_id,
      keys: keysByMandate.get(m.id) ?? [],
      spend: overview?.spend.byMandate[m.id] ?? ZERO,
    };
  });

  const templates: TemplateView[] = (templatesRes.data ?? []).map((t) => ({
    role: t.role,
    label: t.label,
    description: t.description,
    capabilities: t.capabilities,
    allowedModels: t.allowed_models,
    eurPerRun: t.eur_per_run,
    eurPerDay: t.eur_per_day,
    eurPerMonth: t.eur_per_month,
    tokensPerMinute: t.tokens_per_minute,
    meter: t.meter,
  }));

  const pricedModels: PricedModelView[] = (pricedRes.data ?? []).map((p) => ({
    model: p.model,
    provider: p.provider,
    eurInPerMtok: Number(p.eur_in_per_mtok),
    eurOutPerMtok: Number(p.eur_out_per_mtok),
  }));

  const toEvent = (row: NonNullable<typeof openRes.data>[number]): EventView => ({
    id: row.id,
    createdAt: row.created_at,
    rule: row.rule,
    severity: row.severity,
    actionTaken: row.action_taken,
    summary: typeof row.summary === "string" ? row.summary.slice(0, 300) : null,
    subjectMandateId: row.subject_mandate_id,
    notifiedAt: row.notified_at,
    resolvedAt: row.resolved_at,
  });

  return {
    now: now.toISOString(),
    overview,
    mandates,
    templates,
    agents,
    projects,
    pricedModels,
    openEvents: (openRes.data ?? []).map(toEvent),
    resolvedEvents: (resolvedRes.data ?? []).map(toEvent),
    gatewayConfigured: DEMO_MODE || bifrostAdminFromEnv() !== null,
    killCommand: process.env.SENTINEL_KILL_COMMAND?.trim() || null,
    sessions,
    globalKeys,
    errors,
    // An agents-only failure no longer hides mandates that did load: the panel keeps the
    // list and says the agent names are missing.
    failed: {
      mandates: Boolean(mandatesRes.error),
      agents: Boolean(agentsRes.error),
      events: Boolean(openRes.error || resolvedRes.error),
    },
  };
}
