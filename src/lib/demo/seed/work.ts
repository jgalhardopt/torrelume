/** Tasks in every state, the five questions that wait, and the trail behind them. */
import type { Json, Row } from "../store/types";
import { DAY, HOUR, seedId, seedRow, steady, type SeedContext } from "./context";
import { agentId, projectId, type AgentKey, type ProjectKey } from "./studio";

type Text = readonly [en: string, pt: string];
type Who = AgentKey | "me" | null;

type TaskSeed = {
  readonly project: ProjectKey | null;
  readonly title: Text;
  readonly status: string;
  readonly who: Who;
  readonly priority?: string;
  /** Minutes from now; negative is overdue. */
  readonly due?: number;
  /** Who wrote it down: the owner unless said otherwise. */
  readonly by?: "atlas" | AgentKey | "form";
  readonly parent?: string;
  readonly created: number;
  /** Minutes since it last changed; a finished task was finished then. */
  readonly touched: number;
  readonly blocker?: boolean;
  readonly archived?: boolean;
  readonly body?: Text;
  readonly result?: Text;
};

const TASKS = {
  /* ---- Fennimoor Ferries ---- */
  delays: {
    project: "ferries",
    title: ["Show live delays on the timetable", "Mostrar atrasos em direto no horário"],
    status: "in_progress",
    who: "fern",
    priority: "high",
    due: 2 * DAY,
    created: 6 * DAY,
    touched: 9,
    body: [
      "Passengers ring the office to ask whether the 07:40 is running. The timetable should answer.\n\n**Done when**\n- a delay over five minutes shows within one minute\n- the old time stays readable next to the new one\n- it still works when the feed is down",
      "Os passageiros ligam para o escritório a perguntar se o das 07:40 sai. O horário devia responder.\n\n**Está feito quando**\n- um atraso acima de cinco minutos aparece num minuto\n- a hora antiga continua legível ao lado da nova\n- continua a funcionar quando a fonte falha",
    ],
  },
  delaysFeed: {
    project: "ferries",
    title: ["Read the harbor feed every minute", "Ler a fonte do porto a cada minuto"],
    status: "done",
    who: "fern",
    parent: "delays",
    by: "fern",
    created: 5 * DAY,
    touched: 26 * HOUR,
    result: [
      "Reads every 60 s and keeps the last good answer for ten minutes. 14 tests.",
      "Lê a cada 60 s e guarda a última resposta válida durante dez minutos. 14 testes.",
    ],
  },
  delaysBanner: {
    project: "ferries",
    title: ["Show the new time next to the old one", "Mostrar a hora nova ao lado da antiga"],
    status: "in_progress",
    who: "fern",
    parent: "delays",
    by: "fern",
    created: 5 * DAY,
    touched: 9,
  },
  delaysReader: {
    project: "ferries",
    title: ["Say the delay out loud to screen readers", "Anunciar o atraso aos leitores de ecrã"],
    status: "todo",
    who: "fern",
    parent: "delays",
    by: "fern",
    created: 5 * DAY,
    touched: 5 * DAY,
  },
  deploy: {
    project: "ferries",
    title: ["Put the winter timetable online", "Publicar o horário de inverno"],
    status: "blocked",
    who: "fern",
    priority: "urgent",
    due: 5 * HOUR,
    blocker: true,
    created: 3 * DAY,
    touched: 42,
    body: [
      "Eleven stops, two boats, 312 sailings. Checked against the printed timetable: no difference.\n\nThe release takes about two minutes and can be undone in one.",
      "Onze paragens, dois barcos, 312 viagens. Comparado com o horário impresso: nenhuma diferença.\n\nA publicação demora cerca de dois minutos e desfaz-se num.",
    ],
  },
  refund: {
    project: "ferries",
    title: [
      "Refund a sailing canceled by weather in one step",
      "Devolver o dinheiro de uma viagem cancelada pelo tempo num só passo",
    ],
    status: "todo",
    who: "fern",
    priority: "high",
    due: 6 * DAY,
    created: 4 * DAY,
    touched: 3 * DAY,
  },
  pier: {
    project: "ferries",
    title: ["Walk the pier and scan every QR sign", "Percorrer o cais e ler todas as placas QR"],
    status: "todo",
    who: "me",
    priority: "medium",
    due: 3 * DAY,
    created: 8 * DAY,
    touched: 2 * DAY,
  },
  prices: {
    project: "ferries",
    title: [
      "Nightly check: every sailing has a price",
      "Verificação noturna: todas as viagens têm preço",
    ],
    status: "in_progress",
    who: "bramble",
    by: "atlas",
    created: 15 * DAY,
    touched: 7 * HOUR,
  },
  deck: {
    project: "ferries",
    title: ["Seat map for the car deck", "Mapa de lugares do convés dos carros"],
    status: "done",
    who: "fern",
    created: 16 * DAY,
    touched: 3 * DAY,
    result: [
      "Live on the test site. 38 spaces, two of them for wheelchairs next to the lift.",
      "Já no site de testes. 38 lugares, dois deles para cadeiras de rodas junto ao elevador.",
    ],
  },
  payments: {
    project: "ferries",
    title: ["Review the payment steps", "Rever os passos do pagamento"],
    status: "done",
    who: "juniper",
    by: "fern",
    created: 9 * DAY,
    touched: 5 * DAY,
    result: [
      "Two findings, both fixed: a double tap could pay twice, and the receipt showed the wrong pier.",
      "Dois problemas, ambos corrigidos: um toque duplo podia pagar duas vezes e o recibo mostrava o cais errado.",
    ],
  },

  /* ---- Nettlebrook Bakery ---- */
  missingOrder: {
    project: "bakery",
    title: [
      "Answer Ida about Saturday's missing order",
      "Responder à Ida sobre a encomenda de sábado que falta",
    ],
    status: "blocked",
    who: "wren",
    priority: "high",
    due: 3 * HOUR,
    blocker: true,
    by: "atlas",
    created: 5 * HOUR,
    touched: 74,
    body: [
      "Ida wrote at 08:12: order 1187 never printed. The order exists; the printer was offline for six minutes.\n\n**Draft**\n\n> Good morning Ida,\n>\n> Order 1187 was saved but not printed: the printer lost its connection between 06:51 and 06:57. I have printed it again and added a warning that shows on the tablet when the printer is away. The customer has not been charged twice.\n>\n> Robin",
      "A Ida escreveu às 08:12: a encomenda 1187 não saiu na impressora. A encomenda existe; a impressora esteve seis minutos desligada.\n\n**Rascunho**\n\n> Bom dia, Ida,\n>\n> A encomenda 1187 ficou guardada, mas não foi impressa: a impressora perdeu a ligação entre as 06:51 e as 06:57. Já a imprimi e acrescentei um aviso que aparece no tablet quando a impressora está desligada. A cliente não foi cobrada duas vezes.\n>\n> Robin",
    ],
  },
  oven: {
    project: "bakery",
    title: [
      "Stop selling a loaf when the oven is full",
      "Parar de vender um pão quando o forno está cheio",
    ],
    status: "in_progress",
    who: "fern",
    priority: "high",
    due: DAY,
    created: 6 * DAY,
    touched: 3 * HOUR,
  },
  pickup: {
    project: "bakery",
    title: ["Try the pickup in the shop with Ida", "Experimentar o levantamento na loja com a Ida"],
    status: "todo",
    who: "me",
    priority: "high",
    due: 26 * HOUR,
    created: 4 * DAY,
    touched: DAY,
  },
  basket: {
    project: "bakery",
    title: ["Keep the basket after signing in", "Manter o cesto depois de iniciar sessão"],
    status: "review",
    who: "juniper",
    due: 30 * HOUR,
    by: "fern",
    created: 3 * DAY,
    touched: 95,
  },
  labels: {
    project: "bakery",
    title: [
      "Print labels from the order list",
      "Imprimir etiquetas a partir da lista de encomendas",
    ],
    status: "todo",
    who: "fern",
    priority: "low",
    due: 9 * DAY,
    created: 7 * DAY,
    touched: 7 * DAY,
  },
  slots: {
    project: "bakery",
    title: ["Pickup slots every fifteen minutes", "Intervalos de levantamento de quinze minutos"],
    status: "done",
    who: "fern",
    created: 13 * DAY,
    touched: 2 * DAY,
    result: [
      "Six orders per slot. The seventh customer is offered the next one.",
      "Seis encomendas por intervalo. À sétima é proposto o seguinte.",
    ],
  },
  allergens: {
    project: "bakery",
    title: ["Allergen text for 24 products", "Texto de alergénios para 24 produtos"],
    status: "done",
    who: "wren",
    created: 11 * DAY,
    touched: 28 * HOUR,
    result: [
      "All 24 written and checked against Ida's recipe cards. Two need her signature: rye and seed loaf.",
      "Os 24 escritos e conferidos com as fichas da Ida. Dois precisam da assinatura dela: centeio e sementes.",
    ],
  },

  /* ---- Marrowby Museum ---- */
  voice: {
    project: "museum",
    title: ["Choose the voice of the audio guide", "Escolher a voz do audioguia"],
    status: "blocked",
    who: "moss",
    blocker: true,
    due: 2 * DAY,
    created: 4 * DAY,
    touched: 20 * HOUR,
    body: [
      "Three voices read the same minute about the clock room. Eleven visitors listened.\n\n| Voice | Clear | Pleasant |\n| --- | --- | --- |\n| Calm | 10 of 11 | 9 of 11 |\n| Lively | 8 of 11 | 9 of 11 |\n| Deep | 6 of 11 | 7 of 11 |\n\nThe calm one is also the easiest to follow at 1.25 speed.",
      "Três vozes leram o mesmo minuto sobre a sala dos relógios. Onze visitantes ouviram.\n\n| Voz | Clara | Agradável |\n| --- | --- | --- |\n| Calma | 10 em 11 | 9 em 11 |\n| Animada | 8 em 11 | 9 em 11 |\n| Grave | 6 em 11 | 7 em 11 |\n\nA calma é também a mais fácil de seguir a 1,25 de velocidade.",
    ],
  },
  recordings: {
    project: "museum",
    title: ["Listen to the twelve room recordings", "Ouvir as gravações das doze salas"],
    status: "in_progress",
    who: "me",
    priority: "high",
    due: -20 * HOUR,
    created: 9 * DAY,
    touched: 22 * HOUR,
  },
  descriptions: {
    project: "museum",
    title: [
      "Describe every exhibit for visitors who cannot see it",
      "Descrever cada peça para quem não a pode ver",
    ],
    status: "in_progress",
    who: "wren",
    due: 4 * DAY,
    created: 10 * DAY,
    touched: 50,
  },
  largeText: {
    project: "museum",
    title: ["Large text that does not break the map", "Texto grande que não estrague o mapa"],
    status: "todo",
    who: "fern",
    due: 7 * DAY,
    created: 5 * DAY,
    touched: 4 * DAY,
  },
  offline: {
    project: "museum",
    title: ["The guide works with no signal", "O guia funciona sem rede"],
    status: "done",
    who: "fern",
    created: 24 * DAY,
    touched: 6 * DAY,
    result: [
      "The whole guide is 31 MB and downloads at the entrance. Tested in flight mode in every room.",
      "O guia inteiro tem 31 MB e descarrega à entrada. Testado em modo de voo em todas as salas.",
    ],
  },

  /* ---- Quillfern Press ---- */
  reprint: {
    project: "press",
    title: ["Call Tobias about the reprint", "Ligar ao Tobias por causa da reimpressão"],
    status: "todo",
    who: "me",
    priority: "high",
    due: 4 * HOUR,
    created: 2 * DAY,
    touched: DAY,
  },
  blurbs: {
    project: "press",
    title: [
      "Spring catalog: texts for nine books",
      "Catálogo de primavera: textos para nove livros",
    ],
    status: "todo",
    who: "wren",
    due: 10 * DAY,
    created: 6 * DAY,
    touched: 2 * DAY,
  },
  links: {
    project: "press",
    title: ["Weekly check for dead links", "Verificação semanal de ligações partidas"],
    status: "in_progress",
    who: "bramble",
    priority: "low",
    by: "atlas",
    created: 34 * DAY,
    touched: 31 * HOUR,
  },
  newsletter: {
    project: "press",
    title: ["This month's newsletter", "Newsletter deste mês"],
    status: "done",
    who: "wren",
    created: 9 * DAY,
    touched: 4 * DAY,
    result: [
      "Sent to 1,204 readers. 61% opened it. The most followed link was the essay on lighthouses.",
      "Enviada a 1204 leitores. 61 % abriram. A ligação mais seguida foi o ensaio sobre faróis.",
    ],
  },
  provider: {
    project: "press",
    title: [
      "Move the shop to another payment provider",
      "Mudar a loja para outro serviço de pagamentos",
    ],
    status: "cancelled",
    who: "fern",
    created: 30 * DAY,
    touched: 6 * DAY,
  },

  /* ---- Ostrel Observatory ---- */
  proposal: {
    project: "observatory",
    title: ["Send the proposal for the booking site", "Enviar a proposta do site de reservas"],
    status: "todo",
    who: "me",
    priority: "urgent",
    due: 7 * HOUR,
    created: 5 * DAY,
    touched: 3 * HOUR,
    body: [
      "Selma decides on Thursday. The estimate from Moss is ready; the price still needs a decision about the sky map: in the first stage, or later?",
      "A Selma decide na quinta-feira. A estimativa do Moss está pronta; falta decidir o preço do mapa do céu: na primeira fase, ou depois?",
    ],
  },
  estimate: {
    project: "observatory",
    title: ["Estimate the hours for the sky map", "Estimar as horas do mapa do céu"],
    status: "review",
    who: "moss",
    due: 5 * HOUR,
    created: 3 * DAY,
    touched: 65,
  },
  others: {
    project: "observatory",
    title: [
      "How other observatories sell night visits",
      "Como outros observatórios vendem visitas noturnas",
    ],
    status: "done",
    who: "moss",
    created: 8 * DAY,
    touched: 5 * DAY,
    result: [
      "Seven compared. The best two sell the visit, not the telescope, and refund cloudy nights without being asked.",
      "Sete comparados. Os dois melhores vendem a visita, não o telescópio, e devolvem o dinheiro em noites nubladas sem que se peça.",
    ],
  },
  camera: {
    project: "observatory",
    title: [
      "Ask whether the dome camera can be public",
      "Perguntar se a câmara da cúpula pode ser pública",
    ],
    status: "todo",
    who: "me",
    priority: "low",
    created: 4 * DAY,
    touched: 4 * DAY,
  },

  /* ---- Tandem Timer ---- */
  pause: {
    project: "timer",
    title: [
      "Pause both clocks when one person pauses",
      "Parar os dois relógios quando uma pessoa faz pausa",
    ],
    status: "in_progress",
    who: "fern",
    priority: "high",
    due: 28 * HOUR,
    created: 5 * DAY,
    touched: 23,
  },
  drift: {
    project: "timer",
    title: [
      "The clock drifts after the laptop sleeps",
      "O relógio atrasa-se depois de o portátil adormecer",
    ],
    status: "review",
    who: "juniper",
    priority: "urgent",
    due: 8 * HOUR,
    by: "fern",
    created: 2 * DAY,
    touched: 130,
    body: [
      "After twenty minutes asleep one clock was 41 seconds behind. The fix reads the time again on wake instead of counting on.",
      "Depois de vinte minutos adormecido, um relógio ficou 41 segundos atrasado. A correção volta a ler a hora ao acordar, em vez de continuar a contar.",
    ],
  },
  plan: {
    project: "timer",
    title: ["Set the price of the yearly plan", "Definir o preço do plano anual"],
    status: "review",
    who: "moss",
    due: 5 * DAY,
    created: 2 * DAY,
    touched: 11 * HOUR,
  },
  empty: {
    project: "timer",
    title: ["Draw the four empty screens", "Desenhar os quatro ecrãs vazios"],
    status: "in_progress",
    who: "noor",
    due: 4 * DAY,
    created: 6 * DAY,
    touched: 27 * HOUR,
  },
  listing: {
    project: "timer",
    title: ["Store text in two languages", "Texto da loja em duas línguas"],
    status: "todo",
    who: "wren",
    due: 11 * DAY,
    created: 3 * DAY,
    touched: 3 * DAY,
  },
  invite: {
    project: "timer",
    title: [
      "Invite link that stops working after a day",
      "Convite que deixa de funcionar ao fim de um dia",
    ],
    status: "done",
    who: "fern",
    created: 12 * DAY,
    touched: 34 * HOUR,
    result: [
      "Links last 24 hours or one use, whichever comes first.",
      "As ligações duram 24 horas ou uma utilização, o que acontecer primeiro.",
    ],
  },

  /* ---- Sprig Diary ---- */
  gardeners: {
    project: "sprig",
    title: ["Talk to five people who keep plants", "Falar com cinco pessoas que têm plantas"],
    status: "in_progress",
    who: "me",
    due: 8 * DAY,
    created: 14 * DAY,
    touched: 2 * DAY,
    body: [
      "Three done: Oona, Piet and a neighbor with ninety cacti.",
      "Três feitas: Oona, Piet e um vizinho com noventa catos.",
    ],
  },
  thirsty: {
    project: "sprig",
    title: [
      "Which plants do people forget to water?",
      "Que plantas é que as pessoas se esquecem de regar?",
    ],
    status: "in_progress",
    who: "moss",
    priority: "low",
    created: 7 * DAY,
    touched: 9 * HOUR,
  },
  sketch: {
    project: "sprig",
    title: ["Sketch the page of a single plant", "Esboçar a página de uma planta"],
    status: "todo",
    who: "noor",
    priority: "low",
    created: 6 * DAY,
    touched: 6 * DAY,
  },

  /* ---- Night Shift ---- */
  budget: {
    project: "fleet",
    title: [
      "Juniper reached 88% of today's budget",
      "A Juniper chegou a 88 % do orçamento de hoje",
    ],
    status: "blocked",
    who: "bramble",
    priority: "high",
    blocker: true,
    by: "atlas",
    created: 3 * HOUR,
    touched: 58,
    body: [
      "Two long reviews this morning: the ferry payment steps and the timer's clock. At this pace Juniper stops at about four in the afternoon.\n\nThe month still has room, so the extra would fit.",
      "Duas revisões longas esta manhã: os passos do pagamento dos ferries e o relógio do temporizador. A este ritmo a Juniper para por volta das quatro da tarde.\n\nO mês ainda tem folga, por isso o extra cabe.",
    ],
  },
  retry: {
    project: "fleet",
    title: [
      "Try a failed run once more, then ask",
      "Repetir uma vez o que falhou e depois perguntar",
    ],
    status: "in_progress",
    who: "fern",
    due: 5 * DAY,
    created: 5 * DAY,
    touched: 6 * HOUR,
  },
  rules: {
    project: "fleet",
    title: [
      "Write down what the agents may never do",
      "Escrever o que os agentes nunca podem fazer",
    ],
    status: "todo",
    who: "me",
    due: 7 * DAY,
    created: 9 * DAY,
    touched: 5 * DAY,
  },
  keys: {
    project: "fleet",
    title: ["Replace every agent key", "Substituir as chaves de todos os agentes"],
    status: "done",
    who: "bramble",
    created: 8 * DAY,
    touched: 7 * DAY,
    result: [
      "Five new keys. The old ones were refused in a test call.",
      "Cinco chaves novas. As antigas foram recusadas numa chamada de teste.",
    ],
  },
  loop: {
    project: "fleet",
    title: [
      "Stop the loop that reopened the same task",
      "Parar o ciclo que reabria a mesma tarefa",
    ],
    status: "done",
    who: "juniper",
    priority: "urgent",
    created: 19 * DAY,
    touched: 18 * DAY,
    archived: true,
    result: [
      "A task can be reopened by an agent once. The second time it asks.",
      "Um agente pode reabrir uma tarefa uma vez. À segunda, pergunta.",
    ],
  },

  /* ---- Studio Ledger ---- */
  backups: {
    project: "ledger",
    title: ["Delete backups older than ninety days", "Apagar cópias com mais de noventa dias"],
    status: "blocked",
    who: "bramble",
    blocker: true,
    created: 28 * HOUR,
    touched: 9 * HOUR,
    body: [
      "14 copies, 38 GB. The newest of them is 93 days old. Nine later copies were restored in a test and opened without errors.",
      "14 cópias, 38 GB. A mais recente tem 93 dias. Nove cópias posteriores foram repostas num teste e abriram sem erros.",
    ],
  },
  vat: {
    project: "ledger",
    title: ["File the quarterly VAT return", "Entregar a declaração trimestral do IVA"],
    status: "todo",
    who: "me",
    priority: "high",
    due: 5 * DAY,
    created: 10 * DAY,
    touched: 2 * DAY,
  },
  bank: {
    project: "ledger",
    title: ["Match bank lines with invoices", "Conferir os movimentos do banco com as faturas"],
    status: "in_progress",
    who: "bramble",
    by: "atlas",
    created: 40 * DAY,
    touched: 5 * HOUR,
  },
  invoiceMuseum: {
    project: "ledger",
    title: ["Invoice the museum for the second stage", "Faturar a segunda fase ao museu"],
    status: "done",
    who: "me",
    created: 6 * DAY,
    touched: 3 * DAY,
  },

  /* ---- Studio Site ---- */
  caseStudy: {
    project: "site",
    title: [
      "Read the ferry case study before it goes live",
      "Ler o caso dos ferries antes de ser publicado",
    ],
    status: "review",
    who: "me",
    due: 31 * HOUR,
    by: "wren",
    created: 4 * DAY,
    touched: 16 * HOUR,
  },
  photos: {
    project: "site",
    title: [
      "Dark photos load slowly on phones",
      "As fotografias escuras abrem devagar no telemóvel",
    ],
    status: "todo",
    who: "fern",
    created: 5 * DAY,
    touched: 5 * DAY,
  },
  about: {
    project: "site",
    title: ["Rewrite the page about the studio", "Reescrever a página sobre o estúdio"],
    status: "done",
    who: "wren",
    created: 10 * DAY,
    touched: 2 * DAY,
    result: [
      "From 640 words to 210. Nobody missed the rest.",
      "De 640 palavras para 210. Ninguém sentiu falta do resto.",
    ],
  },
  portrait: {
    project: "site",
    title: [
      "A new portrait and a picture of the desk",
      "Um retrato novo e uma imagem da secretária",
    ],
    status: "todo",
    who: "noor",
    priority: "low",
    due: 14 * DAY,
    created: 3 * DAY,
    touched: 3 * DAY,
  },

  /* ---- Inbox: no project yet ---- */
  campsite: {
    project: null,
    title: [
      "A campsite asks for a map of its pitches",
      "Um parque de campismo pede um mapa dos lugares",
    ],
    status: "inbox",
    who: null,
    by: "form",
    created: 100,
    touched: 100,
    body: [
      "From the contact form: 140 pitches, a paper map from 1998, and guests who get lost after dark.",
      "Do formulário de contacto: 140 lugares, um mapa em papel de 1998 e hóspedes que se perdem depois de anoitecer.",
    ],
  },
  waiting: {
    project: null,
    title: [
      "Idea: a board for things I am waiting for",
      "Ideia: um quadro para o que estou à espera",
    ],
    status: "inbox",
    who: null,
    by: "atlas",
    created: 21 * HOUR,
    touched: 21 * HOUR,
  },
  present: {
    project: null,
    title: ["Find a birthday present for Noor", "Encontrar um presente de anos para a Noor"],
    status: "inbox",
    who: "me",
    due: 6 * DAY,
    created: 3 * DAY,
    touched: 3 * DAY,
  },
  article: {
    project: null,
    title: [
      "Read: writing instructions for long jobs",
      "Ler: escrever instruções para trabalhos longos",
    ],
    status: "inbox",
    who: null,
    priority: "low",
    created: 4 * DAY,
    touched: 4 * DAY,
  },

  /* ---- Archived ---- */
  logo: {
    project: "bakery",
    title: ["Redraw the bakery sign as a logo", "Redesenhar a tabuleta da padaria como logótipo"],
    status: "done",
    who: "noor",
    created: 45 * DAY,
    touched: 38 * DAY,
    archived: true,
  },
  audit: {
    project: "ferries",
    title: ["Read the old booking system's export", "Ler a exportação do sistema antigo"],
    status: "done",
    who: "moss",
    created: 60 * DAY,
    touched: 52 * DAY,
    archived: true,
  },
} as const satisfies Record<string, TaskSeed>;
export type TaskKey = keyof typeof TASKS;
export const TASK_KEYS = Object.keys(TASKS) as TaskKey[];

export const taskId = (key: TaskKey): string => seedId(`task:${key}`);
const seedOf = (key: TaskKey): TaskSeed => TASKS[key];

const PEOPLE: ReadonlySet<Who> = new Set(["noor", "laptop"]);

function assignee(who: Who): { assignee_type: string; assignee_id: string | null } {
  // Every reader takes this for the owner's; the row in `agents` only some of them.
  if (who === "me") return { assignee_type: "admin", assignee_id: null };
  if (who === null) return { assignee_type: "unassigned", assignee_id: null };
  return { assignee_type: PEOPLE.has(who) ? "human" : "ai", assignee_id: agentId(who) };
}

function origin(by: TaskSeed["by"]): { origin: string; source: string | null } {
  if (by === undefined) return { origin: "ui", source: null };
  if (by === "atlas") return { origin: "atlas", source: "atlas" };
  if (by === "form") return { origin: "webhook", source: "contact form" };
  return { origin: "mcp", source: `agent:${by}` };
}

export const taskRows = ({ t, ago, ahead }: SeedContext): Row[] =>
  TASK_KEYS.map((key, index) => {
    const seed = seedOf(key);
    const started = ["in_progress", "review", "blocked", "done"].includes(seed.status);
    return seedRow("tasks", {
      id: taskId(key),
      project_id: seed.project === null ? null : projectId(seed.project),
      parent_task_id: seed.parent === undefined ? null : taskId(seed.parent as TaskKey),
      title: t(...seed.title),
      description_md: seed.body === undefined ? "" : t(...seed.body),
      result_md: seed.result === undefined ? null : t(...seed.result),
      status: seed.status,
      priority: seed.priority ?? "medium",
      is_ai_blocker: seed.blocker ?? false,
      ...assignee(seed.who),
      ...origin(seed.by),
      deadline_at: seed.due === undefined ? null : ahead(seed.due),
      sort_order: index,
      started_at: started ? ago(seed.touched + (seed.created - seed.touched) * 0.6) : null,
      completed_at: seed.status === "done" ? ago(seed.touched) : null,
      archived_at: seed.archived === true ? ago(Math.max(0, seed.touched - 7 * DAY)) : null,
      created_at: ago(seed.created),
      updated_at: ago(seed.touched),
    });
  });

/* ---------------------------------------- approvals ---------------------------------------- */

type ApprovalSeed = {
  readonly task: TaskKey;
  readonly question: Text;
  readonly options?: readonly Text[];
  readonly asked: number;
  readonly decided?: {
    readonly decision: "approved" | "rejected" | "answered";
    readonly ago: number;
    readonly via: string;
    readonly answer?: Text;
  };
};

const APPROVALS: readonly ApprovalSeed[] = [
  {
    task: "voice",
    question: [
      "Which voice should read the audio guide? Visitors found the calm one clearest.",
      "Que voz deve ler o audioguia? Os visitantes acharam a calma mais clara.",
    ],
    options: [
      ["Calm", "Calma"],
      ["Lively", "Animada"],
      ["Deep", "Grave"],
    ],
    asked: 20 * HOUR,
  },
  {
    task: "backups",
    question: [
      "Delete 14 backups older than 90 days (38 GB)? This cannot be undone.",
      "Apago 14 cópias com mais de 90 dias (38 GB)? Não se pode desfazer.",
    ],
    asked: 9 * HOUR,
  },
  {
    task: "missingOrder",
    question: [
      "Send this answer to Ida at the bakery? The draft is in the task.",
      "Envio esta resposta à Ida, da padaria? O rascunho está na tarefa.",
    ],
    asked: 74,
  },
  {
    task: "budget",
    question: [
      "Raise Juniper's daily budget from €3 to €5, for today only?",
      "Subo o orçamento diário da Juniper de 3 € para 5 €, só hoje?",
    ],
    asked: 58,
  },
  {
    task: "deploy",
    question: [
      "Put the winter timetable online now? 312 sailings checked, 48 tests passed.",
      "Publico agora o horário de inverno? 312 viagens conferidas, 48 testes passaram.",
    ],
    asked: 42,
  },
  {
    task: "slots",
    question: ["Six orders per slot, or eight?", "Seis encomendas por intervalo, ou oito?"],
    options: [
      ["Six", "Seis"],
      ["Eight", "Oito"],
    ],
    asked: 3 * DAY,
    decided: {
      decision: "answered",
      ago: 3 * DAY - 14,
      via: "telegram",
      answer: ["Six. Ida works alone.", "Seis. A Ida trabalha sozinha."],
    },
  },
  {
    task: "newsletter",
    question: ["Send the newsletter to 1,204 readers?", "Envio a newsletter a 1204 leitores?"],
    asked: 4 * DAY + 40,
    decided: { decision: "approved", ago: 4 * DAY + 6, via: "web" },
  },
  {
    task: "provider",
    question: [
      "Open an account with the new payment provider?",
      "Abro conta no novo serviço de pagamentos?",
    ],
    asked: 7 * DAY,
    decided: {
      decision: "rejected",
      ago: 6 * DAY,
      via: "web",
      answer: ["Not this year. The fees are the same.", "Este ano não. As comissões são iguais."],
    },
  },
  {
    task: "invite",
    question: [
      "Links that expire after a day, or after a week?",
      "Ligações que expiram ao fim de um dia, ou de uma semana?",
    ],
    asked: 2 * DAY,
    decided: {
      decision: "answered",
      ago: 2 * DAY - 33,
      via: "atlas",
      answer: ["A day is enough.", "Um dia chega."],
    },
  },
  {
    task: "keys",
    question: [
      "Replace all five agent keys tonight?",
      "Substituo as cinco chaves dos agentes esta noite?",
    ],
    asked: 7 * DAY + 5 * HOUR,
    decided: { decision: "approved", ago: 7 * DAY + 4 * HOUR, via: "telegram" },
  },
];

export const approvalRows = ({ t, ago }: SeedContext): Row[] =>
  APPROVALS.map((seed) =>
    seedRow("approvals", {
      id: seedId(`approval:${seed.task}`),
      task_id: taskId(seed.task),
      question: t(...seed.question),
      options:
        seed.options === undefined ? ["approve", "reject"] : seed.options.map((o) => t(...o)),
      decision: seed.decided?.decision ?? "pending",
      answer_md: seed.decided?.answer === undefined ? null : t(...seed.decided.answer),
      decided_via: seed.decided?.via ?? null,
      decided_at: seed.decided === undefined ? null : ago(seed.decided.ago),
      created_at: ago(seed.asked),
    }),
  );

/* ---------------------------------------- history ---------------------------------------- */

const COMMENTS: readonly (readonly [TaskKey, Who | "client", number, string, string])[] = [
  [
    "delays",
    "fern",
    9,
    "The feed went quiet for four minutes at 07:12. The page kept the last answer and said so.",
    "A fonte esteve muda quatro minutos às 07:12. A página manteve a última resposta e disse-o.",
  ],
  [
    "pause",
    "fern",
    23,
    "Both clocks now stop within 120 ms on a slow connection.",
    "Os dois relógios param agora com 120 ms de diferença numa ligação lenta.",
  ],
  [
    "descriptions",
    "wren",
    50,
    "31 of 48 written. The brass compass took three tries.",
    "31 de 48 escritas. A bússola de latão precisou de três tentativas.",
  ],
  [
    "estimate",
    "moss",
    65,
    "46 hours, or 28 without the moving planets.",
    "46 horas, ou 28 sem os planetas em movimento.",
  ],
  [
    "basket",
    "juniper",
    95,
    "Works. One question: should the basket also follow you to another phone?",
    "Funciona. Uma pergunta: o cesto deve seguir a pessoa para outro telemóvel?",
  ],
  [
    "drift",
    "juniper",
    130,
    "Tested with the lid closed for 20, 40 and 90 minutes. Never more than 0.2 s off.",
    "Testado com a tampa fechada 20, 40 e 90 minutos. Nunca mais de 0,2 s de diferença.",
  ],
  [
    "oven",
    "fern",
    3 * HOUR,
    "The oven holds 48 loaves at a time, not 60. Changed the limit.",
    "No forno cabem 48 pães de cada vez, não 60. Mudei o limite.",
  ],
  [
    "proposal",
    "me",
    3 * HOUR,
    "Leave the sky map for the second stage.",
    "Deixar o mapa do céu para a segunda fase.",
  ],
  [
    "bank",
    "bramble",
    5 * HOUR,
    "42 lines matched, one left: €18.00 with no name.",
    "42 movimentos conferidos, falta um: 18,00 € sem nome.",
  ],
  ["prices", "bramble", 7 * HOUR, "312 sailings, 312 prices.", "312 viagens, 312 preços."],
  [
    "caseStudy",
    "wren",
    16 * HOUR,
    "Shorter by a third. The pier photo now comes first.",
    "Um terço mais curto. A fotografia do cais passou para o início.",
  ],
  [
    "empty",
    "noor",
    27 * HOUR,
    "Two done, with a sleeping cat. Too much?",
    "Dois feitos, com um gato a dormir. É demais?",
  ],
  [
    "links",
    "bramble",
    31 * HOUR,
    "812 links read, none dead.",
    "812 ligações lidas, nenhuma partida.",
  ],
];

const DONE_BY = (who: Who): string => (who === "me" || who === null ? "admin" : `agent:${who}`);

export function taskEventRows({ t, ago }: SeedContext): Row[] {
  type Event = { task: TaskKey; type: string; actor: string; payload: Json; minutes: number };
  const events: Event[] = [];
  for (const key of TASK_KEYS) {
    const seed = seedOf(key);
    const creator =
      seed.by === undefined
        ? "admin"
        : seed.by === "atlas"
          ? "atlas"
          : seed.by === "form"
            ? "system"
            : `agent:${seed.by}`;
    events.push({ task: key, type: "created", actor: creator, payload: {}, minutes: seed.created });
    if (["in_progress", "review", "blocked", "done"].includes(seed.status)) {
      events.push({
        task: key,
        type: "status",
        actor: DONE_BY(seed.who),
        payload: { from: "todo", to: "in_progress", status: "in_progress" },
        minutes: seed.touched + (seed.created - seed.touched) * 0.6,
      });
    }
    if (["review", "blocked", "done", "cancelled"].includes(seed.status)) {
      events.push({
        task: key,
        type: "status",
        actor: seed.status === "cancelled" ? "admin" : DONE_BY(seed.who),
        payload: { from: "in_progress", to: seed.status, status: seed.status },
        // A comment made at the same time reads better after the change it is about.
        minutes: seed.touched + 1,
      });
    }
  }
  for (const [task, who, minutes, en, pt] of COMMENTS) {
    events.push({
      task,
      type: "comment",
      actor: who === "client" ? "guest" : DONE_BY(who),
      payload: { note_md: t(en, pt) },
      minutes,
    });
  }
  for (const seed of APPROVALS) {
    if (seed.decided === undefined) continue;
    events.push({
      task: seed.task,
      type: "approval.decided",
      actor: seed.decided.via === "atlas" ? "atlas" : "admin",
      payload: {
        decision: seed.decided.decision,
        approval_id: seedId(`approval:${seed.task}`),
        ...(seed.decided.answer === undefined ? {} : { note_md: t(...seed.decided.answer) }),
      },
      minutes: seed.decided.ago,
    });
  }
  return events
    .sort((a, b) => b.minutes - a.minutes)
    .map((event, index) =>
      seedRow("task_events", {
        id: index + 1,
        task_id: taskId(event.task),
        type: event.type,
        actor: event.actor,
        payload: event.payload,
        created_at: ago(event.minutes),
      }),
    );
}

/* ---------------------------------------- notes, links, reports ---------------------------------------- */

export function noteRows({ t, ago }: SeedContext): Row[] {
  const notes: [ProjectKey, string, "admin" | AgentKey, number, string, string, string[]?][] = [
    [
      "ferries",
      "meeting",
      "admin",
      2 * DAY,
      "Maud wants the winter timetable up **before the weekend**. The printed one goes to the piers on Friday.",
      "A Maud quer o horário de inverno publicado **antes do fim de semana**. O impresso vai para os cais na sexta.",
    ],
    [
      "ferries",
      "decision",
      "admin",
      6 * DAY,
      "A canceled sailing is refunded in full, without asking. It costs less than the phone calls.",
      "Uma viagem cancelada é devolvida por inteiro, sem perguntas. Fica mais barato do que os telefonemas.",
    ],
    [
      "ferries",
      "note",
      "fern",
      26 * HOUR,
      "The harbor feed calls the second boat *Kittiwake II*. The timetable says *Kittiwake*. Both now match.",
      "A fonte do porto chama *Kittiwake II* ao segundo barco. O horário diz *Kittiwake*. Agora coincidem.",
    ],
    [
      "bakery",
      "meeting",
      "admin",
      3 * DAY,
      "Opening day is the first Saturday of the month. Ida will bake twice as much rye.",
      "A abertura é no primeiro sábado do mês. A Ida vai cozer o dobro do centeio.",
    ],
    [
      "bakery",
      "issue",
      "wren",
      74,
      "The printer lost its connection for six minutes this morning. One order was late.",
      "A impressora perdeu a ligação durante seis minutos esta manhã. Uma encomenda atrasou-se.",
    ],
    [
      "museum",
      "idea",
      "admin",
      5 * DAY,
      "Let children hear the clock room backwards.",
      "Deixar as crianças ouvir a sala dos relógios ao contrário.",
    ],
    [
      "museum",
      "note",
      "moss",
      20 * HOUR,
      "Eleven visitors tried three voices. The numbers are in the task.",
      "Onze visitantes experimentaram três vozes. Os números estão na tarefa.",
    ],
    [
      "observatory",
      "meeting",
      "admin",
      5 * DAY,
      "First call with Selma. Forty visitors a night, six nights a week, canceled one night in three by clouds.",
      "Primeira chamada com a Selma. Quarenta visitantes por noite, seis noites por semana, uma em cada três cancelada pelas nuvens.",
    ],
    [
      "timer",
      "decision",
      "admin",
      4 * DAY,
      "No teams, no groups. Two people. That is the product.",
      "Nada de equipas nem grupos. Duas pessoas. É esse o produto.",
    ],
    [
      "timer",
      "note",
      "juniper",
      130,
      "The sleeping laptop was the last known cause of drift.",
      "O portátil adormecido era a última causa conhecida do atraso.",
    ],
    [
      "sprig",
      "idea",
      "admin",
      2 * DAY,
      "Nobody asked for reminders. Two asked what went wrong.",
      "Ninguém pediu avisos. Duas pessoas perguntaram o que correu mal.",
    ],
    [
      "fleet",
      "decision",
      "admin",
      8 * DAY,
      "An agent asks before anything that reaches a client, costs money or cannot be undone.",
      "Um agente pergunta antes de tudo o que chegue a um cliente, custe dinheiro ou não se possa desfazer.",
    ],
    [
      "press",
      "note",
      "wren",
      4 * DAY,
      "Tobias prefers *book* to *title* in every text.",
      "O Tobias prefere *livro* a *título* em todos os textos.",
    ],
    [
      "ledger",
      "note",
      "bramble",
      5 * HOUR,
      "One transfer of €18.00 has no name. It may be the workshop fee.",
      "Uma transferência de 18,00 € não tem nome. Pode ser a inscrição do workshop.",
    ],
    [
      "site",
      "note",
      "admin",
      2 * DAY,
      "Lead with the pier photo, not the logo.",
      "Começar pela fotografia do cais, não pelo logótipo.",
    ],
  ];
  return notes.map(([project, category, author, minutes, en, pt], index) =>
    seedRow("project_notes", {
      id: seedId(`note:${index}`),
      project_id: projectId(project),
      body_md: t(en, pt),
      category,
      author_kind: author === "admin" ? "admin" : "agent",
      author_label: author,
      source: author === "admin" ? (index % 4 === 0 ? "voice" : "text") : "api",
      created_at: ago(minutes),
      updated_at: ago(minutes),
    }),
  );
}

export function linkRows({ t, ago }: SeedContext): Row[] {
  const links: [ProjectKey, string, string, string, string][] = [
    ["ferries", "website", "https://ferries.example.com", "Test site", "Site de testes"],
    ["ferries", "docs", "https://docs.example.com/ferries", "Harbor feed", "Fonte do porto"],
    ["bakery", "website", "https://bakery.example.com", "Shop", "Loja"],
    ["museum", "website", "https://museum.example.com/guide", "Guide", "Guia"],
    ["press", "website", "https://press.example.com", "Catalog", "Catálogo"],
    ["timer", "website", "https://timer.example.com", "Home page", "Página inicial"],
    ["site", "website", "https://studio.example.com", "Live site", "Site publicado"],
  ];
  return links.map(([project, kind, url, en, pt], index) =>
    seedRow("project_links", {
      id: seedId(`link:${index}`),
      project_id: projectId(project),
      kind,
      url,
      label: t(en, pt),
      sort_order: index,
      created_at: ago(30 * DAY),
    }),
  );
}

export function reportRows({ t, ago }: SeedContext, mandateOf: (agent: AgentKey) => string): Row[] {
  const series = (name: string) => seedId(`report-series:${name}`);
  const id = (name: string, version: number) => seedId(`report:${name}:${version}`);
  const report = (
    name: string,
    version: number,
    latest: number,
    project: ProjectKey,
    task: TaskKey,
    agent: AgentKey,
    minutes: number,
    title: Text,
    body: Text,
  ): Row =>
    seedRow("reports", {
      is_money: false,
      id: id(name, version),
      series_id: series(name),
      version,
      project_id: projectId(project),
      task_id: taskId(task),
      title: t(...title),
      body_md: t(...body),
      superseded_by: version < latest ? id(name, version + 1) : null,
      author_kind: "agent",
      author_agent_id: agentId(agent),
      author_mandate_id: mandateOf(agent),
      created_at: ago(minutes),
    });
  const payment: Text = ["Review: the payment steps", "Revisão: os passos do pagamento"];
  return [
    report("payment", 1, 2, "ferries", "payments", "juniper", 5 * DAY + 5 * HOUR, payment, [
      "## Not ready\n\n1. A double tap on **Pay** charges twice.\n2. The receipt names the wrong pier after a change of stop.\n\nEverything else holds.",
      "## Ainda não\n\n1. Um toque duplo em **Pagar** cobra duas vezes.\n2. O recibo indica o cais errado depois de uma mudança de paragem.\n\nO resto está bem.",
    ]),
    report("payment", 2, 2, "ferries", "payments", "juniper", 5 * DAY, payment, [
      "## Ready\n\nBoth findings are fixed and covered by a test.\n\n| Check | Result |\n| --- | --- |\n| Double tap | one charge |\n| Change of stop | right pier |\n| No signal while paying | asks again, no charge |",
      "## Pronto\n\nOs dois problemas estão corrigidos e têm teste.\n\n| Verificação | Resultado |\n| --- | --- |\n| Toque duplo | uma cobrança |\n| Mudança de paragem | cais certo |\n| Sem rede a meio | pergunta de novo, sem cobrar |",
    ]),
    report(
      "voices",
      1,
      1,
      "museum",
      "voice",
      "moss",
      20 * HOUR,
      ["Three voices, eleven visitors", "Três vozes, onze visitantes"],
      [
        "The **calm** voice won on clarity (10 of 11) and tied on pleasantness.\n\nVisitors over sixty preferred it by a wide margin. Two children preferred the lively one, and said so loudly.",
        "A voz **calma** ganhou em clareza (10 em 11) e empatou em agrado.\n\nOs visitantes com mais de sessenta anos preferiram-na com larga vantagem. Duas crianças preferiram a animada, e disseram-no bem alto.",
      ],
    ),
    report(
      "night-visits",
      1,
      1,
      "observatory",
      "others",
      "moss",
      5 * DAY,
      [
        "How seven observatories sell night visits",
        "Como sete observatórios vendem visitas noturnas",
      ],
      [
        "## What the best two do\n\n- They sell the **night**, not the telescope.\n- A cloudy night is refunded before anyone asks.\n- The page says what will be visible, in plain words.\n\nThe other five open with a photo of the building.",
        "## O que fazem os dois melhores\n\n- Vendem a **noite**, não o telescópio.\n- Uma noite nublada é devolvida antes que alguém peça.\n- A página diz o que se vai ver, por palavras simples.\n\nOs outros cinco começam com uma fotografia do edifício.",
      ],
    ),
  ];
}

/** The model's one-line judgement on tasks that arrived, newest last. */
export function decisionRows({ t, ago }: SeedContext): Row[] {
  const decisions: [TaskKey, string, number, string, string][] = [
    [
      "deploy",
      "critical",
      42,
      "The winter timetable waits for one yes. Maud needs it before the weekend.",
      "O horário de inverno espera por um sim. A Maud precisa dele antes do fim de semana.",
    ],
    [
      "missingOrder",
      "notify",
      74,
      "A client is waiting for an answer that is already written.",
      "Uma cliente espera uma resposta que já está escrita.",
    ],
    [
      "budget",
      "notify",
      58,
      "Reviews will stop this afternoon unless the budget changes.",
      "As revisões param esta tarde se o orçamento não mudar.",
    ],
    [
      "campsite",
      "notify",
      99,
      "A new enquiry with a clear problem and no hurry.",
      "Um pedido novo, com um problema claro e sem pressa.",
    ],
    [
      "drift",
      "notify",
      2 * DAY,
      "Every pair of testers would notice this.",
      "Todos os pares de teste iam reparar nisto.",
    ],
    [
      "links",
      "ignore",
      31 * HOUR,
      "Routine check, nothing found.",
      "Verificação de rotina, nada encontrado.",
    ],
    [
      "prices",
      "ignore",
      7 * HOUR,
      "Routine check, all prices present.",
      "Verificação de rotina, todos os preços presentes.",
    ],
    ["article", "ignore", 4 * DAY, "Something to read. It can wait.", "Uma leitura. Pode esperar."],
    [
      "backups",
      "notify",
      9 * HOUR,
      "Deleting is final, so it needs a yes.",
      "Apagar é definitivo, por isso precisa de um sim.",
    ],
    [
      "waiting",
      "ignore",
      21 * HOUR,
      "An idea, kept in the inbox.",
      "Uma ideia, guardada na caixa de entrada.",
    ],
  ];
  return decisions.map(([task, verdict, minutes, en, pt]) =>
    seedRow("atlas_decisions", {
      id: seedId(`decision:${task}`),
      task_id: taskId(task),
      model: "deepseek-flash",
      verdict,
      summary: t(en, pt),
      action: verdict === "ignore" ? null : "notify",
      tokens_in: Math.round(600 + steady(task) * 500),
      tokens_out: Math.round(50 + steady(`${task}:out`) * 60),
      notified_at: verdict === "ignore" ? null : ago(minutes),
      channel: verdict === "ignore" ? null : "telegram",
      created_at: ago(minutes),
    }),
  );
}
