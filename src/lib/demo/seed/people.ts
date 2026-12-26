/** Contacts, conversations and the calendar. Everybody here is invented; so are the numbers. */
import type { Row } from "../store/types";
import { DAY, HOUR, seedId, seedRow, type SeedContext } from "./context";
import { accountId } from "./mailboxes";
import { projectId, type ProjectKey } from "./studio";
import { taskId, type TaskKey } from "./work";

type Text = readonly [en: string, pt: string];

/* ---------------------------------------- organizations and people ---------------------------------------- */

const ORGANIZATIONS = {
  ferries: [
    "Fennimoor Ferries",
    "client",
    "ferries.example.com",
    [
      "Two boats, one office, no holidays in summer.",
      "Dois barcos, um escritório, sem férias no verão.",
    ],
  ],
  bakery: ["Nettlebrook Bakery", "client", "bakery.example.com", null],
  museum: [
    "Marrowby Museum",
    "public_body",
    "museum.example.com",
    [
      "Run by the town. Invoices need a purchase number.",
      "Da câmara municipal. As faturas precisam de número de compromisso.",
    ],
  ],
  press: ["Quillfern Press", "client", "press.example.com", null],
  observatory: ["Ostrel Observatory", "client", "observatory.example.com", null],
  printer: [
    "Dunlin Print Room",
    "supplier",
    "print.example.com",
    ["Prints the QR signs. Three days' notice.", "Imprime as placas QR. Avisar com três dias."],
  ],
} as const satisfies Record<string, readonly [string, string, string, Text | null]>;
type OrganizationKey = keyof typeof ORGANIZATIONS;
const organizationId = (key: OrganizationKey): string => seedId(`organization:${key}`);

export const organizationRows = ({ t, ago }: SeedContext): Row[] =>
  (Object.keys(ORGANIZATIONS) as OrganizationKey[]).map((key, index) => {
    const [name, kind, domain, notes] = ORGANIZATIONS[key];
    return seedRow("organizations", {
      id: organizationId(key),
      name,
      kind,
      website: `https://${domain}`,
      notes_md: notes === null ? null : t(...(notes as Text)),
      created_at: ago((150 - index * 20) * DAY),
      updated_at: ago((index + 1) * DAY),
    });
  });

export const organizationDomainRows = ({ ago }: SeedContext): Row[] =>
  (Object.keys(ORGANIZATIONS) as OrganizationKey[]).map((key) =>
    seedRow("organization_domains", {
      domain: ORGANIZATIONS[key][2],
      organization_id: organizationId(key),
      created_at: ago(20 * DAY),
    }),
  );

type ContactSeed = {
  readonly name: string;
  readonly organization: OrganizationKey | null;
  readonly job: Text | null;
  readonly email: string;
  readonly notes?: Text;
  readonly tags?: readonly Text[];
  readonly by?: "atlas";
};

/** No phone numbers: an invented one may be somebody's. */
const CONTACTS = {
  maud: {
    name: "Maud Ellery",
    organization: "ferries",
    job: ["Office manager", "Responsável do escritório"],
    email: "maud@ferries.example.com",
    tags: [
      ["decides", "decide"],
      ["mornings", "manhãs"],
    ],
    notes: [
      "Answers fast before ten. Prefers a call to an email.",
      "Responde depressa antes das dez. Prefere uma chamada a um email.",
    ],
  },
  corin: {
    name: "Corin Vale",
    organization: "ferries",
    job: ["Skipper", "Mestre do barco"],
    email: "corin@ferries.example.com",
  },
  ida: {
    name: "Ida Nettle",
    organization: "bakery",
    job: ["Owner and baker", "Dona e padeira"],
    email: "ida@bakery.example.com",
    tags: [["mornings", "manhãs"]],
    notes: [
      "Up at three. Never call after two in the afternoon.",
      "Acorda às três. Nunca ligar depois das duas da tarde.",
    ],
  },
  edmund: {
    name: "Edmund Marl",
    organization: "museum",
    job: ["Curator", "Conservador"],
    email: "edmund@museum.example.com",
  },
  lisbet: {
    name: "Lisbet Oake",
    organization: "museum",
    job: ["Visitor services", "Serviço de visitantes"],
    email: "lisbet@museum.example.com",
  },
  tobias: {
    name: "Tobias Quill",
    organization: "press",
    job: ["Publisher", "Editor"],
    email: "tobias@press.example.com",
    notes: ["Short sentences. No exclamation marks.", "Frases curtas. Sem pontos de exclamação."],
  },
  selma: {
    name: "Selma Ostrander",
    organization: "observatory",
    job: ["Director", "Diretora"],
    email: "selma@observatory.example.com",
  },
  perrin: {
    name: "Perrin Dunlin",
    organization: "printer",
    job: ["Printer", "Impressor"],
    email: "perrin@print.example.com",
  },
  oona: {
    name: "Oona Fairweather",
    organization: null,
    job: ["Gardener, ninety pots", "Jardineira, noventa vasos"],
    email: "oona@example.com",
    by: "atlas",
  },
  noor: {
    name: "Noor Halloway",
    organization: null,
    job: ["Illustrator", "Ilustradora"],
    email: "noor@example.com",
  },
} as const satisfies Record<string, ContactSeed>;
type ContactKey = keyof typeof CONTACTS;
const CONTACT_KEYS = Object.keys(CONTACTS) as ContactKey[];
export const contactId = (key: ContactKey): string => seedId(`contact:${key}`);

export const contactRows = ({ t, ago }: SeedContext): Row[] =>
  CONTACT_KEYS.map((key, index) => {
    const seed: ContactSeed = CONTACTS[key];
    return seedRow("contacts", {
      id: contactId(key),
      name: seed.name,
      organization_id: seed.organization === null ? null : organizationId(seed.organization),
      job_title: seed.job === null ? null : t(...seed.job),
      notes_md: seed.notes === undefined ? null : t(...seed.notes),
      tags: (seed.tags ?? []).map((tag) => t(...tag)),
      created_by: seed.by ?? "owner",
      created_at: ago((140 - index * 12) * DAY),
      updated_at: ago((index + 2) * DAY),
    });
  });

export const contactEmailRows = ({ ago }: SeedContext): Row[] =>
  CONTACT_KEYS.map((key) =>
    seedRow("contact_emails", {
      email: CONTACTS[key].email,
      contact_id: contactId(key),
      is_primary: true,
      created_at: ago(20 * DAY),
    }),
  );

export function projectContactRows({ t, ago }: SeedContext): Row[] {
  const client = t("client", "cliente");
  const links: [ProjectKey, ContactKey, string, boolean][] = [
    ["ferries", "maud", client, true],
    ["ferries", "corin", t("technician", "técnico"), false],
    ["ferries", "perrin", t("supplier", "fornecedor"), false],
    ["bakery", "ida", client, true],
    ["museum", "edmund", t("decides", "decisor"), true],
    ["museum", "lisbet", client, false],
    ["press", "tobias", client, true],
    ["observatory", "selma", t("decides", "decisor"), true],
    ["sprig", "oona", t("interview", "entrevista"), true],
    ["timer", "noor", t("partner", "parceiro"), true],
    ["site", "noor", t("partner", "parceiro"), true],
  ];
  return links.map(([project, contact, role, primary]) =>
    seedRow("project_contacts", {
      project_id: projectId(project),
      contact_id: contactId(contact),
      role,
      is_primary: primary,
      created_at: ago(25 * DAY),
    }),
  );
}

/* ---------------------------------------- conversations ---------------------------------------- */

type InteractionSeed = {
  readonly key: string;
  readonly kind: "call" | "meeting" | "email" | "message" | "visit";
  readonly direction?: "in" | "out";
  readonly with: readonly ContactKey[];
  readonly project: ProjectKey;
  readonly ago: number;
  readonly minutes?: number;
  readonly outcome?: string;
  readonly subject: Text;
  readonly summary?: Text;
  readonly auto?: Text;
  readonly next?: Text;
  /** Days from today. */
  readonly due?: number;
  readonly by?: "atlas";
  readonly task?: TaskKey;
  readonly transcript?: Text;
  readonly mail?: { readonly uid: number; readonly id: string };
};

const INTERACTIONS: readonly InteractionSeed[] = [
  {
    key: "maud-mail",
    kind: "email",
    direction: "in",
    with: ["maud"],
    project: "ferries",
    ago: 36,
    subject: ["Winter timetable: ready when you are", "Horário de inverno: quando quiseres"],
    mail: { uid: 115, id: "timetable-ok@example.com" },
  },
  {
    key: "maud-pier",
    kind: "visit",
    with: ["maud", "corin"],
    project: "ferries",
    ago: 9 * DAY,
    minutes: 80,
    subject: ["An hour on the north pier", "Uma hora no cais norte"],
    summary: [
      "Nobody reads the timetable from the top. They look for the next boat, then for the last one back.",
      "Ninguém lê o horário a partir de cima. Procuram o próximo barco e depois o último para voltar.",
    ],
  },
  {
    key: "maud-kickoff",
    kind: "meeting",
    with: ["maud"],
    project: "ferries",
    ago: 41 * DAY,
    minutes: 55,
    subject: ["Contract and first dates", "Contrato e primeiras datas"],
    summary: [
      "Signed. Tickets first, then delays, then refunds. No app: the site is enough.",
      "Assinado. Primeiro os bilhetes, depois os atrasos, depois as devoluções. Sem aplicação: o site chega.",
    ],
  },
  {
    key: "maud-call",
    kind: "call",
    direction: "in",
    with: ["maud"],
    project: "ferries",
    ago: 2 * DAY,
    minutes: 14,
    outcome: "connected",
    subject: ["Winter timetable and the printed signs", "Horário de inverno e as placas impressas"],
    auto: [
      "Maud wants the winter timetable online before the weekend; the printed one reaches the piers on Friday. She asked whether a canceled sailing can be refunded without a form. Agreed: yes, in full.",
      "A Maud quer o horário de inverno publicado antes do fim de semana; o impresso chega aos cais na sexta. Perguntou se uma viagem cancelada pode ser devolvida sem formulário. Ficou combinado: sim, por inteiro.",
    ],
    next: ["Publish the winter timetable", "Publicar o horário de inverno"],
    due: 0,
    task: "deploy",
    transcript: [
      "Maud: The printer says Friday for the piers.\nRobin: Then the site should not be later than Friday.\nMaud: Before the weekend, please. And the canceled ones, do people have to fill in a form?\nRobin: No. If we cancel, we refund. In full, the same day.\nMaud: Good. That is fewer calls for me.",
      "Maud: A gráfica diz sexta-feira para os cais.\nRobin: Então o site não deve ir depois de sexta.\nMaud: Antes do fim de semana, por favor. E as canceladas, as pessoas têm de preencher um formulário?\nRobin: Não. Se cancelamos, devolvemos. Por inteiro, no mesmo dia.\nMaud: Ótimo. São menos telefonemas para mim.",
    ],
  },
  {
    key: "ida-mail",
    kind: "email",
    direction: "in",
    with: ["ida"],
    project: "bakery",
    ago: 5 * HOUR,
    subject: [
      "Order 1187 never came out of the printer",
      "A encomenda 1187 não saiu da impressora",
    ],
    next: ["Answer today", "Responder hoje"],
    due: 0,
    task: "missingOrder",
    mail: { uid: 112, id: "order-1187@bakery.example.com" },
  },
  {
    key: "ida-visit",
    kind: "visit",
    with: ["ida"],
    project: "bakery",
    ago: 3 * DAY,
    minutes: 45,
    subject: ["A morning in the bakery", "Uma manhã na padaria"],
    summary: [
      "The oven holds 48 loaves, not 60. The tablet stands next to the flour, so the buttons must be large.",
      "No forno cabem 48 pães, não 60. O tablet fica ao lado da farinha, por isso os botões têm de ser grandes.",
    ],
    next: ["Try a pickup in the shop", "Experimentar um levantamento na loja"],
    due: 1,
    task: "pickup",
  },
  {
    key: "selma-meeting",
    kind: "meeting",
    with: ["selma"],
    project: "observatory",
    ago: 5 * DAY,
    minutes: 50,
    subject: ["First meeting", "Primeira reunião"],
    summary: [
      "Forty visitors a night. One night in three is lost to clouds, and today every refund is a phone call.",
      "Quarenta visitantes por noite. Uma noite em cada três perde-se com as nuvens, e hoje cada devolução é um telefonema.",
    ],
    next: ["Send the proposal", "Enviar a proposta"],
    due: 0,
    task: "proposal",
  },
  {
    key: "edmund-call",
    kind: "call",
    direction: "out",
    with: ["edmund", "lisbet"],
    project: "museum",
    ago: 4 * DAY,
    minutes: 22,
    outcome: "connected",
    subject: ["The last two rooms", "As duas últimas salas"],
    summary: [
      "The clock room is ready to record. The map room waits for a new sign. Lisbet will find ten visitors to try the voices.",
      "A sala dos relógios está pronta para gravar. A sala dos mapas espera uma placa nova. A Lisbet vai encontrar dez visitantes para experimentar as vozes.",
    ],
    next: ["Listen to all twelve recordings", "Ouvir as doze gravações"],
    due: -1,
    task: "recordings",
  },
  {
    key: "tobias-message",
    kind: "message",
    direction: "in",
    with: ["tobias"],
    project: "press",
    ago: DAY + 3 * HOUR,
    subject: ["The lighthouse essay sold out", "O ensaio sobre faróis esgotou"],
    summary: ["He is thinking of 600 more copies.", "Está a pensar em mais 600 exemplares."],
    next: ["Call him about the reprint", "Ligar-lhe por causa da reimpressão"],
    due: 0,
    task: "reprint",
    by: "atlas",
  },
  {
    key: "oona-call",
    kind: "call",
    direction: "out",
    with: ["oona"],
    project: "sprig",
    ago: 2 * DAY + 5 * HOUR,
    minutes: 31,
    outcome: "connected",
    subject: ["Interview about ninety pots", "Entrevista sobre noventa vasos"],
    summary: [
      "She does not forget to water. She waters too much, out of worry.",
      "Não se esquece de regar. Rega a mais, por preocupação.",
    ],
    by: "atlas",
  },
  {
    key: "corin-call",
    kind: "call",
    direction: "out",
    with: ["corin"],
    project: "ferries",
    ago: 6 * DAY,
    outcome: "no_answer",
    subject: ["The name of the second boat", "O nome do segundo barco"],
  },
];

const interactionId = (key: string): string => seedId(`interaction:${key}`);

export const interactionRows = ({ t, ago, date }: SeedContext): Row[] =>
  INTERACTIONS.map((seed) =>
    seedRow("interactions", {
      id: interactionId(seed.key),
      kind: seed.kind,
      direction: seed.direction ?? null,
      occurred_at: ago(seed.ago),
      duration_min: seed.minutes ?? null,
      outcome: seed.outcome ?? null,
      subject: t(...seed.subject),
      summary_md: seed.summary === undefined ? null : t(...seed.summary),
      ai_summary_md: seed.auto === undefined ? null : t(...seed.auto),
      next_step: seed.next === undefined ? null : t(...seed.next),
      next_step_due: seed.due === undefined ? null : date(seed.due),
      follow_up_task_id: seed.task === undefined ? null : taskId(seed.task),
      project_id: projectId(seed.project),
      source:
        seed.transcript !== undefined ? "transcript" : seed.mail !== undefined ? "mail" : "text",
      ...(seed.mail === undefined
        ? {}
        : {
            mail_account_id: accountId("clients"),
            mail_message_id: `<${seed.mail.id}>`,
            mail_mailbox: "INBOX",
            mail_uid: seed.mail.uid,
            mail_from: CONTACTS[seed.with[0] as ContactKey].email,
          }),
      created_by: seed.by ?? "owner",
      created_at: ago(seed.ago),
      updated_at: ago(seed.ago),
    }),
  );

export const interactionContactRows = (): Row[] =>
  INTERACTIONS.flatMap((seed) =>
    seed.with.map((contact) =>
      seedRow("interaction_contacts", {
        interaction_id: interactionId(seed.key),
        contact_id: contactId(contact),
      }),
    ),
  );

export const transcriptRows = ({ t, ago }: SeedContext): Row[] =>
  INTERACTIONS.flatMap((seed) =>
    seed.transcript === undefined
      ? []
      : [
          seedRow("interaction_transcripts", {
            interaction_id: interactionId(seed.key),
            body_md: t(...seed.transcript),
            created_at: ago(seed.ago),
          }),
        ],
  );

/* ---------------------------------------- calendar ---------------------------------------- */

type EventSeed = {
  readonly day: number;
  readonly from: string;
  readonly to: string;
  readonly allDay?: boolean;
  readonly title: Text;
  readonly place?: Text;
  readonly text?: Text;
  readonly project?: ProjectKey;
  readonly task?: TaskKey;
  readonly with?: readonly ContactKey[];
  readonly by?: "atlas";
};

const EVENTS: readonly EventSeed[] = [
  {
    day: 0,
    from: "09:30",
    to: "10:00",
    title: ["Morning round with Atlas", "Ronda da manhã com o Atlas"],
    by: "atlas",
    project: "fleet",
  },
  {
    day: 0,
    from: "11:00",
    to: "11:45",
    title: ["Call: Maud, winter timetable", "Chamada: Maud, horário de inverno"],
    project: "ferries",
    task: "deploy",
    with: ["maud"],
    place: ["Phone", "Telefone"],
  },
  {
    day: 0,
    from: "15:00",
    to: "15:30",
    title: ["Call Tobias about the reprint", "Ligar ao Tobias por causa da reimpressão"],
    project: "press",
    task: "reprint",
    with: ["tobias"],
  },
  {
    day: 0,
    from: "17:00",
    to: "18:00",
    title: ["Finish the observatory proposal", "Acabar a proposta do observatório"],
    project: "observatory",
    task: "proposal",
  },
  {
    day: 1,
    from: "07:30",
    to: "09:00",
    title: ["Pickup test in the bakery", "Teste de levantamento na padaria"],
    project: "bakery",
    task: "pickup",
    with: ["ida"],
    place: ["Nettlebrook Bakery", "Padaria Nettlebrook"],
    text: [
      "Bring the label printer and the spare cable.",
      "Levar a impressora de etiquetas e o cabo de reserva.",
    ],
  },
  {
    day: 1,
    from: "14:00",
    to: "15:00",
    title: ["Museum: listen to the last two rooms", "Museu: ouvir as duas últimas salas"],
    project: "museum",
    task: "recordings",
    with: ["edmund", "lisbet"],
    place: ["Clock room", "Sala dos relógios"],
  },
  {
    day: 2,
    from: "10:00",
    to: "10:45",
    title: ["Proposal with Selma", "Proposta com a Selma"],
    project: "observatory",
    with: ["selma"],
    place: ["Video call", "Videochamada"],
  },
  {
    day: 3,
    from: "09:00",
    to: "12:30",
    title: ["Walk the pier, scan the signs", "Percorrer o cais, ler as placas"],
    project: "ferries",
    task: "pier",
    with: ["corin"],
    place: ["North pier", "Cais norte"],
  },
  { day: 4, from: "00:00", to: "00:00", allDay: true, title: ["No calls day", "Dia sem chamadas"] },
  {
    day: 5,
    from: "16:00",
    to: "17:00",
    title: ["VAT return", "Declaração do IVA"],
    project: "ledger",
    task: "vat",
  },
  {
    day: 7,
    from: "11:00",
    to: "12:00",
    title: ["Noor: portraits and empty screens", "Noor: retratos e ecrãs vazios"],
    project: "timer",
    with: ["noor"],
    place: ["Studio", "Estúdio"],
  },
  {
    day: 9,
    from: "18:30",
    to: "20:00",
    title: ["Night visit at the observatory", "Visita noturna ao observatório"],
    project: "observatory",
    with: ["selma"],
    text: ["If the sky is clear.", "Se o céu estiver limpo."],
  },
  {
    day: 12,
    from: "08:00",
    to: "10:00",
    title: ["Bakery opening day", "Dia de abertura da padaria"],
    project: "bakery",
    with: ["ida"],
  },
  {
    day: 2,
    from: "15:30",
    to: "16:00",
    title: ["Listen to the calm voice", "Ouvir a voz calma"],
    project: "museum",
    task: "voice",
  },
  {
    day: 4,
    from: "11:00",
    to: "12:00",
    title: ["Read the ferry case study", "Ler o caso dos ferries"],
    project: "site",
    task: "caseStudy",
  },
  {
    day: 6,
    from: "09:30",
    to: "10:30",
    title: ["Timer: price of a year", "Temporizador: preço de um ano"],
    project: "timer",
    task: "plan",
  },
  {
    day: 6,
    from: "15:00",
    to: "15:45",
    title: ["Call: fourth gardener", "Chamada: quarta jardineira"],
    project: "sprig",
    task: "gardeners",
    with: ["oona"],
  },
  {
    day: -1,
    from: "14:00",
    to: "15:30",
    title: ["Two empty screens with Noor", "Dois ecrãs vazios com a Noor"],
    project: "timer",
    task: "empty",
    with: ["noor"],
  },
  {
    day: -2,
    from: "17:00",
    to: "17:45",
    title: ["Call with Oona, ninety pots", "Chamada com a Oona, noventa vasos"],
    project: "sprig",
    with: ["oona"],
  },
  {
    day: -3,
    from: "11:00",
    to: "11:30",
    title: ["Seat map review", "Revisão do mapa de lugares"],
    project: "ferries",
    task: "deck",
  },
  {
    day: -4,
    from: "10:00",
    to: "10:30",
    title: ["Call with Edmund and Lisbet", "Chamada com o Edmund e a Lisbet"],
    project: "museum",
    with: ["edmund", "lisbet"],
  },
  {
    day: -4,
    from: "16:00",
    to: "16:30",
    title: ["Newsletter goes out", "Sai a newsletter"],
    project: "press",
    task: "newsletter",
  },
  {
    day: -6,
    from: "09:00",
    to: "10:00",
    title: ["Plan the week", "Planear a semana"],
    project: "fleet",
  },
  {
    day: -1,
    from: "10:00",
    to: "10:30",
    title: ["Atlas: what happened overnight", "Atlas: o que aconteceu de noite"],
    by: "atlas",
    project: "fleet",
  },
  {
    day: -2,
    from: "09:15",
    to: "09:45",
    title: ["Call with Maud", "Chamada com a Maud"],
    project: "ferries",
    with: ["maud"],
  },
  {
    day: -3,
    from: "06:30",
    to: "08:00",
    title: ["A morning in the bakery", "Uma manhã na padaria"],
    project: "bakery",
    with: ["ida"],
    place: ["Nettlebrook Bakery", "Padaria Nettlebrook"],
  },
  {
    day: -5,
    from: "11:00",
    to: "12:00",
    title: ["First meeting with Selma", "Primeira reunião com a Selma"],
    project: "observatory",
    with: ["selma"],
  },
];

const eventId = (index: number): string => seedId(`event:${index}`);

export const calendarRows = (context: SeedContext, zone: string): Row[] =>
  EVENTS.map((seed, index) => {
    const { t, ago, at } = context;
    const starts = at(seed.day, seed.from);
    return seedRow("calendar_events", {
      id: eventId(index),
      uid: `demo-${index}@example.com`,
      title: t(...seed.title),
      description_md: seed.text === undefined ? null : t(...seed.text),
      location: seed.place === undefined ? null : t(...seed.place),
      starts_at: starts,
      // An all-day event ends at the first midnight of its last day.
      ends_at: seed.allDay === true ? starts : at(seed.day, seed.to),
      all_day: seed.allDay ?? false,
      timezone: zone,
      invite_status: "sent",
      invite_sent_at: ago(6 * DAY),
      project_id: seed.project === undefined ? null : projectId(seed.project),
      task_id: seed.task === undefined ? null : taskId(seed.task),
      created_by: seed.by ?? "owner",
      created_at: ago(6 * DAY),
      updated_at: ago(6 * DAY),
    });
  });

export const calendarContactRows = ({ ago }: SeedContext): Row[] =>
  EVENTS.flatMap((seed, index) =>
    (seed.with ?? []).map((contact) =>
      seedRow("calendar_event_contacts", {
        event_id: eventId(index),
        contact_id: contactId(contact),
        created_at: ago(6 * DAY),
      }),
    ),
  );
