/**
 * The four people who work in the invented studio besides its owner, the two departments, what each
 * was given, and what the projects are worth. Everybody and every amount is invented.
 *
 * Each of them shows another way of giving access: Tamsin leads one project, Noor works on one and
 * gets a second through her department, Idris keeps the accounts of all of them and is the only one
 * who sees Money, Maeve reads one project and changes nothing.
 */
import { PRESETS, type Preset } from "../../people/presets";
import { DEMO_PEOPLE, DEMO_PERSON_NAMES, demoPersonEmail, type DemoPersonKey } from "../see-as";
import type { Row } from "../store/types";
import { DAY, HOUR, seedId, seedRow, type SeedContext } from "./context";
import { agentId, personId, projectId, type ProjectKey } from "./studio";

type Text = readonly [en: string, pt: string];

/* ---------------------------------------- people and departments ---------------------------------------- */

export const memberProfileRows = ({ ago }: SeedContext): Row[] =>
  DEMO_PEOPLE.map((key, index) =>
    seedRow("profiles", {
      id: personId(key),
      email: demoPersonEmail(key),
      role: "member",
      name: DEMO_PERSON_NAMES[key],
      created_at: ago((90 - index * 20) * DAY),
    }),
  );

const TEAMS = {
  design: { name: ["Design", "Design"], people: ["noor", "tamsin"] },
  accounts: { name: ["Accounts", "Contas"], people: ["idris"] },
} as const satisfies Record<
  string,
  { name: readonly [string, string]; people: readonly DemoPersonKey[] }
>;
type TeamKey = keyof typeof TEAMS;
const TEAM_KEYS = Object.keys(TEAMS) as TeamKey[];
const teamId = (key: TeamKey): string => seedId(`team:${key}`);

export const teamRows = ({ t, ago }: SeedContext): Row[] =>
  TEAM_KEYS.map((key) =>
    seedRow("teams", {
      id: teamId(key),
      name: t(TEAMS[key].name[0], TEAMS[key].name[1]),
      created_at: ago(80 * DAY),
    }),
  );

export const teamMemberRows = ({ ago }: SeedContext): Row[] =>
  TEAM_KEYS.flatMap((key) =>
    TEAMS[key].people.map((person) =>
      seedRow("team_members", {
        team_id: teamId(key),
        profile_id: personId(person),
        created_at: ago(70 * DAY),
      }),
    ),
  );

type GrantSeed = readonly [
  to: { readonly person: DemoPersonKey } | { readonly team: TeamKey },
  /** Null: every project, new ones too. */
  project: ProjectKey | null,
  role: Preset,
];
const GRANTS: readonly GrantSeed[] = [
  [{ person: "tamsin" }, "ferries", "lead"],
  [{ person: "noor" }, "timer", "team"],
  [{ person: "maeve" }, "museum", "reader"],
  [{ team: "design" }, "site", "team"],
  [{ team: "accounts" }, null, "accounts"],
];

export const grantRows = ({ ago }: SeedContext): Row[] =>
  GRANTS.map(([to, project, role], index) =>
    seedRow("access_grants", {
      id: seedId(`grant:${index}`),
      profile_id: "person" in to ? personId(to.person) : null,
      team_id: "team" in to ? teamId(to.team) : null,
      project_id: project === null ? null : projectId(project),
      ...PRESETS[role],
      preset: role,
      created_at: ago((60 - index * 5) * DAY),
    }),
  );

/* ---------------------------------------- what they wrote ---------------------------------------- */

const teamTaskId = (name: string): string => seedId(`team-task:${name}`);

/** Two tasks that people other than the owner hold; the first one Tamsin wrote herself. */
export const teamTaskRows = ({ t, ago, ahead }: SeedContext): Row[] => [
  seedRow("tasks", {
    id: teamTaskId("pier"),
    project_id: projectId("ferries"),
    title: t(
      "Read the winter timetable on a phone at the pier",
      "Ler o horário de inverno no telemóvel, no cais",
    ),
    description_md: t(
      "In the sun, with gloves on. The times must be readable without zooming.",
      "Ao sol e de luvas. As horas têm de se ler sem ampliar.",
    ),
    status: "in_progress",
    priority: "medium",
    assignee_type: "human",
    assignee_id: agentId("tamsin"),
    origin: "ui",
    created_by: personId("tamsin"),
    edited_by: personId("tamsin"),
    deadline_at: ahead(2 * DAY),
    sort_order: 900,
    started_at: ago(20 * HOUR),
    created_at: ago(2 * DAY),
    updated_at: ago(20 * HOUR),
  }),
  seedRow("tasks", {
    id: teamTaskId("invoice"),
    project_id: projectId("ferries"),
    title: t("Send the second invoice to the ferries", "Enviar a segunda fatura aos ferries"),
    status: "todo",
    priority: "medium",
    assignee_type: "human",
    assignee_id: agentId("idris"),
    origin: "ui",
    deadline_at: ahead(6 * DAY),
    sort_order: 901,
    created_at: ago(3 * DAY),
    updated_at: ago(3 * DAY),
  }),
];

/** Starts above the ids of `work.ts`, which counts from 1. */
const FIRST_TEAM_EVENT = 100_000;

export const teamTaskEventRows = ({ t, ago }: SeedContext): Row[] =>
  (
    [
      ["pier", "created", `person:${personId("tamsin")}`, { via: "ui" }, 2 * DAY],
      ["invoice", "created", "admin", {}, 3 * DAY],
      [
        "pier",
        "comment",
        `person:${personId("tamsin")}`,
        {
          note_md: t(
            "The small print under the table is too small. Everything else reads well.",
            "As letras pequenas por baixo da tabela são demasiado pequenas. O resto lê-se bem.",
          ),
          via: "ui",
        },
        19 * HOUR,
      ],
    ] as const
  ).map(([task, type, actor, payload, minutes], index) =>
    seedRow("task_events", {
      id: FIRST_TEAM_EVENT + index,
      task_id: teamTaskId(task),
      type,
      actor,
      payload,
      created_at: ago(minutes),
    }),
  );

export const teamNoteRows = ({ t, ago }: SeedContext): Row[] => [
  seedRow("project_notes", {
    id: seedId("team-note:pier"),
    project_id: projectId("ferries"),
    body_md: t(
      "Went to the east pier on Tuesday. The signal drops at the ticket hut, so the page must open from what the phone already has.",
      "Fui ao cais nascente na terça. A rede cai junto à bilheteira, por isso a página tem de abrir com o que o telemóvel já tem.",
    ),
    category: "note",
    author_kind: "person",
    author_label: DEMO_PERSON_NAMES.tamsin,
    author_profile_id: personId("tamsin"),
    source: "text",
    created_at: ago(3 * DAY),
    updated_at: ago(3 * DAY),
  }),
  // Filed under Money: read with that right, not with Documents.
  seedRow("project_notes", {
    id: seedId("team-note:split"),
    project_id: projectId("ferries"),
    body_md: t(
      "Maud asked for the second half in two invoices, one in each quarter. Agreed.",
      "A Maud pediu a segunda metade em duas faturas, uma em cada trimestre. Combinado.",
    ),
    category: "decision",
    author_kind: "person",
    author_label: DEMO_PERSON_NAMES.idris,
    author_profile_id: personId("idris"),
    source: "text",
    is_money: true,
    created_at: ago(5 * DAY),
    updated_at: ago(5 * DAY),
  }),
];

/* ---------------------------------------- money ---------------------------------------- */

type LineSeed = readonly [
  kind: "income" | "cost",
  status: "planned" | "invoiced" | "paid",
  label: Text,
  amount: number,
  /** Days from today: issued, due, paid. */
  days: readonly [issued: number | null, due: number | null, paid: number | null],
];
type MoneySeed = {
  readonly agreed: number | null;
  readonly note: Text;
  readonly lines: readonly LineSeed[];
};

const MONEY: Partial<Record<ProjectKey, MoneySeed>> = {
  ferries: {
    agreed: 18_400,
    note: ["Half on signing, half on launch.", "Metade na assinatura, metade no lançamento."],
    lines: [
      ["income", "paid", ["First half", "Primeira metade"], 9_200, [-64, -34, -41]],
      [
        "income",
        "planned",
        ["Second half, on launch", "Segunda metade, no lançamento"],
        9_200,
        [null, 21, null],
      ],
      [
        "cost",
        "invoiced",
        ["Harbor feed, one year", "Fonte do porto, um ano"],
        480,
        [-9, 21, null],
      ],
      ["cost", "paid", ["Pier signs, printed", "Placas dos cais, impressão"], 312.5, [-20, -6, -8]],
    ],
  },
  museum: {
    agreed: 6_200,
    note: [
      "The town pays 60 days after the invoice. It needs a purchase number.",
      "A câmara paga a 60 dias da fatura. Precisa de número de compromisso.",
    ],
    lines: [
      [
        "income",
        "invoiced",
        ["Audio guide, whole job", "Guia áudio, trabalho completo"],
        6_200,
        [-12, 48, null],
      ],
      ["cost", "paid", ["Voice recording", "Gravação de voz"], 740, [-30, -16, -18]],
    ],
  },
  timer: {
    agreed: null,
    note: [
      "Our own product: no client, only costs so far.",
      "Produto nosso: sem cliente, por agora só custos.",
    ],
    lines: [
      [
        "cost",
        "paid",
        ["Illustrations, first set", "Ilustrações, primeiro conjunto"],
        650,
        [-25, -11, -14],
      ],
      ["cost", "planned", ["Store fee, yearly", "Taxa da loja, anual"], 99, [null, 30, null]],
    ],
  },
};
const MONEY_KEYS = Object.keys(MONEY) as ProjectKey[];

export const moneyRows = ({ t, ago }: SeedContext): Row[] =>
  MONEY_KEYS.map((key) => {
    const seed = MONEY[key] as MoneySeed;
    return seedRow("project_money", {
      project_id: projectId(key),
      currency: "EUR",
      agreed_value: seed.agreed,
      note_md: t(...seed.note),
      created_at: ago(64 * DAY),
      updated_at: ago(5 * DAY),
    });
  });

export const moneyLineRows = ({ t, ago, date }: SeedContext): Row[] =>
  MONEY_KEYS.flatMap((key) =>
    (MONEY[key] as MoneySeed).lines.map(
      ([kind, status, label, amount, [issued, due, paid]], index) =>
        seedRow("project_money_lines", {
          id: seedId(`money-line:${key}:${index}`),
          project_id: projectId(key),
          kind,
          status,
          label: t(...label),
          amount,
          issued_on: issued === null ? null : date(issued),
          due_on: due === null ? null : date(due),
          paid_on: paid === null ? null : date(paid),
          created_by: "owner",
          created_at: ago((40 - index) * DAY),
          updated_at: ago((8 - index) * DAY),
        }),
    ),
  );
