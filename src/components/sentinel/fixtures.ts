/**
 * Fixture data for the `/dev/components` gallery and the component tests: one plausible
 * Tuesday evening on the Sentinela page (a paused reviewer at its daily cap, the Mac sessions
 * paused by the kill switch, the reconciler silent, the soft period on). Test data only: no real
 * ids, keys or amounts.
 */
import type { ReportMeta } from "@/actions/reports";
import type { Report } from "@/lib/contracts/report";
import { parseSentinelaOverview } from "@/lib/sentinel/overview";

import type { SentinelaActions } from "./actions";
import type { AgentSessionView, MandateView, SentinelaPageData, TemplateView } from "./types";

export const FIXTURE_NOW = "2026-11-10T19:30:00.000Z";
const now = Date.parse(FIXTURE_NOW);
const at = (minutes: number): string => new Date(now + minutes * 60_000).toISOString();
const DAY = 24 * 60;

const id = (n: number, prefix: string): string =>
  `${prefix.repeat(8)}-0000-4000-8000-${n.toString().padStart(12, "0")}`;

export const FIXTURE_PROJECTS = [
  { id: id(1, "1"), name: "torrelume" },
  { id: id(2, "1"), name: "fennimoor-app" },
  { id: id(3, "1"), name: "Fennimoor Desk" },
  { id: id(4, "1"), name: "example.com" },
];

export const FIXTURE_AGENTS = [
  { id: id(1, "a"), slug: "builder-1", name: "Builder (opencode)", kind: "ai", active: true },
  { id: id(2, "a"), slug: "reviewer-sonnet", name: "Revisor", kind: "ai", active: true },
  { id: id(3, "a"), slug: "alex-mac", name: "Mac do Alex", kind: "human", active: true },
  { id: id(4, "a"), slug: "checker-web", name: "Verificador web", kind: "ai", active: true },
  { id: id(5, "a"), slug: "atlas", name: "Atlas", kind: "ai", active: true },
];

/** The six role templates as the migrations seed them (their model ids predate the gateway's sheet). */
export const FIXTURE_TEMPLATES: TemplateView[] = [
  {
    role: "builder",
    label: "Builder",
    description: "Builds a work package on the projects it is given.",
    capabilities: [
      "project.read",
      "task.read",
      "task.write",
      "note.write",
      "report.write",
      "approval.request",
    ],
    allowedModels: ["deepseek-flash", "deepseek-v4-pro"],
    eurPerRun: 1,
    eurPerDay: 5,
    eurPerMonth: 50,
    tokensPerMinute: 200_000,
    meter: "api",
  },
  {
    role: "reviewer",
    label: "Reviewer",
    description: "Reviews another family's diff.",
    capabilities: ["project.read", "task.read", "task.write", "note.write", "report.write"],
    allowedModels: ["gemini/gemini-3.8-flash", "deepseek/deepseek-v4-pro"],
    eurPerRun: 0.5,
    eurPerDay: 3,
    eurPerMonth: 30,
    tokensPerMinute: 150_000,
    meter: "api",
  },
  {
    role: "checker",
    label: "Checker (loop)",
    description: "Runs a recurring check.",
    capabilities: ["project.read", "task.read", "check.report", "report.write"],
    allowedModels: ["deepseek/deepseek-v4-flash", "gemini/gemini-3.5-flash-lite"],
    eurPerRun: 0.2,
    eurPerDay: 1,
    eurPerMonth: 15,
    tokensPerMinute: 100_000,
    meter: "api",
  },
  {
    role: "mac_sessions",
    label: "Alex's Mac sessions",
    description: "Claude Code on the subscription.",
    capabilities: [
      "project.read",
      "task.read",
      "task.write",
      "note.write",
      "report.write",
      "phase.write",
      "approval.request",
    ],
    allowedModels: ["claude-haiku-5-5", "claude-opus-5-6", "claude-sonnet-5-6"],
    eurPerRun: null,
    eurPerDay: null,
    eurPerMonth: null,
    tokensPerMinute: null,
    meter: "subscription",
  },
];

export const FIXTURE_PRICED = [
  ["deepseek/deepseek-v4-flash", "deepseek", 0.392367, 1.1771],
  ["deepseek/deepseek-v4-pro", "deepseek", 1.1771, 3.5313],
  ["gemini/gemini-3.8-flash", "gemini", 0.668807, 3.344034],
  ["gemini/gemini-3.5-flash-lite", "gemini", 0.267523, 2.229356],
  ["openrouter/deepseek/deepseek-v4.1-flash", "openrouter", 0.267523, 1.070091],
].map(([model, provider, eurIn, eurOut]) => ({
  model: model as string,
  provider: provider as string,
  eurInPerMtok: eurIn as number,
  eurOutPerMtok: eurOut as number,
}));

const mandate = (over: Partial<MandateView> & Pick<MandateView, "id" | "agentId">): MandateView => {
  const agent = FIXTURE_AGENTS.find((a) => a.id === over.agentId);
  return {
    agentSlug: agent?.slug ?? "?",
    agentName: agent?.name ?? "?",
    agentActive: true,
    role: "builder",
    status: "active",
    pausedReason: null,
    meter: "api",
    projectIds: [],
    projectNames: [],
    capabilities: ["project.read", "task.read"],
    allowedModels: [],
    eurPerRun: null,
    eurPerDay: null,
    eurPerMonth: null,
    tokensPerMinute: null,
    expiresAt: at(26 * DAY),
    createdAt: at(-4 * DAY),
    gatewayKeyId: null,
    keys: [],
    spend: { todayEur: 0, monthEur: 0 },
    ...over,
  };
};

export const FIXTURE_MANDATES: MandateView[] = [
  mandate({
    id: id(1, "b"),
    agentId: id(1, "a"),
    role: "builder",
    projectIds: [id(1, "1"), id(2, "1")],
    projectNames: ["torrelume", "fennimoor-app"],
    allowedModels: ["deepseek/deepseek-v4-flash", "deepseek/deepseek-v4-pro"],
    eurPerRun: 1,
    eurPerDay: 5,
    eurPerMonth: 50,
    gatewayKeyId: "vk-builder-1",
    keys: [{ prefix: "gsk_Ab3d", createdAt: at(-4 * DAY), lastUsedAt: at(-4), revokedAt: null }],
    spend: { todayEur: 1.84, monthEur: 21.3 },
  }),
  mandate({
    id: id(2, "b"),
    agentId: id(2, "a"),
    role: "reviewer",
    status: "paused",
    pausedReason: "sentinela: 100 % do orçamento diário",
    projectIds: [id(1, "1")],
    projectNames: ["torrelume"],
    allowedModels: ["gemini/gemini-3.8-flash", "deepseek/deepseek-v4-pro"],
    eurPerRun: 0.5,
    eurPerDay: 3,
    eurPerMonth: 30,
    keys: [{ prefix: "gsk_Rv9q", createdAt: at(-9 * DAY), lastUsedAt: at(-38), revokedAt: null }],
    spend: { todayEur: 3, monthEur: 12.4 },
  }),
  mandate({
    id: id(3, "b"),
    agentId: id(3, "a"),
    role: "mac_sessions",
    status: "paused",
    pausedReason: "kill_switch",
    meter: "subscription",
    projectIds: [id(1, "1"), id(2, "1"), id(3, "1")],
    projectNames: ["torrelume", "fennimoor-app", "Fennimoor Desk"],
    allowedModels: ["claude-haiku-5-5", "claude-opus-5-6", "claude-sonnet-5-6"],
    keys: [{ prefix: "gsk_Mac1", createdAt: at(-2 * DAY), lastUsedAt: at(-12), revokedAt: null }],
  }),
  mandate({
    id: id(4, "b"),
    agentId: id(4, "a"),
    role: "checker",
    projectIds: [id(4, "1")],
    projectNames: ["example.com"],
    allowedModels: ["deepseek/deepseek-v4-flash", "gemini/gemini-3.5-flash-lite"],
    eurPerRun: 0.2,
    eurPerDay: 1,
    eurPerMonth: 15,
    expiresAt: at(9 * DAY),
    createdAt: at(-81 * DAY),
    keys: [{ prefix: "gsk_Chk7", createdAt: at(-81 * DAY), lastUsedAt: null, revokedAt: null }],
    spend: { todayEur: 0.0042, monthEur: 0.81 },
  }),
  mandate({
    id: id(5, "b"),
    agentId: id(5, "a"),
    role: "coordinator",
    status: "revoked",
    pausedReason: "substituído pelo mandato novo",
    allowedModels: ["deepseek/deepseek-v4-flash"],
    eurPerDay: 1,
    eurPerMonth: 10,
    expiresAt: at(-2 * DAY),
    createdAt: at(-40 * DAY),
    keys: [
      {
        prefix: "gsk_Atl0",
        createdAt: at(-40 * DAY),
        lastUsedAt: at(-3 * DAY),
        revokedAt: at(-3 * DAY),
      },
    ],
  }),
];

export const FIXTURE_OVERVIEW = parseSentinelaOverview(
  {
    spend: {
      today_eur: 4.8442,
      month_eur: 34.51,
      by_provider: [
        { provider: "deepseek", today_eur: 3.1, month_eur: 21.0 },
        { provider: "gemini", today_eur: 1.7442, month_eur: 12.7 },
        { provider: "openrouter", today_eur: 0, month_eur: 0.81 },
      ],
      by_agent: [
        {
          agent_id: id(1, "a"),
          slug: "builder-1",
          name: "Builder (opencode)",
          today_eur: 1.84,
          month_eur: 21.3,
        },
        {
          agent_id: id(2, "a"),
          slug: "reviewer-sonnet",
          name: "Revisor",
          today_eur: 3,
          month_eur: 12.4,
        },
        {
          agent_id: id(4, "a"),
          slug: "checker-web",
          name: "Verificador web",
          today_eur: 0.0042,
          month_eur: 0.81,
        },
      ],
      by_project: [
        { project_id: id(1, "1"), name: "torrelume", today_eur: 4.21, month_eur: 25.9 },
        { project_id: id(2, "1"), name: "fennimoor-app", today_eur: 0.63, month_eur: 7.8 },
        { project_id: id(4, "1"), name: "example.com", today_eur: 0.0042, month_eur: 0.81 },
      ],
      by_mandate: [],
    },
    subscription: {
      occurred_at: at(-3),
      five_hour_pct: 63,
      seven_day_pct: 41,
      resets_at: at(100),
      seven_day_resets_at: at(3 * DAY + 200),
      source: "claude_statusline",
      agent_slug: "alex-mac",
    },
    heartbeats: [
      {
        service: "sentinel",
        beat_at: at(-1),
        ok: true,
        caps: {
          month_total_eur: 60,
          month_by_provider_eur: { deepseek: 40, gemini: 20 },
          mode: "soft",
          soft_until: at(14 * DAY),
        },
        subscription_limits: { five_hour_pct: 70, seven_day_pct: 80 },
      },
      { service: "ledger_puller", beat_at: at(-2), ok: true },
      { service: "reconciler", beat_at: at(-19), ok: true, gateway: "not_configured" },
    ],
  },
  new Date(FIXTURE_NOW),
);

/** The latest Claude Code session per mandate (agent_sessions). */
export const FIXTURE_SESSIONS: AgentSessionView[] = [
  {
    id: id(1, "5"),
    mandateId: id(3, "b"),
    agentSlug: "alex-mac",
    projectName: "torrelume",
    cwdName: "wt-torrelume-wave-a",
    model: "claude-opus-5-6",
    startedAt: at(-95),
    lastEventAt: at(-12),
    endedAt: null,
  },
  {
    id: id(2, "5"),
    mandateId: id(1, "b"),
    agentSlug: "builder-1",
    projectName: "fennimoor-app",
    cwdName: "fennimoor-app",
    model: "deepseek/deepseek-v4-pro",
    startedAt: at(-6 * 60),
    lastEventAt: at(-4 * 60),
    endedAt: at(-4 * 60),
  },
];

export const FIXTURE_PAGE: SentinelaPageData = {
  now: FIXTURE_NOW,
  overview: FIXTURE_OVERVIEW,
  mandates: FIXTURE_MANDATES,
  templates: FIXTURE_TEMPLATES,
  agents: FIXTURE_AGENTS,
  projects: FIXTURE_PROJECTS,
  pricedModels: FIXTURE_PRICED,
  openEvents: [
    {
      id: 412,
      createdAt: at(-26),
      rule: "kill_switch",
      severity: "critical",
      actionTaken: "kill_switch",
      summary: "Kill switch: 1 mandato(s) pausado(s). Motivo: gasto estranho no Gemini",
      subjectMandateId: null,
      notifiedAt: at(-25),
      resolvedAt: null,
    },
    {
      id: 409,
      createdAt: at(-55),
      rule: "spend.mandate_day",
      severity: "alert",
      actionTaken: "paused_mandate",
      summary: "reviewer-sonnet: 100 % do orçamento diário (3,00 €)",
      subjectMandateId: id(2, "b"),
      notifiedAt: null,
      resolvedAt: null,
    },
    {
      id: 401,
      createdAt: at(-6 * 60),
      rule: "drift.mandate_expiring",
      severity: "digest",
      actionTaken: "none",
      summary: "checker-web expira em 9 dias",
      subjectMandateId: id(4, "b"),
      notifiedAt: null,
      resolvedAt: null,
    },
  ],
  resolvedEvents: [
    {
      id: 377,
      createdAt: at(-2 * DAY),
      rule: "out_of_mandate",
      severity: "alert",
      actionTaken: "paused_mandate",
      summary: "builder-1: 3 pedidos fora do mandato em 10 min (project_not_in_mandate)",
      subjectMandateId: id(1, "b"),
      notifiedAt: at(-2 * DAY),
      resolvedAt: at(-2 * DAY + 40),
    },
  ],
  gatewayConfigured: false,
  sessions: FIXTURE_SESSIONS,
  globalKeys: { live: 4, suspended: 0 },
  errors: [],
};

const ok = <T>(value: T) => Promise.resolve(value);

/** Stub levers for the gallery: they answer like the real ones, they write nothing. */
export const FIXTURE_ACTIONS: SentinelaActions = {
  createMandate: async (input) =>
    ok({
      ok: true as const,
      mandateId: id(9, "b"),
      minted: {
        mandateId: id(9, "b"),
        // A made-up key in the real shape, so the gallery shows the one-time dialog as it is.
        key: `gsk_GALLERY${input.role.slice(0, 4).padEnd(4, "x")}0000000000000000000`.slice(0, 36),
        prefix: "gsk_GALL",
        name: `mandate:gallery:${input.role}`,
        expiresAt: at(30 * DAY),
      },
    }),
  mintKey: async (mandateId) =>
    ok({
      ok: true as const,
      minted: {
        mandateId,
        key: "gsk_GALLERYnewkey000000000000000000",
        prefix: "gsk_GALL",
        name: "mandate:gallery",
        expiresAt: at(26 * DAY),
      },
      revoked: 1,
    }),
  pause: async () => ok({ ok: true as const, changed: true, gateway: null }),
  resume: async () => ok({ ok: true as const, changed: true, gateway: "not_configured" as const }),
  resumeMac: async () =>
    ok({ ok: true as const, resumed: 1, refused: 0, gateway: ["not_needed" as const] }),
  resumeGlobalKeys: async () => ok({ ok: true as const, resumed: 4 }),
  revoke: async () => ok({ ok: true as const, changed: true, gateway: null }),
  extend: async (_id, expiresAt) =>
    ok({ ok: true as const, expiresAt, gateway: "not_needed" as const }),
  setBudget: async (_id, budget) =>
    ok({
      ok: true as const,
      changed: true,
      status: "paused" as const,
      budget: {
        eurPerDay: budget.eurPerDay,
        eurPerMonth: budget.eurPerMonth,
        tokensPerMinute: budget.tokensPerMinute,
      },
      gateway: "not_configured" as const,
    }),
  resolveEvent: async () => ok({ ok: true as const, changed: true }),
  killSwitch: async () =>
    ok({
      ok: true as const,
      paused: 2,
      mandateIds: [id(1, "b"), id(4, "b")],
      eventId: 413,
      suspendedKeys: 4,
      gateway: { state: "not_configured" as const, disabled: 0, deleted: 0 },
    }),
};

/* -------------------------------------------------------------------------- */
/* reports                                                                     */
/* -------------------------------------------------------------------------- */

const SERIES_A = id(1, "c");
const SERIES_B = id(2, "c");

export const FIXTURE_REPORTS: ReportMeta[] = [
  {
    id: id(11, "d"),
    series_id: SERIES_A,
    version: 2,
    project_id: id(1, "1"),
    task_id: id(1, "2"),
    title: "Revisão de segurança — página Sentinela",
    superseded_by: null,
    author_kind: "agent",
    author_agent_id: id(2, "a"),
    author_mandate_id: id(2, "b"),
    created_at: at(-90),
  },
  {
    id: id(10, "d"),
    series_id: SERIES_A,
    version: 1,
    project_id: id(1, "1"),
    task_id: id(1, "2"),
    title: "Revisão de segurança — página Sentinela",
    superseded_by: id(11, "d"),
    author_kind: "agent",
    author_agent_id: id(2, "a"),
    author_mandate_id: id(2, "b"),
    created_at: at(-5 * 60),
  },
  {
    id: id(12, "d"),
    series_id: SERIES_B,
    version: 1,
    project_id: id(1, "1"),
    task_id: null,
    title: "Notas de arranque",
    superseded_by: null,
    author_kind: "owner",
    author_agent_id: null,
    author_mandate_id: null,
    created_at: at(-2 * DAY),
  },
];

const BODY: Record<string, string> = {
  [id(11, "d")]: [
    "# Revisão — v2",
    "",
    "Tudo o que a v1 apontou está **resolvido**, menos um ponto.",
    "",
    "| Verificação | Estado |",
    "|---|---|",
    "| `is_admin` em todas as ações | ok |",
    "| chave mostrada uma vez | ok |",
    "| CSRF / Origin | ok (Server Actions) |",
    "",
    "1. Confirmar o `PUT expires_at` no gateway real.",
    "2. Rever os nomes de modelos dos modelos-base.",
    "",
    "```sql",
    "select public.mandate_resume('…');",
    "<script>alert('isto é texto')</script>",
    "```",
  ].join("\n"),
  [id(10, "d")]:
    "# Revisão — v1\n\n- falta o teste do botão Parar tudo\n- a chave ficava no estado depois de fechar",
  [id(12, "d")]:
    "## Arranque\n\nPrimeira parte: mandatos, registo, sentinela. Ver [ADR-0021](https://example.com/adr-0021).",
};

export const fixtureLoadReports = async () =>
  ok({ ok: true as const, reports: FIXTURE_REPORTS, truncated: false });

export const fixtureLoadReport = async (_projectId: string, reportId: string) => {
  const meta = FIXTURE_REPORTS.find((r) => r.id === reportId);
  if (meta === undefined) {
    return ok({
      ok: false as const,
      error: { code: "not_found" as const, message: "Relatório não encontrado." },
    });
  }
  const report: Report = { ...meta, body_md: BODY[reportId] ?? "" };
  return ok({ ok: true as const, report });
};
