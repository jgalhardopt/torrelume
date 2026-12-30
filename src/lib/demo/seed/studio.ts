/** The invented studio: one person, their agents, and the ten projects on the canvas. */
import { OWNER_SLUG } from "@/lib/agents/owner";
import { DEMO_OWNER_NAME } from "../constants";
import { DEMO_PERSON_NAMES, isDemoPerson, type DemoPersonKey } from "../see-as";
import type { Json, Row } from "../store/types";
import { DAY, HOUR, seedId, seedRow, type SeedContext } from "./context";

export const agentId = (key: AgentKey): string => seedId(`agent:${key}`);
export const projectId = (key: ProjectKey): string => seedId(`project:${key}`);
/** The account of one of the people who work here (`team.ts`). */
export const personId = (key: DemoPersonKey): string => seedId(`person:${key}`);

/* ---------------------------------------- agents ---------------------------------------- */

const AGENTS = [
  // key, kind, English name, Portuguese name
  ["owner", "human", DEMO_OWNER_NAME, DEMO_OWNER_NAME],
  ["atlas", "ai", "Atlas", "Atlas"],
  ["fern", "ai", "Fern", "Fern"],
  ["juniper", "ai", "Juniper", "Juniper"],
  ["wren", "ai", "Wren", "Wren"],
  ["moss", "ai", "Moss", "Moss"],
  ["bramble", "ai", "Bramble", "Bramble"],
  ["laptop", "human", "Studio laptop", "Portátil do estúdio"],
  // The four people who were let in (`team.ts`): each has an account, and tasks can be theirs.
  ["noor", "human", DEMO_PERSON_NAMES.noor, DEMO_PERSON_NAMES.noor],
  ["tamsin", "human", DEMO_PERSON_NAMES.tamsin, DEMO_PERSON_NAMES.tamsin],
  ["idris", "human", DEMO_PERSON_NAMES.idris, DEMO_PERSON_NAMES.idris],
  ["maeve", "human", DEMO_PERSON_NAMES.maeve, DEMO_PERSON_NAMES.maeve],
] as const;
export type AgentKey = (typeof AGENTS)[number][0];

export const agentRows = ({ t, ago }: SeedContext): Row[] =>
  AGENTS.map(([key, kind, en, pt]) =>
    seedRow("agents", {
      id: agentId(key),
      // The row the app takes for the owner (`src/lib/agents/owner.ts`).
      slug: key === "owner" ? OWNER_SLUG : key,
      name: t(en, pt),
      kind,
      hermes_profile: kind === "ai" ? key : null,
      profile_id: isDemoPerson(key) ? personId(key) : null,
      active: true,
      created_at: ago(200 * DAY),
    }),
  );

/* ---------------------------------------- projects ---------------------------------------- */

type ProjectSeed = {
  readonly name: string;
  readonly summary: readonly [en: string, pt: string];
  readonly context: readonly [en: string, pt: string];
  readonly goals: readonly [en: string, pt: string];
  readonly phase: string;
  /** "Where we are / next". */
  readonly note: readonly [en: string, pt: string];
  readonly status?: string;
  readonly at: readonly [x: number, y: number];
  readonly size: number;
  readonly started: number;
  readonly tags: readonly TagKey[];
};

export const PROJECTS = {
  ferries: {
    name: "Fennimoor Ferries",
    summary: [
      "Timetable and tickets for a two-boat island ferry line.",
      "Horários e bilhetes de uma linha de ferry com dois barcos.",
    ],
    context: [
      "Two boats, eleven stops, one summer and one winter timetable. Most passengers book on a phone, standing on the pier, often with a weak signal.\n\n**Contact:** Maud Ellery runs the office and answers fast in the morning.",
      "Dois barcos, onze paragens, um horário de verão e outro de inverno. A maioria dos passageiros compra no telemóvel, no cais, muitas vezes com pouca rede.\n\n**Contacto:** a Maud Ellery dirige o escritório e responde depressa de manhã.",
    ],
    goals: [
      "- Winter timetable live before the change of season\n- A ticket in under a minute\n- Delays visible within one minute",
      "- Horário de inverno publicado antes da mudança de estação\n- Um bilhete em menos de um minuto\n- Atrasos visíveis num minuto",
    ],
    phase: "build",
    note: [
      "Winter timetable checked and ready. Next: live delays, then refunds.",
      "Horário de inverno conferido e pronto. A seguir: atrasos em direto, depois devoluções.",
    ],
    at: [-1030, -520],
    size: 300,
    started: 74,
    tags: ["client", "booking"],
  },
  bakery: {
    name: "Nettlebrook Bakery",
    summary: [
      "Order bread online, pick it up in a fifteen-minute slot.",
      "Pão encomendado online, levantado num intervalo de quinze minutos.",
    ],
    context: [
      "Ida Nettle bakes from four in the morning and sells out by noon. The site has to stop taking orders when the oven is full, not when the shelf is empty.",
      "A Ida Nettle coze a partir das quatro da manhã e esgota ao meio-dia. O site tem de parar de aceitar encomendas quando o forno está cheio, não quando a prateleira está vazia.",
    ],
    goals: [
      "- Open to the whole town this month\n- No order lost, ever\n- Labels printed from the order list",
      "- Abrir a toda a vila este mês\n- Nenhuma encomenda perdida\n- Etiquetas impressas a partir da lista",
    ],
    phase: "launch",
    note: [
      "Open to ten regulars. Next: the oven limit, then the whole town.",
      "Aberto a dez clientes habituais. A seguir: o limite do forno, depois a vila toda.",
    ],
    at: [-620, -480],
    size: 240,
    started: 58,
    tags: ["client", "booking"],
  },
  museum: {
    name: "Marrowby Museum",
    summary: [
      "An audio guide for twelve rooms that works with no signal.",
      "Um audioguia para doze salas que funciona sem rede.",
    ],
    context: [
      "A small town museum with thick stone walls: no signal past the entrance. Visitors use their own phone. Half of them are over sixty.",
      "Um pequeno museu com paredes de pedra: não há rede depois da entrada. Os visitantes usam o próprio telemóvel. Metade tem mais de sessenta anos.",
    ],
    goals: [
      "- All twelve rooms recorded\n- Large text and descriptions of every exhibit\n- Nothing to install",
      "- As doze salas gravadas\n- Texto grande e descrição de cada peça\n- Nada para instalar",
    ],
    phase: "review",
    note: [
      "Ten rooms recorded, two to go. Next: choose the voice.",
      "Dez salas gravadas, faltam duas. A seguir: escolher a voz.",
    ],
    at: [-250, -520],
    size: 280,
    started: 91,
    tags: ["client", "accessibility"],
  },
  press: {
    name: "Quillfern Press",
    summary: [
      "Catalog, shop and newsletter for a small publisher.",
      "Catálogo, loja e newsletter de uma pequena editora.",
    ],
    context: [
      "Forty books in print, four new ones a year. Tobias Quill writes everything himself and likes short sentences.",
      "Quarenta livros em catálogo, quatro novos por ano. O Tobias Quill escreve tudo e gosta de frases curtas.",
    ],
    goals: [
      "- Spring catalog out on time\n- One newsletter a month\n- No dead links",
      "- Catálogo de primavera a tempo\n- Uma newsletter por mês\n- Nenhuma ligação partida",
    ],
    phase: "maintain",
    note: [
      "Running by itself. Next: the spring catalog.",
      "Corre sozinho. A seguir: o catálogo de primavera.",
    ],
    at: [-960, 20],
    size: 220,
    started: 160,
    tags: ["client", "words"],
  },
  observatory: {
    name: "Ostrel Observatory",
    summary: [
      "Night visits and a sky map for a hilltop observatory.",
      "Visitas noturnas e um mapa do céu para um observatório.",
    ],
    context: [
      "They found the studio through the ferry site and want the same calm booking flow, plus a map of what is visible tonight.",
      "Chegaram ao estúdio pelo site dos ferries e querem a mesma compra tranquila, com um mapa do que se vê esta noite.",
    ],
    goals: [
      "- Proposal accepted\n- Reuse the booking core of the ferry site",
      "- Proposta aceite\n- Reutilizar a base de reservas do site dos ferries",
    ],
    phase: "proposal",
    note: [
      "Research done, hours estimated. Next: send the proposal today.",
      "Pesquisa feita, horas estimadas. A seguir: enviar a proposta hoje.",
    ],
    at: [-590, 10],
    size: 220,
    started: 12,
    tags: ["client", "booking"],
  },
  timer: {
    name: "Tandem Timer",
    summary: [
      "A focus timer for two people who work apart.",
      "Um temporizador de foco para duas pessoas à distância.",
    ],
    context: [
      "The studio's own product. Two people share one clock: when one pauses, both pause. 214 pairs in the test group.",
      "Um produto do estúdio. Duas pessoas partilham um relógio: quando uma faz pausa, param as duas. 214 pares no grupo de teste.",
    ],
    goals: [
      "- Both clocks within 200 ms of each other\n- Paid plan by the end of the quarter",
      "- Os dois relógios a menos de 200 ms um do outro\n- Plano pago até ao fim do trimestre",
    ],
    phase: "build",
    note: [
      "The clocks agree. Next: pausing together, then the paid plan.",
      "Os relógios estão certos. A seguir: a pausa a dois, depois o plano pago.",
    ],
    at: [280, -520],
    size: 270,
    started: 47,
    tags: ["product"],
  },
  sprig: {
    name: "Sprig Diary",
    summary: [
      "A plant diary that reminds you before the leaves do.",
      "Um diário de plantas que avisa antes das folhas.",
    ],
    context: [
      "Still a question, not a product: do people want reminders, or do they want to know why the last plant died?",
      "Ainda é uma pergunta, não um produto: as pessoas querem avisos, ou querem saber porque morreu a última planta?",
    ],
    goals: [
      "- Talk to five gardeners\n- Decide by the end of the month",
      "- Falar com cinco pessoas que cuidam de plantas\n- Decidir até ao fim do mês",
    ],
    phase: "discovery",
    note: [
      "Three conversations out of five. Next: decide whether to build it.",
      "Três conversas em cinco. A seguir: decidir se vale a pena construir.",
    ],
    at: [660, -470],
    size: 200,
    started: 20,
    tags: ["product"],
  },
  fleet: {
    name: "Night Shift",
    summary: [
      "The agents that work while the studio sleeps, and their rules.",
      "Os agentes que trabalham enquanto o estúdio dorme, e as suas regras.",
    ],
    context: [
      "Five agents, one mandate each. They read and write tasks here; they ask before anything that costs money, reaches a client or cannot be undone.",
      "Cinco agentes, um mandato cada. Leem e escrevem tarefas aqui; perguntam antes de tudo o que custe dinheiro, chegue a um cliente ou não se possa desfazer.",
    ],
    goals: [
      "- Under €80 a month\n- No surprise in the morning\n- Every question answered from the phone",
      "- Menos de 80 € por mês\n- Nenhuma surpresa de manhã\n- Todas as perguntas respondidas no telemóvel",
    ],
    phase: "maintain",
    note: [
      "Five agents, five new keys. Next: retry once, then ask.",
      "Cinco agentes, cinco chaves novas. A seguir: repetir uma vez e depois perguntar.",
    ],
    at: [280, 40],
    size: 260,
    started: 200,
    tags: ["studio", "agents"],
  },
  ledger: {
    name: "Studio Ledger",
    summary: ["Invoices, tax and backups.", "Faturas, impostos e cópias de segurança."],
    context: [
      "The boring part, kept boring on purpose. Bank lines are matched every night; anything odd becomes a task.",
      "A parte aborrecida, assim de propósito. Os movimentos do banco são conferidos todas as noites; o que for estranho vira tarefa.",
    ],
    goals: [
      "- Returns filed a week early\n- Every payment matched",
      "- Declarações entregues com uma semana de folga\n- Todos os pagamentos conferidos",
    ],
    phase: "maintain",
    note: [
      "Books closed for last month. Next: the VAT return.",
      "Contas do mês passado fechadas. A seguir: a declaração do IVA.",
    ],
    at: [660, 30],
    size: 200,
    started: 190,
    tags: ["studio"],
  },
  site: {
    name: "Studio Site",
    summary: [
      "The studio's own page and case studies.",
      "A página do estúdio e os casos de estudo.",
    ],
    context: [
      "One long page and three case studies. The ferry story is the one people mention.",
      "Uma página longa e três casos de estudo. A história dos ferries é a mais referida.",
    ],
    goals: [
      "- Ferry case study published\n- Loads in under a second",
      "- Caso dos ferries publicado\n- Abre em menos de um segundo",
    ],
    phase: "review",
    note: [
      "Two case studies are live. Next: the ferry story.",
      "Dois casos publicados. A seguir: a história dos ferries.",
    ],
    at: [620, 300],
    size: 210,
    started: 33,
    tags: ["studio", "words"],
  },
} as const satisfies Record<string, ProjectSeed>;
export type ProjectKey = keyof typeof PROJECTS;
export const PROJECT_KEYS = Object.keys(PROJECTS) as ProjectKey[];

export const projectRows = ({ t, ago }: SeedContext): Row[] =>
  PROJECT_KEYS.map((key, index) => {
    const seed: ProjectSeed = PROJECTS[key];
    return seedRow("projects", {
      id: projectId(key),
      slug: key === "fleet" ? "night-shift" : seed.name.toLowerCase().replace(/\s+/g, "-"),
      name: seed.name,
      summary: t(...seed.summary),
      context_md: t(...seed.context),
      goals_md: t(...seed.goals),
      status: seed.status ?? "active",
      position_x: seed.at[0],
      position_y: seed.at[1],
      node_size: seed.size,
      cover_path: `covers/${key}.svg`,
      cover_thumb_path: `covers/${key}.svg`,
      cover_opacity: 0.5,
      phase: seed.phase,
      phase_note: t(...seed.note),
      phase_updated_at: ago((3 + index * 4) * DAY),
      phase_updated_by: index % 3 === 1 ? "agent:juniper" : "owner",
      created_at: ago(seed.started * DAY),
      updated_at: ago((index * 5 + 1) * HOUR),
    });
  });

export function phaseHistoryRows({ t, ago }: SeedContext): Row[] {
  const steps: [ProjectKey, string, string, number, string, [string, string] | null][] = [
    ["ferries", "proposal", "build", 41, "owner", ["Contract signed.", "Contrato assinado."]],
    [
      "bakery",
      "review",
      "launch",
      7,
      "agent:juniper",
      ["All checks green for five days.", "Todas as verificações sem falhas há cinco dias."],
    ],
    ["bakery", "build", "review", 21, "owner", null],
    [
      "museum",
      "build",
      "review",
      11,
      "owner",
      ["Ten of the twelve rooms recorded.", "Dez das doze salas gravadas."],
    ],
    ["observatory", "discovery", "proposal", 5, "owner", null],
    ["timer", "proposal", "build", 23, "owner", null],
    ["site", "build", "review", 9, "agent:juniper", null],
  ];
  return steps.map(([project, from, to, days, actor, note], index) =>
    seedRow("project_phase_history", {
      id: index + 1,
      project_id: projectId(project),
      from_phase: from,
      to_phase: to,
      note: note === null ? null : t(...note),
      actor,
      changed_at: ago(days * DAY),
    }),
  );
}

/* ---------------------------------------- canvas ---------------------------------------- */

const TAGS = {
  client: ["client", "Clients", "cliente", "Clientes", "teal", -1190, -170],
  booking: ["booking", "Booking", "reservas", "Reservas", "orange", -740, -150],
  accessibility: [
    "accessibility",
    "Accessibility",
    "acessibilidade",
    "Acessibilidade",
    "muted",
    -130,
    -170,
  ],
  words: ["words", "Words", "textos", "Textos", "muted", -1180, 120],
  product: ["product", "Products", "produto", "Produtos", "orange", 560, -190],
  studio: ["studio", "Studio", "estudio", "Estúdio", "muted", 900, 250],
  agents: ["agents", "Agents", "agentes", "Agentes", "teal", 400, 370],
} as const;
type TagKey = keyof typeof TAGS;

const tagId = (key: TagKey): string => seedId(`tag:${key}`);

export const tagRows = ({ locale, ago }: SeedContext): Row[] =>
  (Object.keys(TAGS) as TagKey[]).map((key) => {
    const [slugEn, en, slugPt, pt, colour, x, y] = TAGS[key];
    return seedRow("tags", {
      id: tagId(key),
      slug: locale === "pt" ? slugPt : slugEn,
      name: locale === "pt" ? pt : en,
      colour,
      position: { x, y },
      created_at: ago(180 * DAY),
    });
  });

export const projectTagRows = ({ ago }: SeedContext): Row[] =>
  PROJECT_KEYS.flatMap((key) =>
    PROJECTS[key].tags.map((tag) =>
      seedRow("project_tags", {
        project_id: projectId(key),
        tag_id: tagId(tag),
        created_at: ago(30 * DAY),
      }),
    ),
  );

type BoardSeed = {
  readonly title: readonly [en: string, pt: string];
  readonly slug: readonly [en: string, pt: string];
  readonly colour: string;
  readonly at: readonly [x: number, y: number];
  readonly members: readonly ProjectKey[];
};
const BOARDS: Readonly<Record<string, BoardSeed>> = {
  week: {
    title: ["This week", "Esta semana"],
    slug: ["this-week", "esta-semana"],
    colour: "terracotta",
    at: [-440, -820],
    members: ["ferries", "bakery", "museum", "timer"],
  },
  bookings: {
    title: ["One booking core", "Uma só base de reservas"],
    slug: ["booking-core", "base-de-reservas"],
    colour: "teal",
    at: [-250, 60],
    members: ["ferries", "bakery", "observatory"],
  },
};

export const boardRows = ({ t, ago }: SeedContext): Row[] =>
  Object.entries(BOARDS).map(([key, board]) =>
    seedRow("boards", {
      id: seedId(`board:${key}`),
      title: t(...board.title),
      slug: t(...board.slug),
      colour: board.colour,
      position: { x: board.at[0], y: board.at[1] },
      image_path: `boards/${key}.svg`,
      image_thumb_path: `boards/${key}.svg`,
      image_opacity: 0.45,
      created_at: ago(26 * DAY),
      updated_at: ago(6 * HOUR),
    }),
  );

export const boardProjectRows = ({ ago }: SeedContext): Row[] =>
  Object.entries(BOARDS).flatMap(([key, board]) =>
    board.members.map((project) =>
      seedRow("board_projects", {
        board_id: seedId(`board:${key}`),
        project_id: projectId(project),
        created_at: ago(20 * DAY),
      }),
    ),
  );

export function regionRows({ t, ago }: SeedContext): Row[] {
  const regions: [string, string, string, string, number, number, number, number, number][] = [
    ["clients", "Client work", "Trabalho de clientes", "teal", -1090, -600, 1190, 900, 0.1],
    ["products", "Our own products", "Produtos próprios", "orange", 210, -600, 720, 480, 0.1],
    ["studio", "Keeping the lights on", "A casa em ordem", "muted", 210, -40, 720, 600, 0.12],
  ];
  return regions.map(([key, en, pt, colour, x, y, width, height, opacity], index) =>
    seedRow("regions", {
      id: seedId(`region:${key}`),
      title: t(en, pt),
      colour,
      opacity,
      x,
      y,
      width,
      height,
      z_index: index,
      created_at: ago(120 * DAY),
      updated_at: ago(40 * DAY),
    }),
  );
}

export function edgeRows({ t, ago }: SeedContext): Row[] {
  const edges: [ProjectKey, ProjectKey, string, string | null, string | null, Json][] = [
    [
      "observatory",
      "ferries",
      "depends_on",
      "reuses the booking core",
      "reutiliza a base de reservas",
      {},
    ],
    ["bakery", "ferries", "relates_to", null, null, {}],
    ["timer", "sprig", "blocks", "one launch at a time", "um lançamento de cada vez", {}],
    [
      "fleet",
      "ferries",
      "relates_to",
      "builds at night",
      "constrói de noite",
      { colour: "teal", width: 2 },
    ],
    ["fleet", "timer", "relates_to", null, null, { colour: "teal", width: 2 }],
    ["fleet", "ledger", "relates_to", null, null, {}],
    ["site", "ferries", "depends_on", "case study", "caso de estudo", {}],
  ];
  return edges.map(([source, target, kind, en, pt, style]) =>
    seedRow("project_edges", {
      id: seedId(`edge:${source}:${target}`),
      source_id: projectId(source),
      target_id: projectId(target),
      kind,
      label: en === null || pt === null ? null : t(en, pt),
      style,
      created_at: ago(28 * DAY),
      updated_at: ago(28 * DAY),
    }),
  );
}
