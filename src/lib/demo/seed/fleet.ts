/** The agents' side: mandates, what they spent, their sessions, the watchdog's events, voice calls. */
import type { Json, Row } from "../store/types";
import { DEMO_ADMIN_EMAIL } from "../constants";
import { DAY, HOUR, seedId, seedRow, steady, type SeedContext } from "./context";
import { accountId } from "./mailboxes";
import { agentId, projectId, type AgentKey, type ProjectKey } from "./studio";

type Text = readonly [en: string, pt: string];

const FAST = "deepseek/deepseek-v4-flash";
const DEEP = "deepseek/deepseek-v4-pro";
const WIDE = "gemini/gemini-3.8-flash";
const LIGHT = "gemini/gemini-3.5-flash-lite";

/* ---------------------------------------- mandates ---------------------------------------- */

const READ = ["project.read", "task.read"];
const WRITE = [...READ, "task.write", "note.write", "report.write"];

type RoleSeed = {
  readonly label: Text;
  readonly text: Text;
  readonly can: readonly string[];
  readonly models: readonly string[];
  readonly run: number | null;
  readonly day: number | null;
  readonly month: number | null;
  readonly speed: number | null;
  readonly meter: "api" | "subscription";
};

const ROLES: Readonly<Record<string, RoleSeed>> = {
  builder: {
    label: ["Builder", "Construtor"],
    text: [
      "Builds one piece of work on the projects it is given.",
      "Constrói uma parte do trabalho nos projetos que lhe dão.",
    ],
    can: [...WRITE, "approval.request"],
    models: [DEEP, FAST],
    run: 1,
    day: 5,
    month: 50,
    speed: 200_000,
    meter: "api",
  },
  reviewer: {
    label: ["Reviewer", "Revisor"],
    text: [
      "Reads somebody else's work and writes the verdict.",
      "Lê o trabalho de outro agente e escreve o veredicto.",
    ],
    can: WRITE,
    models: [WIDE, DEEP],
    run: 0.5,
    day: 3,
    month: 30,
    speed: 150_000,
    meter: "api",
  },
  checker: {
    label: ["Checker", "Verificador"],
    text: [
      "Runs the same check again and again and reports what changed.",
      "Repete a mesma verificação e diz o que mudou.",
    ],
    can: [...READ, "check.report", "report.write"],
    models: [FAST, LIGHT],
    run: 0.2,
    day: 1,
    month: 15,
    speed: 100_000,
    meter: "api",
  },
  coordinator: {
    label: ["Coordinator", "Coordenador"],
    text: [
      "Sorts what arrives and keeps the day in order.",
      "Ordena o que chega e mantém o dia em ordem.",
    ],
    can: [...READ, "task.write", "note.write", "phase.write", "approval.request"],
    models: [FAST],
    run: 0.1,
    day: 1,
    month: 10,
    speed: 50_000,
    meter: "api",
  },
  mac_sessions: {
    label: ["Laptop sessions", "Sessões no portátil"],
    text: [
      "Coding sessions on the laptop, paid by subscription.",
      "Sessões de código no portátil, pagas pela subscrição.",
    ],
    can: [...WRITE, "phase.write", "approval.request", "session.open"],
    models: ["claude-opus-5-6", "claude-sonnet-5-6"],
    run: null,
    day: null,
    month: null,
    speed: null,
    meter: "subscription",
  },
};

export const templateRows = ({ t, ago }: SeedContext): Row[] =>
  Object.entries(ROLES).map(([role, seed]) =>
    seedRow("mandate_templates", {
      role,
      label: t(...seed.label),
      description: t(...seed.text),
      capabilities: [...seed.can],
      allowed_models: [...seed.models],
      eur_per_run: seed.run,
      eur_per_day: seed.day,
      eur_per_month: seed.month,
      tokens_per_minute: seed.speed,
      meter: seed.meter,
      updated_at: ago(90 * DAY),
    }),
  );

type MandateSeed = {
  readonly agent: AgentKey;
  readonly role: keyof typeof ROLES;
  readonly projects: readonly ProjectKey[];
  /** Euros on an ordinary day, and today so far. */
  readonly daily: number;
  readonly today: number;
  readonly day?: number;
  readonly month?: number;
  readonly expires: number;
  readonly created: number;
  readonly status?: "active" | "paused" | "revoked";
  readonly paused?: Text;
};

const MANDATES: Readonly<Record<string, MandateSeed>> = {
  fern: {
    agent: "fern",
    role: "builder",
    projects: ["ferries", "bakery", "timer", "fleet"],
    daily: 0.5,
    today: 0.92,
    month: 45,
    expires: 24 * DAY,
    created: 36 * DAY,
  },
  juniper: {
    agent: "juniper",
    role: "reviewer",
    projects: ["ferries", "timer", "bakery"],
    daily: 0.3,
    today: 2.64,
    expires: 24 * DAY,
    created: 36 * DAY,
  },
  wren: {
    agent: "wren",
    role: "builder",
    projects: ["museum", "press", "bakery", "site"],
    daily: 0.17,
    today: 0.24,
    day: 2,
    month: 20,
    expires: 17 * DAY,
    created: 43 * DAY,
  },
  moss: {
    agent: "moss",
    role: "builder",
    projects: ["museum", "observatory", "sprig", "timer"],
    daily: 0.13,
    today: 0.12,
    day: 2,
    month: 15,
    expires: 5 * DAY,
    created: 25 * DAY,
  },
  bramble: {
    agent: "bramble",
    role: "checker",
    projects: ["ferries", "press", "ledger", "fleet"],
    daily: 0.09,
    today: 0.07,
    expires: 61 * DAY,
    created: 29 * DAY,
  },
  laptop: {
    agent: "laptop",
    role: "mac_sessions",
    projects: ["ferries", "timer", "fleet"],
    daily: 0,
    today: 0,
    expires: 40 * DAY,
    created: 50 * DAY,
  },
  atlas: {
    agent: "atlas",
    role: "coordinator",
    projects: ["fleet"],
    daily: 0.05,
    today: 0.04,
    expires: 33 * DAY,
    created: 57 * DAY,
  },
  old: {
    agent: "moss",
    role: "builder",
    projects: ["ferries"],
    daily: 0,
    today: 0,
    day: 2,
    month: 15,
    expires: 1 * DAY,
    created: 60 * DAY,
    status: "revoked",
    paused: ["Replaced by a narrower one", "Substituído por um mais estreito"],
  },
};
const MANDATE_KEYS = Object.keys(MANDATES);
const mandateId = (key: string): string => seedId(`mandate:${key}`);
export const mandateOf = (agent: AgentKey): string => mandateId(agent);

const each = <T>(use: (key: string, seed: MandateSeed, role: RoleSeed) => T): T[] =>
  MANDATE_KEYS.map((key) => {
    const seed = MANDATES[key] as MandateSeed;
    return use(key, seed, ROLES[seed.role] as RoleSeed);
  });

export const mandateRows = ({ t, ago, ahead }: SeedContext): Row[] =>
  each((key, seed, role) =>
    seedRow("mandates", {
      id: mandateId(key),
      agent_id: agentId(seed.agent),
      role: seed.role as string,
      project_ids: seed.projects.map(projectId),
      capabilities: [...role.can],
      allowed_models: [...role.models],
      eur_per_run: role.run,
      eur_per_day: seed.day ?? role.day,
      eur_per_month: seed.month ?? role.month,
      tokens_per_minute: role.speed,
      meter: role.meter,
      status: seed.status ?? "active",
      paused_reason: seed.paused === undefined ? null : t(...seed.paused),
      status_changed_at: seed.status === undefined ? null : ago(25 * DAY),
      gateway_key_id: role.meter === "api" && seed.status === undefined ? `demo-${key}` : null,
      expires_at: ahead(seed.expires),
      created_at: ago(seed.created),
      updated_at: ago(DAY),
    }),
  );

/** Prefixes only, like the real page. The hash column holds a word, so no key can match it. */
export function apiKeyRows({ ago }: SeedContext): Row[] {
  const mandateKeys = each((key, seed) =>
    seedRow("api_keys", {
      id: seedId(`key:${key}`),
      name: `mandate:${seed.agent}`,
      key_hash: `demo-no-key-${key}`,
      key_prefix: `gsk_${key.slice(0, 3)}${key.length}`,
      scopes: [],
      agent_id: agentId(seed.agent),
      mandate_id: mandateId(key),
      last_used_at: seed.status === "revoked" ? ago(25 * DAY) : ago(4 + steady(key) * 90),
      revoked_at: seed.status === "revoked" ? ago(25 * DAY) : null,
      created_at: ago(Math.min(seed.created, 7 * DAY)),
    }),
  );
  const globalKeys: [string, string[], AgentKey | null, number][] = [
    ["atlas", ["agent:read", "agent:act", "mail:read"], "atlas", 12],
    ["contact form", ["ingest"], null, 100],
  ];
  return [
    ...mandateKeys,
    ...globalKeys.map(([name, scopes, agent, used]) =>
      seedRow("api_keys", {
        id: seedId(`key:global:${name}`),
        name,
        key_hash: `demo-no-key-global-${name}`,
        key_prefix: `gsk_${name.slice(0, 2)}0x`,
        scopes,
        agent_id: agent === null ? null : agentId(agent),
        last_used_at: ago(used),
        created_at: ago(80 * DAY),
      }),
    ),
  ];
}

export const pricedModelRows = ({ ago }: SeedContext): Row[] =>
  (
    [
      [FAST, 0.39, 1.18],
      [DEEP, 1.18, 3.53],
      [WIDE, 0.67, 3.34],
      [LIGHT, 0.27, 2.23],
    ] as const
  ).map(([model, input, output]) =>
    seedRow("gateway_priced_models", {
      model,
      provider: model.split("/")[0] as string,
      eur_in_per_mtok: input,
      eur_out_per_mtok: output,
      updated_at: ago(20 * DAY),
    }),
  );

/* ---------------------------------------- spend ---------------------------------------- */

const cents = (value: number): number => Math.round(value * 10_000) / 10_000;

export function usageRows({ anchor, ago }: SeedContext): Row[] {
  const minutes = (ms: number): number => (anchor - ms) / 60_000;
  const date = new Date(anchor);
  // Budgets count the UTC day, so "today" is spread over the part of it that has passed.
  const dayStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  const rows: Record<string, Json>[] = [];
  const add = (key: string, seed: MandateSeed, role: RoleSeed, at: number, cost: number): void => {
    const name = `${key}:${rows.length}`;
    const model = role.models[steady(name) < 0.65 ? 0 : role.models.length - 1] as string;
    const project = seed.projects[
      Math.floor(steady(`${name}:p`) * seed.projects.length)
    ] as ProjectKey;
    rows.push({
      mandate_id: mandateId(key),
      agent_id: agentId(seed.agent),
      project_id: projectId(project),
      meter: "api",
      provider: model.split("/")[0] as string,
      model,
      input_tokens: Math.round(cost * 520_000),
      output_tokens: Math.round(cost * 61_000),
      cached_tokens: Math.round(cost * 210_000),
      cost_eur: cents(cost),
      latency_ms: Math.round(900 + steady(`${name}:l`) * 5200),
      outcome: "ok",
      source: "gateway",
      occurred_at: ago(minutes(at)),
      recorded_at: ago(minutes(at)),
    });
  };
  each((key, seed, role) => {
    if (role.meter !== "api" || seed.status === "revoked") return;
    for (let day = 1; day <= Math.min(31, Math.floor(seed.created / DAY)); day += 1) {
      const factor = 0.45 + steady(`${key}:${day}`) * 1.1;
      add(
        key,
        seed,
        role,
        dayStart - day * 86_400_000 + (9 + steady(`${key}:${day}:h`) * 12) * 3_600_000,
        seed.daily * factor,
      );
    }
    for (const part of [0.2, 0.5, 0.85]) {
      add(
        key,
        seed,
        role,
        dayStart + (anchor - dayStart) * part,
        seed.today * (part === 0.5 ? 0.45 : 0.275),
      );
    }
  });
  // One refused call: the revoked mandate's old key, tried once more.
  rows.push({
    mandate_id: mandateId("old"),
    agent_id: agentId("moss"),
    meter: "api",
    provider: "deepseek",
    model: FAST,
    input_tokens: 0,
    output_tokens: 0,
    cached_tokens: 0,
    cost_eur: 0,
    outcome: "refused_mandate",
    source: "gateway",
    occurred_at: ago(25 * DAY),
    recorded_at: ago(25 * DAY),
  });
  for (let sample = 0; sample < 6; sample += 1) {
    rows.push({
      mandate_id: mandateId("laptop"),
      agent_id: agentId("laptop"),
      meter: "subscription",
      provider: "anthropic",
      model: "claude-opus-5-6",
      input_tokens: 0,
      output_tokens: 0,
      cached_tokens: 0,
      cost_eur: 0,
      outcome: "ok",
      source: "claude_statusline",
      five_hour_pct: 46 - sample * 6,
      seven_day_pct: 38 - sample,
      resets_at: ago(-130),
      seven_day_resets_at: ago(-(3 * DAY + 5 * HOUR)),
      occurred_at: ago(6 + sample * 35),
      recorded_at: ago(6 + sample * 35),
    });
  }
  for (const call of CALLS) {
    rows.push({
      agent_id: agentId("atlas"),
      meter: "voice",
      provider: "gemini",
      model: CALL_MODEL,
      input_tokens: call.seconds * 25,
      output_tokens: call.seconds * 11,
      cached_tokens: 0,
      cost_eur: call.cost,
      outcome: "ok",
      source: "atlas_call",
      external_id: `call:${call.key}`,
      occurred_at: ago(call.ago),
      recorded_at: ago(call.ago),
    });
  }
  return rows.map((row, index) => seedRow("usage_ledger", { id: index + 1, ...row }));
}

/* ---------------------------------------- watchdog and sessions ---------------------------------------- */

export function sentinelEventRows({ t, ago }: SeedContext): Row[] {
  const events: [string, string, string, number, number | null, string, string][] = [
    [
      "spend.mandate.day_80",
      "alert",
      "juniper",
      58,
      null,
      "Juniper is at 88% of today's budget (€2.64 of €3.00).",
      "A Juniper está a 88 % do orçamento de hoje (2,64 € de 3,00 €).",
    ],
    [
      "mandate.expiring",
      "digest",
      "moss",
      6 * HOUR,
      null,
      "Moss's mandate ends in five days.",
      "O mandato do Moss termina daqui a cinco dias.",
    ],
    [
      "runaway.task_loop",
      "critical",
      "fern",
      18 * DAY,
      18 * DAY - 40,
      "Fern reopened the same task nine times in ten minutes. Its mandate was paused.",
      "A Fern reabriu a mesma tarefa nove vezes em dez minutos. O mandato ficou em pausa.",
    ],
    [
      "mandate.out_of_scope",
      "alert",
      "old",
      25 * DAY,
      25 * DAY - 90,
      "Moss asked for a project outside its mandate. Refused.",
      "O Moss pediu um projeto fora do seu mandato. Recusado.",
    ],
    [
      "spend.mandate.day_80",
      "digest",
      "fern",
      4 * DAY,
      4 * DAY - 300,
      "Fern used 81% of a day's budget.",
      "A Fern gastou 81 % do orçamento de um dia.",
    ],
    [
      "liveness.ledger_lag",
      "digest",
      "bramble",
      9 * DAY,
      9 * DAY - 25,
      "The spend reader was twelve minutes late.",
      "O leitor de gastos atrasou-se doze minutos.",
    ],
  ];
  return events.map(([rule, severity, mandate, minutes, resolved, en, pt], index) =>
    seedRow("sentinel_events", {
      id: index + 1,
      rule,
      severity,
      subject_mandate_id: mandateId(mandate),
      subject_agent_id: agentId((MANDATES[mandate] as MandateSeed).agent),
      detail: { summary: t(en, pt) },
      action_taken: severity === "critical" ? "paused_mandate" : "none",
      notified_at: severity === "digest" ? null : ago(minutes - 1),
      resolved_at: resolved === null ? null : ago(resolved),
      created_at: ago(minutes),
    }),
  );
}

export function heartbeatRows({ ago, ahead }: SeedContext): Row[] {
  const beats: [string, Json][] = [
    [
      "sentinel",
      {
        ok: true,
        caps: {
          month_total_eur: 80,
          month_by_provider_eur: { deepseek: 60, gemini: 25 },
          mode: "hard",
          soft_until: ahead(-30 * DAY),
        },
        subscription_limits: { five_hour_pct: 70, seven_day_pct: 80 },
      },
    ],
    ["ledger_puller", { ok: true }],
    ["reconciler", { ok: true, gateway: "ok" }],
  ];
  return beats.map(([service, detail]) =>
    seedRow("service_heartbeats", {
      service,
      detail,
      beats: 41_872,
      beat_at: ago(1),
      prev_beat_at: ago(2),
    }),
  );
}

export function sessionRows({ ago }: SeedContext): Row[] {
  const sessions: [string, ProjectKey, string, string, number, number, number | null][] = [
    ["laptop", "ferries", "ferry-site", "claude-opus-5-6", 128, 4, null],
    ["fern", "timer", "tandem-timer", DEEP, 74, 9, null],
    ["juniper", "ferries", "ferry-site", WIDE, 190, 95, 95],
    ["wren", "museum", "museum-guide", DEEP, 66, 50, 50],
    ["bramble", "ledger", "night-checks", FAST, 7 * HOUR, 5 * HOUR, 5 * HOUR],
  ];
  return sessions.map(([mandate, project, folder, model, started, last, ended], index) =>
    seedRow("agent_sessions", {
      id: seedId(`session:${index}`),
      mandate_id: mandateId(mandate),
      agent_id: agentId((MANDATES[mandate] as MandateSeed).agent),
      client_session_id: `demo-${index}`,
      client: "claude_code",
      project_id: projectId(project),
      cwd_name: folder,
      start_source: "startup",
      model,
      started_at: ago(started),
      last_start_at: ago(started),
      first_seen_at: ago(started),
      ended_at: ended === null ? null : ago(ended),
      end_reason: ended === null ? null : "logout",
      last_event: ended === null ? "task_event" : "session_end",
      last_event_at: ago(last),
      event_count: 24 + index * 7,
      todos_created: 5,
      todos_completed: ended === null ? 3 : 5,
    }),
  );
}

/* ---------------------------------------- mail access ---------------------------------------- */

const grantId = (key: string): string => seedId(`mail-grant:${key}`);

export function mailGrantRows({ t, ago }: SeedContext): Row[] {
  const grant = (key: string, minutes: number, extra: Record<string, Json>): Row =>
    seedRow("mail_grants", {
      id: grantId(key),
      api_key_id: seedId("key:global:atlas"),
      account_ids: [accountId("clients")],
      scope: "headers",
      minutes: 30,
      opened_by: "atlas",
      requested_at: ago(minutes),
      pending_until: ago(minutes - 15),
      headers_listed: 0,
      bodies_read: 0,
      drafts_saved: 0,
      ...extra,
    });
  const closed = (minutes: number, via: string): Record<string, Json> => ({
    status: "closed",
    decided_via: via,
    decided_at: ago(minutes - 1),
    opened_at: ago(minutes - 1),
    expires_at: ago(minutes - 31),
    closed_at: ago(minutes - 20),
    closed_reason: "run_ended",
  });
  return [
    grant("morning", 6 * HOUR, {
      ...closed(6 * HOUR, "web"),
      headers_listed: 14,
      reason: t("Which clients wrote overnight?", "Que clientes escreveram de noite?"),
    }),
    grant("ida", 2 * HOUR, {
      ...closed(2 * HOUR, "telegram_torrelume"),
      scope: "content",
      bodies_read: 1,
      reason: t(
        "Read Ida's message to draft an answer",
        "Ler a mensagem da Ida para preparar uma resposta",
      ),
    }),
  ];
}

export function mailUseRows({ ago }: SeedContext): Row[] {
  const uses: [string, string, number, number, string, string | null][] = [
    ["ida", "body", 1, 2 * HOUR - 3, "allowed", null],
    ["morning", "list", 14, 6 * HOUR - 4, "allowed", null],
    ["morning", "body", 0, 6 * HOUR - 6, "refused", "scope_headers_only"],
  ];
  return uses.map(([grant, action, messages, minutes, outcome, reason], index) =>
    seedRow("mail_grant_uses", {
      id: index + 1,
      grant_id: grantId(grant),
      api_key_id: seedId("key:global:atlas"),
      account_id: accountId("clients"),
      action,
      folder: "INBOX",
      messages,
      outcome,
      reason,
      repeats: 0,
      at: ago(minutes),
    }),
  );
}

export const mailAgentAccountRows = ({ ago }: SeedContext): Row[] => [
  seedRow("mail_agent_accounts", { account_id: accountId("clients"), allowed_at: ago(40 * DAY) }),
];

export const settingRows = ({ ago }: SeedContext): Row[] => {
  const settings: Record<string, Json> = {
    "llm.triage": {
      primary: { provider: "deepseek", model: "deepseek-flash" },
      fallback: { provider: "gemini", model: "gemini-3.5-flash-lite" },
    },
    mail_digest: {
      enabled: true,
      account_ids: [accountId("clients")],
      folders: ["INBOX"],
      times: ["08:00", "17:30"],
      weekdays: [1, 2, 3, 4, 5],
    },
  };
  return Object.entries(settings).map(([key, value]) =>
    seedRow("app_settings", { key, value, updated_at: ago(30 * DAY) }),
  );
};

export const profileRows = ({ ago }: SeedContext): Row[] => [
  // The id is replaced by the visitor's own (`store/fetch.ts`).
  seedRow("profiles", {
    id: seedId("profile"),
    email: DEMO_ADMIN_EMAIL,
    role: "admin",
    created_at: ago(200 * DAY),
  }),
];

/* ---------------------------------------- calls with Atlas ---------------------------------------- */

const CALL_MODEL = "gemini-live";

type CallSeed = {
  readonly key: string;
  readonly ago: number;
  readonly seconds: number;
  readonly cost: number;
  readonly summary: Text;
  readonly turns: readonly (readonly ["user" | "atlas", string, string])[];
  readonly tools: readonly (readonly [after: number, tool: string, outcome: string])[];
};

const CALLS: readonly CallSeed[] = [
  {
    key: "morning",
    ago: 150,
    seconds: 164,
    cost: 0.062,
    summary: [
      "- Five questions wait; the ferry release and Ida's answer come first.\n- The observatory proposal is due today.\n- Moved **Print labels from the order list** to next week.",
      "- Há cinco perguntas à espera; a publicação dos ferries e a resposta à Ida vêm primeiro.\n- A proposta do observatório é para hoje.\n- **Imprimir etiquetas a partir da lista** passou para a semana que vem.",
    ],
    turns: [
      ["user", "Good morning. What does today look like?", "Bom dia. Como está o dia de hoje?"],
      [
        "atlas",
        "Four things on the calendar, the first at half past nine. Five questions are waiting for you, and the proposal for the observatory is due today.",
        "Quatro coisas na agenda, a primeira às nove e meia. Há cinco perguntas à tua espera, e a proposta do observatório é para hoje.",
      ],
      ["user", "Which of the questions can't wait?", "Quais das perguntas não podem esperar?"],
      [
        "atlas",
        "Two. Fern wants to publish the winter timetable, and Ida is waiting for an answer about a missing order. The draft is ready.",
        "Duas. A Fern quer publicar o horário de inverno, e a Ida espera resposta sobre uma encomenda que falta. O rascunho está pronto.",
      ],
      [
        "user",
        "I'll read them after coffee. Push the label printing to next week.",
        "Leio-as depois do café. Passa a impressão das etiquetas para a semana que vem.",
      ],
      [
        "atlas",
        "Done. Print labels from the order list is now due next week.",
        "Feito. Imprimir etiquetas a partir da lista fica para a semana que vem.",
      ],
    ],
    tools: [
      [9, "resumo_do_dia", "result"],
      [41, "aprovacoes_pendentes", "result"],
      [112, "adiar_tarefa", "result"],
    ],
  },
  {
    key: "walk",
    ago: DAY + 5 * HOUR,
    seconds: 96,
    cost: 0.037,
    summary: [
      "- Logged a note on **Tandem Timer**: two people, never groups.\n- Nothing urgent.",
      "- Ficou uma nota em **Tandem Timer**: duas pessoas, nunca grupos.\n- Nada urgente.",
    ],
    turns: [
      [
        "user",
        "Note for the timer: no teams, no groups. Two people.",
        "Nota para o temporizador: nada de equipas, nada de grupos. Duas pessoas.",
      ],
      ["atlas", "Saved as a decision on Tandem Timer.", "Guardado como decisão no Tandem Timer."],
      ["user", "Anything burning?", "Alguma coisa a arder?"],
      [
        "atlas",
        "Nothing. Bramble matched the bank lines and one is left without a name.",
        "Nada. O Bramble conferiu os movimentos do banco e sobrou um sem nome.",
      ],
    ],
    tools: [
      [14, "nota_de_projeto", "result"],
      [52, "tarefas", "result"],
    ],
  },
  {
    key: "ferry",
    ago: 3 * DAY + 2 * HOUR,
    seconds: 211,
    cost: 0.079,
    summary: [
      "- Went through the winter timetable with Atlas before Maud's call.",
      "- Revisão do horário de inverno com o Atlas antes da chamada da Maud.",
    ],
    turns: [
      ["user", "How far are we with the ferry timetable?", "Como vai o horário dos ferries?"],
      [
        "atlas",
        "Three hundred and twelve sailings are in. Fern is comparing them with the printed one.",
        "Estão lá trezentas e doze viagens. A Fern está a compará-las com o impresso.",
      ],
    ],
    tools: [
      [11, "procurar_projeto", "result"],
      [38, "tarefas", "result"],
    ],
  },
];

export function callRows({ anchor, t, ago }: SeedContext): Row[] {
  return CALLS.map((call) => {
    const start = anchor - call.ago * 60_000;
    const at = (seconds: number): string => new Date(start + seconds * 1000).toISOString();
    const step = call.seconds / (call.turns.length + 1);
    return seedRow("atlas_calls", {
      id: seedId(`call:${call.key}`),
      started_at: at(0),
      model: CALL_MODEL,
      max_seconds: 1800,
      limits: { call_minutes: 30, day_minutes: 60, month_eur: 10 },
      tokens_minted: 1,
      last_token_at: at(0),
      ended_at: at(call.seconds),
      end_reason: "hangup",
      seconds: call.seconds,
      input_tokens: call.seconds * 25,
      output_tokens: call.seconds * 11,
      cost_eur: call.cost,
      cost_estimated: false,
      transcript: call.turns.map(([role, en, pt], index) => ({
        seq: index + 1,
        role,
        text: t(en, pt),
        at: at(Math.round(step * (index + 0.5))),
      })),
      transcript_truncated: false,
      tools: call.tools.map(([after, tool, outcome]) => ({ at: at(after), tool, outcome })),
      summary_md: t(...call.summary),
      summary_sent_at: ago(call.ago - call.seconds / 60 - 1),
    });
  });
}
