/** The demo's two mail accounts and the messages the fake IMAP server (`../imap.ts`) holds. */
import { DAY, HOUR, seedId, seedRow, type SeedContext } from "./context";
import { DEMO_ADMIN_EMAIL, DEMO_OWNER_NAME } from "../constants";
import type { Row } from "../store/types";

type AccountSeed = { readonly label: readonly [en: string, pt: string]; readonly email: string };
const ACCOUNTS = {
  studio: { label: ["Studio", "Estúdio"], email: DEMO_ADMIN_EMAIL },
  clients: { label: ["Clients", "Clientes"], email: "hello@example.com" },
} as const satisfies Record<string, AccountSeed>;
export type AccountKey = keyof typeof ACCOUNTS;
export const ACCOUNT_KEYS = Object.keys(ACCOUNTS) as AccountKey[];
export const accountId = (key: AccountKey): string => seedId(`mail-account:${key}`);

export const mailAccountRows = ({ t, ago }: SeedContext): Row[] =>
  ACCOUNT_KEYS.map((key, index) =>
    seedRow("mail_accounts", {
      id: accountId(key),
      label: t(...(ACCOUNTS[key] as AccountSeed).label),
      email: ACCOUNTS[key].email,
      imap_host: "imap.example.com",
      imap_port: 993,
      imap_tls: true,
      smtp_host: "smtp.example.com",
      smtp_port: 465,
      smtp_tls: true,
      username: ACCOUNTS[key].email,
      append_sent: true,
      password_secret_id: seedId(`mail-secret:${key}`),
      sort_order: index,
      from_name: DEMO_OWNER_NAME,
      signature_html: `<p><strong>${DEMO_OWNER_NAME}</strong><br>${t("One person, five agents", "Uma pessoa, cinco agentes")}</p>`,
      created_at: ago(120 * DAY),
      updated_at: ago(60 * DAY),
    }),
  );

/* ---------------------------------------- messages ---------------------------------------- */

export type DemoAttachment = {
  readonly name: string;
  readonly type: string;
  readonly content: string;
};

export type DemoMessage = {
  readonly account: AccountKey;
  readonly folder: string;
  readonly uid: number;
  readonly id: string;
  readonly from: readonly [name: string, address: string];
  readonly to: string;
  readonly subject: string;
  /** ISO. */
  readonly date: string;
  readonly text: string;
  readonly html?: string;
  readonly attachments?: readonly DemoAttachment[];
  readonly flags: readonly string[];
};

/** A real, one-page PDF with one line of text, so the preview and the download work. */
function pdf(line: string): string {
  const content = `BT /F1 18 Tf 60 760 Td (${line.replace(/[()\\]/g, "\\$&")}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const at = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const start = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("");
  return `${body}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
}

const paragraphs = (text: string): string =>
  text
    .split("\n\n")
    .map((part) => `<p>${part.replace(/\n/g, "<br>")}</p>`)
    .join("");

export function demoMessages({ t, ago }: SeedContext): DemoMessage[] {
  const at = (minutes: number): string => new Date(ago(minutes)).toISOString();
  const seen = ["\\Seen"];
  const mail = (
    account: AccountKey,
    folder: string,
    uid: number,
    id: string,
    from: readonly [string, string],
    minutes: number,
    flags: readonly string[],
    subject: string,
    text: string,
    extra: { html?: string; attachments?: readonly DemoAttachment[]; to?: string } = {},
  ): DemoMessage => ({
    account,
    folder,
    uid,
    id: `${id}@example.com`,
    from,
    to: extra.to ?? ACCOUNTS[account].email,
    subject,
    date: at(minutes),
    text,
    html: extra.html ?? paragraphs(text),
    ...(extra.attachments === undefined ? {} : { attachments: extra.attachments }),
    flags,
  });
  const owner = [DEMO_OWNER_NAME, DEMO_ADMIN_EMAIL] as const;

  return [
    mail(
      "clients",
      "INBOX",
      115,
      "timetable-ok",
      ["Maud Ellery", "maud@ferries.example.com"],
      36,
      [],
      t("Winter timetable: ready when you are", "Horário de inverno: quando quiseres"),
      t(
        "Good morning Robin,\n\nThe printed timetable matches the site. I read all eleven stops twice, with Corin at the wheel.\n\nIf it can go online before lunch, I will tell the harbor at two.\n\nMaud",
        "Bom dia, Robin,\n\nO horário impresso está igual ao do site. Li as onze paragens duas vezes, com o Corin ao leme.\n\nSe puder ir para o ar antes do almoço, aviso o porto às duas.\n\nMaud",
      ),
      {
        attachments: [
          {
            name: t("winter-timetable.pdf", "horario-de-inverno.pdf"),
            type: "application/pdf",
            content: pdf(
              t("Fennimoor Ferries: winter timetable", "Fennimoor Ferries: horario de inverno"),
            ),
          },
        ],
      },
    ),
    mail(
      "clients",
      "INBOX",
      114,
      "voices-visitors",
      ["Lisbet Oake", "lisbet@museum.example.com"],
      3 * HOUR,
      [],
      t("Two more visitors for the voices", "Mais dois visitantes para as vozes"),
      t(
        "Hello Robin,\n\nTwo more people listened this morning. Both chose the calm voice. One asked whether the clock room could tick a little.\n\nCould it?\n\nLisbet",
        "Olá, Robin,\n\nMais duas pessoas ouviram esta manhã. Ambas escolheram a voz calma. Uma perguntou se a sala dos relógios podia fazer tiquetaque.\n\nPode?\n\nLisbet",
      ),
    ),
    mail(
      "clients",
      "INBOX",
      113,
      "campsite-map",
      ["Juno Tarrant", "juno@campsite.example.com"],
      100,
      [],
      t("A map of our campsite", "Um mapa do nosso parque de campismo"),
      t(
        "Hello,\n\nWe have 140 pitches and a paper map from 1998. After dark, people pitch their tents on the road.\n\nIs this something you do? A friend at the observatory gave us your name.\n\nJuno Tarrant",
        "Olá,\n\nTemos 140 lugares e um mapa em papel de 1998. Depois de anoitecer, há quem monte a tenda na estrada.\n\nFazem este tipo de coisa? Um amigo do observatório deu-nos o vosso nome.\n\nJuno Tarrant",
      ),
    ),
    {
      ...mail(
        "clients",
        "INBOX",
        112,
        "order-1187",
        ["Ida Nettle", "ida@bakery.example.com"],
        5 * HOUR,
        ["\\Seen", "\\Flagged"],
        t("Order 1187 never came out of the printer", "A encomenda 1187 não saiu da impressora"),
        t(
          "Robin,\n\nA customer stood in the shop with order 1187 on her phone and I had nothing on paper. She got her bread, but I had to bake one more rye.\n\nCan you find out what happened?\n\nIda",
          "Robin,\n\nUma cliente esteve na loja com a encomenda 1187 no telemóvel e eu não tinha nada em papel. Levou o pão, mas tive de cozer mais um centeio.\n\nConsegues descobrir o que aconteceu?\n\nIda",
        ),
      ),
      id: "order-1187@bakery.example.com",
    },
    mail(
      "clients",
      "INBOX",
      111,
      "proposal-thursday",
      ["Selma Ostrander", "selma@observatory.example.com"],
      22 * HOUR,
      seen,
      t("Thursday, and a question about clouds", "Quinta-feira, e uma pergunta sobre nuvens"),
      t(
        "Dear Robin,\n\nThe board meets on Thursday at five, so a proposal by Wednesday evening would be perfect.\n\nOne question: when a night is canceled by clouds, can people choose another night instead of the money? About half of them ask.\n\nSelma",
        "Caro Robin,\n\nA direção reúne na quinta às cinco, por isso uma proposta até quarta à noite seria perfeita.\n\nUma pergunta: quando uma noite é cancelada pelas nuvens, as pessoas podem escolher outra noite em vez do dinheiro? Cerca de metade pede.\n\nSelma",
      ),
    ),
    mail(
      "clients",
      "INBOX",
      110,
      "lighthouse",
      ["Tobias Quill", "tobias@press.example.com"],
      27 * HOUR,
      seen,
      t("Sold out", "Esgotado"),
      t(
        "Robin,\n\nThe lighthouse book is gone. 600 more, or 800?\n\nCall me.\n\nTobias",
        "Robin,\n\nO livro dos faróis acabou. Mais 600, ou 800?\n\nLiga-me.\n\nTobias",
      ),
    ),
    mail(
      "studio",
      "INBOX",
      48,
      "night-report",
      ["Bramble", "bramble@example.com"],
      5 * HOUR,
      [],
      t("Night report: 3 done, 1 question", "Relatório da noite: 3 feitas, 1 pergunta"),
      t(
        "Done last night\n- 312 sailings have a price\n- 42 bank lines matched\n- 9 backups restored and opened\n\nWaiting for you\n- delete 14 old backups (38 GB)\n\nSpent: €0.31",
        "Feito esta noite\n- 312 viagens com preço\n- 42 movimentos do banco conferidos\n- 9 cópias repostas e abertas\n\nÀ tua espera\n- apagar 14 cópias antigas (38 GB)\n\nGasto: 0,31 €",
      ),
      {
        html: t(
          `<h2>Done last night</h2><ul><li>312 sailings have a price</li><li>42 bank lines matched</li><li>9 backups restored and opened</li></ul><h2>Waiting for you</h2><ul><li>Delete 14 old backups (38 GB)</li></ul><p>Spent: <strong>€0.31</strong></p>`,
          `<h2>Feito esta noite</h2><ul><li>312 viagens com preço</li><li>42 movimentos do banco conferidos</li><li>9 cópias repostas e abertas</li></ul><h2>À tua espera</h2><ul><li>Apagar 14 cópias antigas (38 GB)</li></ul><p>Gasto: <strong>0,31 €</strong></p>`,
        ),
      },
    ),
    mail(
      "studio",
      "INBOX",
      47,
      "cats",
      ["Noor Halloway", "noor@example.com"],
      26 * HOUR,
      seen,
      t("Two empty screens, one sleeping cat", "Dois ecrãs vazios, um gato a dormir"),
      t(
        "Hi!\n\nTwo of the four are done. The cat sleeps when nobody is in the room and opens one eye when your partner joins.\n\nToo much?\n\nNoor",
        "Olá!\n\nDois dos quatro estão feitos. O gato dorme quando não há ninguém na sala e abre um olho quando o teu par entra.\n\nÉ demais?\n\nNoor",
      ),
    ),
    mail(
      "studio",
      "INBOX",
      46,
      "signs",
      ["Dunlin Print Room", "perrin@print.example.com"],
      30 * HOUR,
      seen,
      t("Eleven signs, ready on Friday", "Onze placas, prontas na sexta"),
      t(
        "The eleven QR signs are printed on aluminum and dry by Friday.\n\nThe list is attached. Please check the names of the stops: we cannot unprint metal.\n\nPerrin",
        "As onze placas QR estão impressas em alumínio e secam até sexta.\n\nA lista segue em anexo. Confirma os nomes das paragens: metal não se desimprime.\n\nPerrin",
      ),
      {
        attachments: [
          {
            name: t("signs.csv", "placas.csv"),
            type: "text/csv",
            content: t(
              "stop,sign\nNorth pier,1\nGull rock,2\nOld harbor,3\nKelp bay,4\n",
              "paragem,placa\nCais norte,1\nRocha das gaivotas,2\nPorto velho,3\nBaía das algas,4\n",
            ),
          },
        ],
      },
    ),
    mail(
      "studio",
      "INBOX",
      45,
      "letter-37",
      [t("The Slow Web Letter", "Carta da Web Lenta"), "letter@newsletter.example.com"],
      2 * DAY,
      seen,
      t("Issue 37: pages that wait for you", "N.º 37: páginas que esperam por ti"),
      t(
        "This week: a library that answers by post, and a clock with no numbers.",
        "Esta semana: uma biblioteca que responde por carta e um relógio sem números.",
      ),
      {
        html: `<img src="https://newsletter.example.com/open.gif" width="1" height="1" alt=""><h1>${t("Pages that wait for you", "Páginas que esperam por ti")}</h1><p>${t("This week: a library that answers by post, and a clock with no numbers.", "Esta semana: uma biblioteca que responde por carta e um relógio sem números.")}</p><p><img src="https://newsletter.example.com/header.jpg" width="560" alt="${t("A reading room", "Uma sala de leitura")}"></p><p><a href="https://newsletter.example.com/37">${t("Read the whole letter", "Ler a carta toda")}</a></p><script>document.title = "not in this mailbox"</script>`,
      },
    ),
    mail(
      "studio",
      "INBOX",
      44,
      "hosting",
      ["Hosting", "billing@hosting.example.com"],
      3 * DAY,
      seen,
      t("Your invoice for this month: €18.40", "A tua fatura deste mês: 18,40 €"),
      t(
        "Two small servers, one backup volume. Nothing to do: it is paid by direct debit.",
        "Dois servidores pequenos, um volume de cópias. Não há nada a fazer: é pago por débito direto.",
      ),
      {
        attachments: [
          {
            name: t("invoice.pdf", "fatura.pdf"),
            type: "application/pdf",
            content: pdf(t("Invoice: EUR 18.40", "Fatura: 18,40 EUR")),
          },
        ],
      },
    ),
    mail(
      "studio",
      "INBOX",
      43,
      "pots",
      ["Oona Fairweather", "oona@example.com"],
      2 * DAY + 4 * HOUR,
      seen,
      t("The fern forgave me", "O feto perdoou-me"),
      t(
        "Dear Robin,\n\nAfter our call I watered nothing for six days. The fern looks better than in spring.\n\nPerhaps your app should tell people to stop.\n\nOona",
        "Caro Robin,\n\nDepois da nossa chamada estive seis dias sem regar nada. O feto está melhor do que na primavera.\n\nTalvez a tua aplicação deva dizer às pessoas para parar.\n\nOona",
      ),
    ),
    mail(
      "clients",
      "Sent",
      61,
      "sent-selma",
      owner,
      5 * DAY - HOUR,
      seen,
      t("Thank you for the tour", "Obrigado pela visita"),
      t(
        "Dear Selma,\n\nThank you for the afternoon under the dome. You will have numbers by Wednesday.\n\nRobin",
        "Cara Selma,\n\nObrigado pela tarde debaixo da cúpula. Terá números até quarta.\n\nRobin",
      ),
      { to: "selma@observatory.example.com" },
    ),
    mail(
      "studio",
      "Sent",
      30,
      "sent-noor",
      owner,
      25 * HOUR,
      seen,
      t("Re: Two empty screens, one sleeping cat", "Re: Dois ecrãs vazios, um gato a dormir"),
      t("Not too much. Keep the eye.\n\nRobin", "Não é demais. Fica o olho.\n\nRobin"),
      { to: "noor@example.com" },
    ),
    mail(
      "clients",
      "Archive",
      20,
      "archived-edmund",
      ["Edmund Marl", "edmund@museum.example.com"],
      12 * DAY,
      seen,
      t("Purchase number for the second stage", "Número de compromisso da segunda fase"),
      t(
        "The number is 2207-B. Please put it on the invoice, or it will wander through three offices.\n\nEdmund",
        "O número é 2207-B. Põe-no na fatura, senão passeia por três gabinetes.\n\nEdmund",
      ),
    ),
    mail(
      "studio",
      "Junk",
      9,
      "prize",
      [t("Prize office", "Gabinete de prémios"), "winner@prize.example.com"],
      4 * DAY,
      seen,
      t("You have won a lighthouse", "Ganhaste um farol"),
      t("Send us your keys to collect it.", "Envia-nos as chaves para o levantar."),
    ),
  ];
}

export const MAIL_FOLDERS = [
  { path: "INBOX", specialUse: "\\Inbox" },
  { path: "Drafts", specialUse: "\\Drafts" },
  { path: "Sent", specialUse: "\\Sent" },
  { path: "Archive", specialUse: "\\Archive" },
  { path: "Junk", specialUse: "\\Junk" },
  { path: "Trash", specialUse: "\\Trash" },
] as const;

/* ---------------------------------------- tables around the mail ---------------------------------------- */

export function mailTagRows({ t, ago }: SeedContext): Row[] {
  const tags: [string, string, string][] = [
    ["answer", "Answer today", "Responder hoje"],
    ["money", "Money", "Dinheiro"],
    ["new", "New work", "Trabalho novo"],
  ];
  return tags.map(([key, en, pt]) =>
    seedRow("mail_tags", {
      id: seedId(`mail-tag:${key}`),
      name: t(en, pt),
      created_at: ago(50 * DAY),
    }),
  );
}

export function mailMessageTagRows(context: SeedContext): Row[] {
  const byId = new Map(demoMessages(context).map((m) => [m.id, m]));
  const links: [string, string][] = [
    ["order-1187@bakery.example.com", "answer"],
    ["timetable-ok@example.com", "answer"],
    ["campsite-map@example.com", "new"],
    ["hosting@example.com", "money"],
  ];
  return links.flatMap(([id, tag]) => {
    const message = byId.get(id);
    if (message === undefined) return [];
    return [
      seedRow("mail_message_tags", {
        account_id: accountId(message.account),
        message_id: `<${id}>`,
        tag_id: seedId(`mail-tag:${tag}`),
        mailbox: message.folder,
        uid: message.uid,
        from_name: message.from[0],
        from_addr: message.from[1],
        subject: message.subject,
        sent_at: message.date,
        created_at: context.ago(30),
      }),
    ];
  });
}

export function mailRuleRows({ t, ago }: SeedContext): Row[] {
  const rules: [
    string,
    string,
    string,
    Record<string, string | boolean>,
    Record<string, string | boolean>,
  ][] = [
    [
      "invoices",
      "Invoices",
      "Faturas",
      { subject_contains: t("invoice", "fatura") },
      { tag_id: seedId("mail-tag:money") },
    ],
    [
      "letter",
      "The weekly letter is not urgent",
      "A carta semanal não é urgente",
      { from_contains: "newsletter.example.com" },
      { mark_read: true },
    ],
  ];
  return rules.map(([key, en, pt, when, then], index) =>
    seedRow("mail_rules", {
      id: seedId(`mail-rule:${key}`),
      name: t(en, pt),
      enabled: true,
      match: "all",
      mark_read: false,
      sort_order: index,
      ...when,
      ...then,
      created_at: ago(40 * DAY),
      updated_at: ago(40 * DAY),
    }),
  );
}
