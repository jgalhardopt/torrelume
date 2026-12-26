import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MailAccount, MessageDetail, MessageSummary } from "@/lib/mail/types";

const actions = {
  createMailAccount: vi.fn(),
  updateMailAccount: vi.fn(),
  deleteMailAccount: vi.fn(),
  testMailConnection: vi.fn(),
  getUnifiedInbox: vi.fn(),
  getMessage: vi.fn(),
  setMessageFlags: vi.fn(),
  moveMailMessage: vi.fn(),
  showRemoteImages: vi.fn(),
  createTaskFromEmail: vi.fn(),
  getDrafts: vi.fn(),
  openDraft: vi.fn(),
  listMailboxesAction: vi.fn(),
};
vi.mock("@/actions/mail", () => actions);

const tagActions = {
  listMailTags: vi.fn(async (): Promise<unknown> => ({ ok: true, tags: [] })),
  createMailTag: vi.fn(),
  renameMailTag: vi.fn(),
  deleteMailTag: vi.fn(),
  tagMessage: vi.fn(),
  untagMessage: vi.fn(),
  tagsForMessages: vi.fn(async (): Promise<unknown> => ({ ok: true, byMessage: {} })),
  listTaggedMessages: vi.fn(),
  locateTaggedMessage: vi.fn(),
};
vi.mock("@/actions/mail-tags", () => tagActions);

const ruleActions = {
  listMailRules: vi.fn(async (): Promise<unknown> => ({ ok: true, rules: [] })),
  saveMailRule: vi.fn(),
  setMailRuleEnabled: vi.fn(),
  deleteMailRule: vi.fn(),
  reorderMailRules: vi.fn(),
  runMailRulesNow: vi.fn(async (): Promise<unknown> => ({
    ok: true,
    counts: { accounts: 0, messages: 0, tagged: 0, read: 0, moved: 0, failed: 0 },
  })),
  applyMailRuleToExisting: vi.fn(),
};
vi.mock("@/actions/mail-rules", () => ruleActions);

const PROJECT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROJECT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const linkActions = {
  listPickerProjects: vi.fn(async (): Promise<unknown> => ({
    ok: true,
    projects: [
      { id: PROJECT_A, name: "Fennimoor" },
      { id: PROJECT_B, name: "Sampleflow" },
    ],
  })),
  suggestProjectsForEmail: vi.fn(async (): Promise<unknown> => ({
    ok: true,
    projects: [],
    contacts: [],
  })),
  listEmailLinks: vi.fn(async (): Promise<unknown> => ({ ok: true, links: [] })),
  linkEmailToProject: vi.fn(),
  unlinkEmail: vi.fn(),
  locateLinkedEmail: vi.fn(),
};
vi.mock("@/actions/crm-links", () => linkActions);

const outboxActions = {
  listScheduled: vi.fn(),
  sendScheduledNow: vi.fn(),
  cancelScheduled: vi.fn(),
  editScheduled: vi.fn(),
  getScheduleWarning: vi.fn(async (): Promise<unknown> => ({ ok: true, warning: null })),
};
vi.mock("@/actions/mail-outbox", () => outboxActions);

const { AccountForm } = await import("./AccountForm");
const { InboxList, messageKey } = await import("./InboxList");
const { MessageView, attachmentUrl } = await import("./MessageView");
const { Composer } = await import("./Composer");
const { draftFor, splitAddresses } = await import("./draft");

const ACCOUNT: MailAccount = {
  id: "11111111-1111-4111-8111-111111111111",
  label: "Studio",
  email: "alex@example.com",
  imapHost: "imap.hostinger.com",
  imapPort: 993,
  imapTls: true,
  smtpHost: "smtp.hostinger.com",
  smtpPort: 465,
  smtpTls: true,
  username: "alex@example.com",
  appendSent: true,
  sortOrder: 0,
  hasPassword: true,
  signatureHtml: null,
  fromName: null,
};

const MESSAGE: MessageDetail = {
  accountId: ACCOUNT.id,
  mailbox: "INBOX",
  uid: 42,
  messageId: "<abc@example.com>",
  inReplyTo: null,
  references: ["<root@example.com>"],
  from: [{ name: "Maria", address: "maria@example.com" }],
  to: [{ name: "", address: "alex@example.com" }],
  cc: [{ name: "", address: "tomas@example.com" }],
  bcc: [],
  replyTo: [],
  subject: "Orçamento",
  date: "2026-12-07T10:00:00.000Z",
  seen: true,
  flagged: false,
  text: "Segue o orçamento.",
  sanitizedHtml: '<p>Olá</p><img alt="logo" data-remote-src="https://img.example.com/a.png">',
  attachments: [
    {
      index: 0,
      filename: "orçamento.pdf",
      contentType: "application/pdf",
      size: 2048,
      contentId: null,
      inline: false,
    },
    {
      index: 1,
      filename: "logo.png",
      contentType: "image/png",
      size: 100,
      contentId: "logo",
      inline: true,
    },
  ],
  remoteImageCount: 1,
};

beforeEach(() => {
  vi.resetAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AccountForm", () => {
  it("starts with no provider chosen; a preset fills the servers and the account is saved", async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    actions.createMailAccount.mockResolvedValue({ ok: true, account: ACCOUNT });
    render(<AccountForm onSaved={onSaved} onCancel={() => {}} />);

    expect(screen.getByLabelText("Servidor IMAP")).toHaveValue("");
    await user.click(screen.getByRole("button", { name: /Hostinger/ }));
    expect(screen.getByLabelText("Servidor IMAP")).toHaveValue("imap.hostinger.com");
    await user.type(screen.getByLabelText("Nome da conta"), "Studio");
    await user.type(screen.getByLabelText("Endereço de email"), "alex@example.com");
    // The username follows the address until it is edited.
    expect(screen.getByLabelText("Utilizador")).toHaveValue("alex@example.com");
    await user.type(screen.getByLabelText("Palavra-passe"), "s3gredo");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(ACCOUNT));
    expect(actions.createMailAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        label: "Studio",
        imapHost: "imap.hostinger.com",
        smtpPort: 465,
        password: "s3gredo",
      }),
    );
  });

  it("the Gmail preset fills Gmail's servers, turns off the Sent copy and explains the app password", async () => {
    const user = userEvent.setup();
    render(<AccountForm onSaved={() => {}} onCancel={() => {}} />);
    await user.click(screen.getByRole("button", { name: /Gmail/ }));
    expect(screen.getByLabelText("Servidor SMTP")).toHaveValue("smtp.gmail.com");
    expect(screen.getByTestId("gmail-note")).toHaveTextContent("verificação em dois passos");
    expect(screen.getByTestId("gmail-note")).toHaveTextContent("palavra-passe de aplicação");
    expect(
      screen.getByRole("checkbox", { name: /cópia das mensagens enviadas/ }),
    ).not.toBeChecked();
  });

  it.each([
    ["iCloud", "imap.mail.me.com", "smtp.mail.me.com", "587", "icloud-note", "específica de app"],
    ["Fastmail", "imap.fastmail.com", "smtp.fastmail.com", "465", "fastmail-note", "aplicação"],
    ["Outlook", "outlook.office365.com", "smtp-mail.outlook.com", "587", "outlook-note", "OAuth"],
  ])(
    "the %s preset fills its servers and says what it asks for",
    async (name, imap, smtp, port, note, says) => {
      const user = userEvent.setup();
      render(<AccountForm onSaved={() => {}} onCancel={() => {}} />);
      await user.click(screen.getByRole("button", { name }));
      expect(screen.getByLabelText("Servidor IMAP")).toHaveValue(imap);
      expect(screen.getByLabelText("Servidor SMTP")).toHaveValue(smtp);
      expect(screen.getByLabelText("Porta SMTP")).toHaveValue(port);
      // 587 is never sent in the clear: STARTTLS is required.
      expect(screen.getByLabelText("Segurança SMTP")).toHaveValue(
        port === "587" ? "starttls" : "tls",
      );
      expect(screen.getByTestId(note)).toHaveTextContent(says);
    },
  );

  it("asks for a password before saving a new account", async () => {
    const user = userEvent.setup();
    render(<AccountForm onSaved={() => {}} onCancel={() => {}} />);
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    expect(await screen.findByText("Indique a palavra-passe.")).toBeInTheDocument();
    expect(actions.createMailAccount).not.toHaveBeenCalled();
  });

  it("Testar ligação reports IMAP and SMTP separately", async () => {
    const user = userEvent.setup();
    actions.testMailConnection.mockResolvedValue({
      ok: true,
      check: {
        imap: { ok: true },
        smtp: {
          ok: false,
          code: "auth_failed",
          message: "Utilizador ou palavra-passe recusados pelo servidor.",
        },
      },
    });
    render(<AccountForm onSaved={() => {}} onCancel={() => {}} />);
    await user.type(screen.getByLabelText("Palavra-passe"), "x");
    await user.click(screen.getByRole("button", { name: "Testar ligação" }));
    const check = await screen.findByTestId("connection-check");
    expect(check).toHaveTextContent("IMAP (receber): ligação e autenticação aceites");
    expect(check).toHaveTextContent("SMTP (enviar): Utilizador ou palavra-passe recusados");
    expect(actions.testMailConnection).toHaveBeenCalledWith(
      expect.objectContaining({ password: "x" }),
    );
  });

  it("editing: tests the saved account as it is, and keeps the stored password when empty", async () => {
    const user = userEvent.setup();
    actions.testMailConnection.mockResolvedValue({
      ok: true,
      check: { imap: { ok: true }, smtp: { ok: true } },
    });
    actions.updateMailAccount.mockResolvedValue({ ok: true, account: ACCOUNT });
    render(<AccountForm account={ACCOUNT} onSaved={() => {}} onCancel={() => {}} />);
    expect(screen.getByLabelText("Palavra-passe")).toHaveValue("");
    await user.click(screen.getByRole("button", { name: "Testar ligação" }));
    expect(actions.testMailConnection).toHaveBeenCalledWith({ accountId: ACCOUNT.id });
    await user.clear(screen.getByLabelText("Nome da conta"));
    await user.type(screen.getByLabelText("Nome da conta"), "Trabalho");
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(actions.updateMailAccount).toHaveBeenCalledWith(
        ACCOUNT.id,
        expect.objectContaining({ label: "Trabalho", password: "" }),
      ),
    );
  });
});

const SUMMARY: MessageSummary = {
  accountId: ACCOUNT.id,
  mailbox: "INBOX",
  uid: 42,
  messageId: null,
  from: [{ name: "Maria", address: "maria@example.com" }],
  to: [],
  subject: "Orçamento",
  date: null,
  receivedAt: "2026-12-07T10:00:00.000Z",
  seen: false,
  flagged: true,
  hasAttachments: true,
};

describe("InboxList", () => {
  it("shows unread in bold, the flag, the account and a pt-PT date; selecting calls back", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <InboxList
        messages={[SUMMARY, { ...SUMMARY, uid: 41, seen: true, flagged: false, subject: "" }]}
        accountLabels={{ [ACCOUNT.id]: "Studio" }}
        selectedKey={null}
        onSelect={onSelect}
        hasMore
        loadingMore={false}
        onLoadMore={() => {}}
      />,
    );
    const rows = within(screen.getByRole("list", { name: "Mensagens" })).getAllByRole("button");
    expect(rows[0]).toHaveAttribute("data-unread", "true");
    expect(rows[0]).toHaveTextContent("Não lida.");
    expect(rows[0]).toHaveTextContent("Sinalizada");
    expect(rows[0]).toHaveTextContent("Studio");
    expect(rows[0]).toHaveTextContent("7 dez");
    expect(rows[1]).not.toHaveAttribute("data-unread");
    expect(rows[1]).toHaveTextContent("(sem assunto)");
    await user.click(rows[0]!);
    expect(onSelect).toHaveBeenCalledWith(SUMMARY);
    expect(screen.getByRole("button", { name: "Carregar mais" })).toBeInTheDocument();
    expect(messageKey(SUMMARY)).toBe(`${ACCOUNT.id}:INBOX:42`);
  });
});

function renderMessage(message: MessageDetail = MESSAGE) {
  const props = {
    onBack: vi.fn(),
    onCompose: vi.fn(),
    onMoved: vi.fn(),
    onFlagsChanged: vi.fn(),
  };
  render(<MessageView message={message} accountLabel="Studio" {...props} />);
  return props;
}

describe("MessageView", () => {
  it("renders the HTML only in a sandboxed srcdoc frame, without scripts or same-origin", () => {
    renderMessage();
    const frame = screen.getByTitle("Conteúdo da mensagem");
    expect(frame.tagName).toBe("IFRAME");
    const sandbox = frame.getAttribute("sandbox") ?? "";
    expect(sandbox).not.toContain("allow-scripts");
    expect(sandbox).not.toContain("allow-same-origin");
    expect(sandbox).not.toContain("allow-forms");
    expect(frame).not.toHaveAttribute("src");
    expect(frame.getAttribute("srcdoc")).toContain("<p>Olá</p>");
    expect(frame.getAttribute("srcdoc")).toContain(
      'data-remote-src="https://img.example.com/a.png"',
    );
  });

  it("holds remote images behind a bar; Mostrar imagens swaps in the server's inlined body", async () => {
    const user = userEvent.setup();
    actions.showRemoteImages.mockResolvedValue({
      ok: true,
      html: '<p>Olá</p><img alt="logo" src="data:image/png;base64,AAAA">',
      remoteImageCount: 0,
      loaded: 1,
    });
    renderMessage();
    expect(screen.getByTestId("images-bar")).toHaveTextContent("Uma imagem remota foi bloqueada.");
    await user.click(screen.getByRole("button", { name: "Mostrar imagens" }));
    await waitFor(() => expect(screen.queryByTestId("images-bar")).not.toBeInTheDocument());
    expect(actions.showRemoteImages).toHaveBeenCalledWith({
      accountId: ACCOUNT.id,
      mailbox: "INBOX",
      uid: 42,
    });
    expect(screen.getByTitle("Conteúdo da mensagem").getAttribute("srcdoc")).toContain(
      "data:image/png;base64,AAAA",
    );
  });

  it("shows plain text outside any frame, and lists only the real attachments as downloads", () => {
    renderMessage({ ...MESSAGE, sanitizedHtml: null, remoteImageCount: 0 });
    expect(screen.queryByTitle("Conteúdo da mensagem")).not.toBeInTheDocument();
    expect(screen.queryByTestId("images-bar")).not.toBeInTheDocument();
    expect(screen.getByText("Segue o orçamento.")).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "orçamento.pdf" });
    expect(link).toHaveAttribute("href", attachmentUrl(MESSAGE, 0));
    expect(link.getAttribute("href")).toMatch(/^\/api\/mail\/attachment\?account=.+&index=0$/);
    expect(screen.queryByRole("link", { name: "logo.png" })).not.toBeInTheDocument();
  });

  it("runs the actions: compose modes, archive, delete, unread, flag, task", async () => {
    const user = userEvent.setup();
    actions.moveMailMessage.mockResolvedValue({ ok: true, destination: "Archive" });
    actions.setMessageFlags.mockResolvedValue({ ok: true });
    actions.createTaskFromEmail.mockResolvedValue({ ok: true, id: "t1" });
    const props = renderMessage();
    const ref = { accountId: ACCOUNT.id, mailbox: "INBOX", uid: 42 };

    await user.click(screen.getByRole("button", { name: "Responder" }));
    await user.click(screen.getByRole("button", { name: "Responder a todos" }));
    await user.click(screen.getByRole("button", { name: "Reencaminhar" }));
    expect(props.onCompose.mock.calls.map((c) => c[0])).toEqual(["reply", "replyAll", "forward"]);

    await user.click(screen.getByRole("button", { name: "Arquivar" }));
    await waitFor(() => expect(props.onMoved).toHaveBeenCalledWith(ref));
    expect(actions.moveMailMessage).toHaveBeenCalledWith(ref, "archive");

    await user.click(screen.getByRole("button", { name: "Apagar" }));
    await waitFor(() => expect(actions.moveMailMessage).toHaveBeenCalledWith(ref, "trash"));

    await user.click(screen.getByRole("button", { name: "Marcar como não lida" }));
    await waitFor(() => expect(props.onFlagsChanged).toHaveBeenCalledWith(ref, { seen: false }));

    await user.click(screen.getByRole("button", { name: "Sinalizar" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Retirar sinalização" })).toHaveAttribute(
        "aria-pressed",
        "true",
      ),
    );

    // The task goes through the project picker; "Triagem" is the no-project choice.
    await user.click(screen.getByRole("button", { name: "Criar tarefa a partir deste email" }));
    const form = await screen.findByRole("form", { name: "Criar tarefa" });
    await within(form).findByLabelText("Projeto da tarefa");
    await user.click(within(form).getByRole("button", { name: "Criar tarefa" }));
    await waitFor(() => expect(actions.createTaskFromEmail).toHaveBeenCalledWith(ref, null));
  });
});

describe("MessageView projects", () => {
  const ref = { accountId: ACCOUNT.id, mailbox: "INBOX", uid: 42 };
  const suggestion = {
    id: PROJECT_B,
    name: "Sampleflow",
    reason: "contact",
    via: "Maria",
    primary: true,
    updated_at: "2026-12-01T00:00:00Z",
  };

  it("suggests the sender's project first and links the email to it", async () => {
    const user = userEvent.setup();
    linkActions.suggestProjectsForEmail.mockResolvedValueOnce({
      ok: true,
      projects: [suggestion],
      contacts: [],
    });
    linkActions.linkEmailToProject.mockResolvedValue({ ok: true, id: "i1", created: true });
    renderMessage();
    await user.click(screen.getByRole("button", { name: "Associar a projeto" }));
    const form = await screen.findByRole("form", { name: "Associar a projeto" });
    const select = await within(form).findByLabelText("Associar a projeto");
    expect(select).toHaveValue(PROJECT_B);
    expect(within(select).getByRole("option", { name: "Sampleflow (Maria)" })).toBeInTheDocument();
    expect(linkActions.suggestProjectsForEmail).toHaveBeenCalledWith({
      from: "maria@example.com",
      recipients: ["alex@example.com", "tomas@example.com"],
    });
    linkActions.listEmailLinks.mockResolvedValueOnce({
      ok: true,
      links: [{ interaction_id: "i1", project_id: PROJECT_B, project_name: "Sampleflow" }],
    });
    await user.click(within(form).getByRole("button", { name: "Associar" }));
    await waitFor(() =>
      expect(linkActions.linkEmailToProject).toHaveBeenCalledWith(ref, PROJECT_B),
    );
    expect(await screen.findByTestId("message-projects")).toHaveTextContent("Sampleflow");
  });

  it("shows the links and unlinks one", async () => {
    const user = userEvent.setup();
    linkActions.listEmailLinks.mockResolvedValueOnce({
      ok: true,
      links: [{ interaction_id: "i9", project_id: PROJECT_A, project_name: "Fennimoor" }],
    });
    linkActions.unlinkEmail.mockResolvedValue({ ok: true });
    renderMessage();
    expect(linkActions.listEmailLinks).toHaveBeenCalledWith("<abc@example.com>");
    await user.click(await screen.findByRole("button", { name: "Desassociar de Fennimoor" }));
    await waitFor(() => expect(linkActions.unlinkEmail).toHaveBeenCalledWith("i9"));
    await waitFor(() => expect(screen.queryByTestId("message-projects")).not.toBeInTheDocument());
  });

  it("files a task in the suggested project", async () => {
    const user = userEvent.setup();
    linkActions.suggestProjectsForEmail.mockResolvedValueOnce({
      ok: true,
      projects: [suggestion],
      contacts: [],
    });
    actions.createTaskFromEmail.mockResolvedValue({ ok: true, id: "t2" });
    renderMessage();
    await user.click(screen.getByRole("button", { name: "Criar tarefa a partir deste email" }));
    const form = await screen.findByRole("form", { name: "Criar tarefa" });
    await waitFor(() =>
      expect(within(form).getByLabelText("Projeto da tarefa")).toHaveValue(PROJECT_B),
    );
    await user.click(within(form).getByRole("button", { name: "Criar tarefa" }));
    await waitFor(() => expect(actions.createTaskFromEmail).toHaveBeenCalledWith(ref, PROJECT_B));
  });
});

describe("draftFor", () => {
  it("prefills a reply, a reply to all and a forward", () => {
    const reply = draftFor("reply", [ACCOUNT], MESSAGE);
    expect(reply).toMatchObject({
      accountId: ACCOUNT.id,
      to: "maria@example.com",
      cc: "",
      subject: "Re: Orçamento",
      inReplyTo: "<abc@example.com>",
      references: ["<root@example.com>", "<abc@example.com>"],
    });
    // ADR-0028: the original travels apart from what the owner writes; the server quotes it.
    expect(reply.html).toBe("");
    expect(reply.quote).toMatchObject({
      kind: "reply",
      text: expect.stringContaining("Segue o orçamento."),
    });
    expect(reply.quote?.intro).toMatch(/escreveu:$/);

    expect(draftFor("replyAll", [ACCOUNT], MESSAGE).cc).toBe("tomas@example.com");

    const fwd = draftFor("forward", [ACCOUNT], MESSAGE);
    expect(fwd).toMatchObject({ to: "", subject: "Fwd: Orçamento" });
    expect(fwd.quote?.kind).toBe("forward");
    expect(fwd.quote?.intro).toContain("Mensagem reencaminhada");
    expect(fwd.forward).toEqual({
      mailbox: "INBOX",
      uid: 42,
      attachments: [{ index: 0, filename: "orçamento.pdf" }],
    });
    expect(splitAddresses("a@x.example, b@y.example; c@z.example\n")).toEqual([
      "a@x.example",
      "b@y.example",
      "c@z.example",
    ]);
  });
});

describe("Composer", () => {
  it("sends to /api/mail/send as multipart with the attachments and the forward", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, messageId: "<m>", appended: true }), {
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const onSent = vi.fn();
    render(
      <Composer
        mode="forward"
        accounts={[ACCOUNT]}
        initial={draftFor("forward", [ACCOUNT], MESSAGE)}
        onClose={() => {}}
        onSent={onSent}
      />,
    );
    await user.type(screen.getByLabelText("Para"), "clara@example.com, tomas@example.com");
    await user.click(screen.getByRole("button", { name: "Adicionar Cc e Bcc" }));
    await user.type(screen.getByLabelText("Bcc"), "eu@example.com");
    await user.upload(
      screen.getByLabelText("Anexos (até 20 MB no total)"),
      new File(["abc"], "nota.txt", { type: "text/plain" }),
    );
    expect(screen.getByRole("checkbox", { name: "orçamento.pdf" })).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Enviar" }));

    await waitFor(() => expect(onSent).toHaveBeenCalledWith("Mensagem enviada."));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/mail/send");
    expect(init.method).toBe("POST");
    const form = init.body as FormData;
    expect(JSON.parse(String(form.get("message")))).toMatchObject({
      accountId: ACCOUNT.id,
      to: ["clara@example.com", "tomas@example.com"],
      bcc: ["eu@example.com"],
      subject: "Fwd: Orçamento",
      forward: { mailbox: "INBOX", uid: 42, attachments: [0] },
    });
    expect((form.getAll("files")[0] as File).name).toBe("nota.txt");
  });

  it("ADR-0028: sends the editor's HTML, the quote apart, and the signature only while ticked", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, messageId: "<m>", appended: true }), {
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const signed = { ...ACCOUNT, signatureHtml: "<p>Alex Morgan</p>" };
    render(
      <Composer
        mode="reply"
        accounts={[signed]}
        initial={draftFor("reply", [signed], MESSAGE)}
        onClose={() => {}}
        onSent={() => {}}
      />,
    );
    expect(screen.getByTestId("composer-signature")).toHaveTextContent("Alex Morgan");
    expect(screen.getByTestId("composer-quote")).toHaveTextContent("Segue o orçamento.");
    await user.click(screen.getByRole("button", { name: "Enviar" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const first = JSON.parse(
      String(
        (fetchMock.mock.calls[0]?.[1] as RequestInit).body instanceof FormData
          ? ((fetchMock.mock.calls[0]?.[1] as RequestInit).body as FormData).get("message")
          : "",
      ),
    );
    expect(first).toMatchObject({ signature: true, quote: { kind: "reply" }, text: "" });
    expect(typeof first.html).toBe("string");

    await user.click(screen.getByRole("checkbox", { name: /Incluir a assinatura/ }));
    expect(screen.queryByText("Alex Morgan")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Enviar" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const second = JSON.parse(
      String(((fetchMock.mock.calls[1]?.[1] as RequestInit).body as FormData).get("message")),
    );
    expect(second.signature).toBe(false);
  });

  it("says which recipients the server refused when the rest went out", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            ok: true,
            messageId: "<m>",
            appended: true,
            rejected: ["nobody@example.com"],
          }),
          { headers: { "content-type": "application/json" } },
        ),
      ),
    );
    const onSent = vi.fn();
    render(
      <Composer
        mode="new"
        accounts={[ACCOUNT]}
        initial={draftFor("new", [ACCOUNT])}
        onClose={() => {}}
        onSent={onSent}
      />,
    );
    await user.type(screen.getByLabelText("Para"), "clara@example.com, nobody@example.com");
    await user.click(screen.getByRole("button", { name: "Enviar" }));
    await waitFor(() =>
      expect(onSent).toHaveBeenCalledWith(
        "Mensagem enviada, mas o servidor recusou: nobody@example.com.",
      ),
    );
  });

  it("refuses to send with no recipient and shows the server's error", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: false,
          error: { code: "internal_error", message: "Sem ligação ao servidor de correio." },
        }),
        { status: 502 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(
      <Composer
        mode="new"
        accounts={[ACCOUNT]}
        initial={draftFor("new", [ACCOUNT])}
        onClose={() => {}}
        onSent={() => {}}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Enviar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Indique pelo menos um destinatário.",
    );
    expect(fetchMock).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText("Para"), "clara@example.com");
    await user.click(screen.getByRole("button", { name: "Enviar" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("Sem ligação ao servidor de correio."),
    );
  });
});

describe("MailPanel", () => {
  it("lists the inbox after paint, opens a message, goes back; failed accounts get their own line", async () => {
    const { MailPanel } = await import("./MailPanel");
    const user = userEvent.setup();
    actions.getUnifiedInbox.mockResolvedValue({
      ok: true,
      messages: [SUMMARY],
      cursors: { [ACCOUNT.id]: null },
      errors: [
        {
          accountId: "x",
          label: "Gmail",
          code: "timeout",
          message: "O servidor de correio não respondeu a tempo.",
        },
      ],
      missing: [],
    });
    actions.getMessage.mockResolvedValue({ ok: true, message: { ...MESSAGE, seen: true } });
    render(<MailPanel initialAccounts={[ACCOUNT]} />);

    const list = await screen.findByRole("list", { name: "Mensagens" });
    expect(
      screen.getByText(/Gmail: O servidor de correio não respondeu a tempo/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Carregar mais" })).not.toBeInTheDocument();
    await user.click(within(list).getByRole("button"));
    expect(await screen.findByTitle("Conteúdo da mensagem")).toBeInTheDocument();
    expect(within(list).getByRole("button")).not.toHaveAttribute("data-unread");

    await user.click(screen.getByRole("button", { name: "← Voltar à lista" }));
    expect(screen.queryByTitle("Conteúdo da mensagem")).not.toBeInTheDocument();
    expect(screen.getByText("Nenhuma mensagem aberta")).toBeInTheDocument();
  });

  it("Carregar mais keeps what changed meanwhile, and gives way to a refresh", async () => {
    const { MailPanel } = await import("./MailPanel");
    const user = userEvent.setup();
    const page = (messages: MessageSummary[], next: number | null) => ({
      ok: true,
      messages,
      cursors: { [ACCOUNT.id]: next },
      errors: [],
      missing: [],
    });
    const older = { ...SUMMARY, uid: 7, subject: "Antiga" };
    actions.getMessage.mockResolvedValue({ ok: true, message: { ...MESSAGE, seen: true } });
    actions.getUnifiedInbox.mockResolvedValueOnce(page([SUMMARY], 40));
    render(<MailPanel initialAccounts={[ACCOUNT]} />);
    const list = await screen.findByRole("list", { name: "Mensagens" });

    // The message is opened (read) while the older page is on its way.
    let answer: (value: unknown) => void = () => {};
    actions.getUnifiedInbox.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await user.click(await screen.findByRole("button", { name: "Carregar mais" }));
    await user.click(within(list).getByRole("button", { name: /Orçamento/ }));
    await screen.findByTitle("Conteúdo da mensagem");
    answer(page([older], 5));
    expect(await screen.findByText("Antiga")).toBeInTheDocument();
    expect(within(list).getByRole("button", { name: /Orçamento/ })).not.toHaveAttribute(
      "data-unread",
    );

    // A refresh that lands first wins over the page asked for before it.
    actions.getUnifiedInbox.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await user.click(await screen.findByRole("button", { name: "Carregar mais" }));
    actions.getUnifiedInbox.mockResolvedValueOnce(
      page([{ ...SUMMARY, uid: 99, subject: "Nova" }], null),
    );
    await user.click(screen.getByRole("button", { name: "Atualizar" }));
    expect(await screen.findByText("Nova")).toBeInTheDocument();
    answer(page([{ ...SUMMARY, uid: 3, subject: "Fora de tempo" }], null));
    await waitFor(() => expect(screen.queryByText("A carregar…")).toBeNull());
    expect(screen.queryByText("Fora de tempo")).toBeNull();
    expect(screen.queryByText("Antiga")).toBeNull();
  });

  it("with no account, starts on the Adicionar conta form and never asks for the inbox", async () => {
    const { MailPanel } = await import("./MailPanel");
    render(<MailPanel initialAccounts={[]} />);
    expect(screen.getByRole("form", { name: "Adicionar conta" })).toBeInTheDocument();
    expect(actions.getUnifiedInbox).not.toHaveBeenCalled();
  });
});

describe("Composer drafts (ADR-0028 D3)", () => {
  const ok = (body: unknown) =>
    new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

  it("autosaves 5 s after typing stops, then replaces that copy on the next save", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(ok({ ok: true, mailbox: "Drafts", uid: 11, replacedOld: false }))
        .mockResolvedValueOnce(ok({ ok: true, mailbox: "Drafts", uid: 12, replacedOld: true }));
      vi.stubGlobal("fetch", fetchMock);
      render(
        <Composer
          mode="new"
          accounts={[ACCOUNT]}
          initial={draftFor("new", [ACCOUNT])}
          onClose={() => {}}
          onSent={() => {}}
        />,
      );
      await user.type(screen.getByLabelText("Assunto"), "Proposta");
      expect(fetchMock).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(5000);
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe("/api/mail/draft");
      const first = JSON.parse(String((init.body as FormData).get("message")));
      expect(first).toMatchObject({ accountId: ACCOUNT.id, subject: "Proposta", to: [] });
      expect(first).not.toHaveProperty("replaces");
      expect(await screen.findByText(/Rascunho guardado às/)).toBeInTheDocument();

      await user.type(screen.getByLabelText("Para"), "tomas@example.com");
      await vi.advanceTimersByTimeAsync(5000);
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      const second = JSON.parse(
        String(
          ((fetchMock.mock.calls[1] as [string, RequestInit])[1].body as FormData).get("message"),
        ),
      );
      expect(second.replaces).toEqual({ mailbox: "Drafts", uid: 11 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("no autosave once Enviar was pressed, even when the send outlasts the timer", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      let release: (r: Response) => void = () => {};
      const fetchMock = vi.fn(
        (url: string) =>
          new Promise<Response>((resolve) => {
            if (url === "/api/mail/send") release = resolve;
            else resolve(ok({ ok: true, mailbox: "Drafts", uid: 1, replacedOld: false }));
          }),
      );
      vi.stubGlobal("fetch", fetchMock);
      render(
        <Composer
          mode="new"
          accounts={[ACCOUNT]}
          initial={draftFor("new", [ACCOUNT])}
          onClose={() => {}}
          onSent={() => {}}
        />,
      );
      await user.type(screen.getByLabelText("Para"), "tomas@example.com");
      await user.click(screen.getByRole("button", { name: "Enviar" }));
      await vi.advanceTimersByTimeAsync(6000);
      release(ok({ ok: true, messageId: "<m>", appended: true, rejected: [] }));
      await vi.advanceTimersByTimeAsync(6000);
      expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(["/api/mail/send"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("an empty new message is never saved", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(
      <Composer
        mode="new"
        accounts={[ACCOUNT]}
        initial={draftFor("new", [ACCOUNT])}
        onClose={() => {}}
        onSent={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: "Guardar rascunho" })).toBeDisabled();
  });

  it("a continued draft: no signature added again, Descartar deletes the saved copy, Enviar names it", async () => {
    const user = userEvent.setup();
    const signed = { ...ACCOUNT, signatureHtml: "<p>Alex</p>" };
    const initial = {
      ...draftFor("new", [signed]),
      to: "tomas@example.com",
      subject: "Proposta",
      html: "<p>Texto</p><p>Alex</p>",
      draftRef: { mailbox: "Drafts", uid: 11 },
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValue(ok({ ok: true, messageId: "<m>", appended: true, rejected: [] }));
    vi.stubGlobal("fetch", fetchMock);
    const onSent = vi.fn();
    const { unmount } = render(
      <Composer
        mode="draft"
        accounts={[signed]}
        initial={initial}
        onClose={() => {}}
        onSent={onSent}
      />,
    );
    expect(screen.getByRole("heading", { name: "Rascunho" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /Incluir a assinatura/ })).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "Enviar" }));
    await waitFor(() => expect(onSent).toHaveBeenCalled());
    const sent = JSON.parse(
      String(
        ((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as FormData).get("message"),
      ),
    );
    expect(sent).toMatchObject({ draft: { mailbox: "Drafts", uid: 11 }, signature: false });
    unmount();

    const onClose = vi.fn();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    fetchMock.mockResolvedValue(ok({ ok: true }));
    render(
      <Composer
        mode="draft"
        accounts={[signed]}
        initial={initial}
        onClose={onClose}
        onSent={() => {}}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Descartar" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
    expect(url).toBe("/api/mail/draft");
    expect(init.method).toBe("DELETE");
    expect(JSON.parse(String(init.body))).toEqual({
      accountId: ACCOUNT.id,
      mailbox: "Drafts",
      uid: 11,
    });
  });
});

describe("MailPanel drafts (ADR-0028 D3)", () => {
  it("lists every account's drafts by recipient and continues one with its attachments", async () => {
    const { MailPanel } = await import("./MailPanel");
    const user = userEvent.setup();
    actions.getUnifiedInbox.mockResolvedValue({
      ok: true,
      messages: [],
      cursors: {},
      errors: [],
      missing: [],
    });
    const DRAFT: MessageSummary = {
      ...SUMMARY,
      mailbox: "Drafts",
      uid: 11,
      from: [{ name: "Alex", address: ACCOUNT.email }],
      to: [{ name: "Tomas", address: "tomas@example.com" }],
      subject: "Proposta",
    };
    actions.getDrafts.mockResolvedValue({ ok: true, drafts: [DRAFT], errors: [] });
    actions.openDraft.mockResolvedValue({
      ok: true,
      draft: {
        accountId: ACCOUNT.id,
        mailbox: "Drafts",
        uid: 11,
        to: "Tomas <tomas@example.com>",
        cc: "",
        bcc: "",
        subject: "Proposta",
        html: "<p>Meio escrito</p>",
        inReplyTo: null,
        references: [],
        attachments: [{ index: 0, filename: "plano.pdf", contentType: "application/pdf", size: 3 }],
      },
    });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, blob: async () => new Blob(["abc"]) });
    vi.stubGlobal("fetch", fetchMock);
    render(<MailPanel initialAccounts={[ACCOUNT]} />);

    await user.click(screen.getByRole("button", { name: "Rascunhos" }));
    const drafts = await screen.findByTestId("drafts-list");
    expect(within(drafts).getByText("Tomas")).toBeInTheDocument();
    await user.click(within(drafts).getByRole("button", { name: /Proposta/ }));

    expect(await screen.findByRole("heading", { name: "Rascunho" })).toBeInTheDocument();
    expect(screen.getByLabelText("Para")).toHaveValue("Tomas <tomas@example.com>");
    expect(screen.getByText("plano.pdf")).toBeInTheDocument();
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `/api/mail/attachment?account=${ACCOUNT.id}&mailbox=Drafts&uid=11&index=0`,
    );
  });
});

describe("MailPanel: a draft that opens late", () => {
  it("does not replace the message being written since", async () => {
    const { MailPanel } = await import("./MailPanel");
    const user = userEvent.setup();
    actions.getUnifiedInbox.mockResolvedValue({
      ok: true,
      messages: [],
      cursors: {},
      errors: [],
      missing: [],
    });
    actions.getDrafts.mockResolvedValue({
      ok: true,
      drafts: [{ ...SUMMARY, mailbox: "Drafts", uid: 11, subject: "Lento" }],
      errors: [],
    });
    let answer: (value: unknown) => void = () => {};
    actions.openDraft.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    render(<MailPanel initialAccounts={[ACCOUNT]} />);

    await user.click(screen.getByRole("button", { name: "Rascunhos" }));
    const drafts = await screen.findByTestId("drafts-list");
    await user.click(within(drafts).getByRole("button", { name: /Lento/ }));
    await user.click(screen.getByRole("button", { name: "Nova mensagem" }));
    await user.type(screen.getByLabelText("Assunto"), "O que estou a escrever");
    answer({
      ok: true,
      draft: {
        accountId: ACCOUNT.id,
        mailbox: "Drafts",
        uid: 11,
        to: "",
        cc: "",
        bcc: "",
        subject: "Lento",
        html: "",
        inReplyTo: null,
        references: [],
        attachments: [],
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByLabelText("Assunto")).toHaveValue("O que estou a escrever");
    expect(screen.queryByRole("heading", { name: "Rascunho" })).toBeNull();
    expect(screen.queryByText("A abrir o rascunho…")).toBeNull();
  });
});

describe("Tags (ADR-0028 D5)", () => {
  const TAG = { id: "22222222-2222-4222-8222-222222222222", name: "Cliente", count: 1 };
  const TAG2 = { id: "33333333-3333-4333-8333-333333333333", name: "Faturas", count: 0 };

  it("MessageTags: shows the applied tags, adds an existing one, creates a new one, removes one", async () => {
    const { MessageTags } = await import("./MessageTags");
    const user = userEvent.setup();
    const onChanged = vi.fn();
    const message = { ...MESSAGE, messageId: "<m1@example.com>" };
    tagActions.tagMessage.mockResolvedValue({ ok: true });
    tagActions.untagMessage.mockResolvedValue({ ok: true });
    tagActions.createMailTag.mockResolvedValue({
      ok: true,
      tag: { id: "44444444-4444-4444-8444-444444444444", name: "Obra", count: 0 },
    });
    render(
      <MessageTags message={message} tags={[TAG, TAG2]} applied={[TAG.id]} onChanged={onChanged} />,
    );

    expect(screen.getByTestId("message-tags")).toHaveTextContent("Cliente");
    await user.selectOptions(screen.getByLabelText("Etiquetar"), "Faturas");
    await waitFor(() =>
      expect(tagActions.tagMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          accountId: ACCOUNT.id,
          messageId: "<m1@example.com>",
          mailbox: message.mailbox,
          uid: message.uid,
        }),
        TAG2.id,
      ),
    );
    vi.spyOn(window, "prompt").mockReturnValue("Obra");
    await user.selectOptions(screen.getByLabelText("Etiquetar"), "Nova etiqueta…");
    await waitFor(() => expect(tagActions.createMailTag).toHaveBeenCalledWith("Obra"));
    await waitFor(() =>
      expect(tagActions.tagMessage).toHaveBeenLastCalledWith(
        expect.anything(),
        "44444444-4444-4444-8444-444444444444",
      ),
    );
    await user.click(screen.getByRole("button", { name: "Retirar a etiqueta Cliente" }));
    await waitFor(() =>
      expect(tagActions.untagMessage).toHaveBeenCalledWith(ACCOUNT.id, "<m1@example.com>", TAG.id),
    );
    expect(onChanged).toHaveBeenCalledTimes(3);
  });

  it("MessageTags: a message without Message-ID cannot be tagged", async () => {
    const { MessageTags } = await import("./MessageTags");
    render(
      <MessageTags
        message={{ ...MESSAGE, messageId: null }}
        tags={[TAG]}
        applied={[]}
        onChanged={() => {}}
      />,
    );
    expect(screen.getByText(/não pode ter etiquetas/)).toBeInTheDocument();
  });

  it("MailPanel: rows show their tags; a tag filters the list and opens a moved message where it is now", async () => {
    const { MailPanel } = await import("./MailPanel");
    const user = userEvent.setup();
    const summary = { ...SUMMARY, messageId: "<m1@example.com>" };
    actions.getUnifiedInbox.mockResolvedValue({
      ok: true,
      messages: [summary],
      cursors: {},
      errors: [],
      missing: [],
    });
    tagActions.listMailTags.mockResolvedValue({ ok: true, tags: [TAG] });
    tagActions.tagsForMessages.mockResolvedValue({
      ok: true,
      byMessage: { [`${ACCOUNT.id} <m1@example.com>`]: [TAG.id] },
    });
    tagActions.listTaggedMessages.mockResolvedValue({
      ok: true,
      messages: [
        {
          accountId: ACCOUNT.id,
          messageId: "<m1@example.com>",
          mailbox: "INBOX",
          uid: 42,
          fromAddr: "maria@example.com",
          fromName: "Maria",
          subject: "Orçamento",
          sentAt: "2026-12-07T10:00:00.000Z",
        },
      ],
    });
    tagActions.locateTaggedMessage.mockResolvedValue({
      ok: true,
      ref: { accountId: ACCOUNT.id, mailbox: "Archive", uid: 900 },
    });
    actions.getMessage.mockResolvedValue({
      ok: true,
      message: { ...MESSAGE, mailbox: "Archive", uid: 900, seen: true },
    });
    render(<MailPanel initialAccounts={[ACCOUNT]} />);

    expect(await screen.findByTestId("row-tag")).toHaveTextContent("Cliente");
    await user.click(
      within(screen.getByRole("group", { name: "Etiquetas" })).getByRole("button", {
        name: /Cliente/,
      }),
    );
    await waitFor(() => expect(tagActions.listTaggedMessages).toHaveBeenCalledWith(TAG.id));
    const list = await screen.findByRole("list", { name: "Mensagens" });
    await user.click(within(list).getByRole("button"));
    await waitFor(() =>
      expect(actions.getMessage).toHaveBeenCalledWith({
        accountId: ACCOUNT.id,
        mailbox: "Archive",
        uid: 900,
      }),
    );
  });
});

describe("Rules (ADR-0028 D6)", () => {
  const TAG = { id: "22222222-2222-4222-8222-222222222222", name: "Faturas", count: 0 };

  it("lists rules as one readable line each", async () => {
    const { RulesPanel } = await import("./RulesPanel");
    ruleActions.listMailRules.mockResolvedValue({
      ok: true,
      rules: [
        {
          id: "r1",
          name: "Faturas Fennimoor",
          enabled: true,
          account_id: ACCOUNT.id,
          match: "all",
          from_contains: "faturas@",
          to_contains: null,
          subject_contains: "fatura",
          has_attachment: true,
          tag_id: TAG.id,
          mark_read: true,
          move_to: "Faturas",
          sort_order: 0,
          created_at: "",
          updated_at: "",
        },
      ],
    });
    render(<RulesPanel accounts={[ACCOUNT]} tags={[TAG]} />);
    const row = await screen.findByTestId("rule-row");
    expect(row).toHaveTextContent("Faturas Fennimoor");
    expect(row).toHaveTextContent(
      "De contém «faturas@» e Assunto contém «fatura» e tem anexo → etiqueta Faturas, marcar como lida, mover para Faturas",
    );
  });

  it("a rule left without an action shows so and cannot be switched on (ADR-0028 A6)", async () => {
    const { RulesPanel } = await import("./RulesPanel");
    ruleActions.listMailRules.mockResolvedValue({
      ok: true,
      rules: [
        {
          id: "r2",
          name: "Só etiqueta",
          enabled: false,
          account_id: null,
          match: "all",
          from_contains: "@d.example",
          to_contains: null,
          subject_contains: null,
          has_attachment: null,
          tag_id: null,
          mark_read: false,
          move_to: null,
          link_project_id: null,
          sort_order: 0,
          created_at: "",
          updated_at: "",
        },
      ],
    });
    render(<RulesPanel accounts={[ACCOUNT]} tags={[]} />);
    const row = await screen.findByTestId("rule-row");
    expect(within(row).getByTestId("rule-no-action")).toHaveTextContent("Desativada — sem ação");
    expect(row).toHaveTextContent("De contém «@d.example» → sem ação");
    expect(within(row).getByRole("button", { name: "Ligar" })).toBeDisabled();
  });

  it("offers 'ligar ao projeto' as the only action of a rule", async () => {
    const { RulesPanel } = await import("./RulesPanel");
    const user = userEvent.setup();
    ruleActions.listMailRules.mockResolvedValue({ ok: true, rules: [] });
    ruleActions.saveMailRule.mockResolvedValue({ ok: true, id: "new" });
    render(<RulesPanel accounts={[ACCOUNT]} tags={[]} />);
    await user.click(await screen.findByRole("button", { name: "Nova regra" }));
    const form = screen.getByRole("form", { name: "Nova regra" });
    await user.type(within(form).getByLabelText("Nome"), "Fennimoor");
    await user.type(within(form).getByLabelText("De contém"), "@fennimoor.example");
    await waitFor(() =>
      expect(within(form).getByRole("option", { name: "Fennimoor" })).toBeInTheDocument(),
    );
    await user.selectOptions(within(form).getByLabelText("Ligar ao projeto"), PROJECT_A);
    await user.click(within(form).getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(ruleActions.saveMailRule).toHaveBeenCalledWith(
        null,
        expect.objectContaining({ link_project_id: PROJECT_A, tag_id: null, move_to: null }),
      ),
    );
  });

  it("creates a rule; moving needs an account (folders are per account)", async () => {
    const { RulesPanel } = await import("./RulesPanel");
    const user = userEvent.setup();
    ruleActions.listMailRules.mockResolvedValue({ ok: true, rules: [] });
    ruleActions.saveMailRule.mockResolvedValue({ ok: true, id: "new" });
    actions.listMailboxesAction.mockResolvedValue({
      ok: true,
      mailboxes: [
        { path: "INBOX", name: "INBOX", selectable: true },
        { path: "Faturas", name: "Faturas", selectable: true },
      ],
    });
    render(<RulesPanel accounts={[ACCOUNT]} tags={[TAG]} />);
    await user.click(await screen.findByRole("button", { name: "Nova regra" }));
    const form = screen.getByRole("form", { name: "Nova regra" });
    expect(within(form).getByLabelText("Mover para")).toBeDisabled();
    await user.type(within(form).getByLabelText("Nome"), "Faturas");
    await user.type(within(form).getByLabelText("De contém"), "faturas@");
    await user.selectOptions(within(form).getByLabelText("Etiquetar"), "Faturas");
    await user.selectOptions(within(form).getByLabelText("Conta"), ACCOUNT.id);
    await waitFor(() => expect(within(form).getByLabelText("Mover para")).toBeEnabled());
    await user.selectOptions(within(form).getByLabelText("Mover para"), "Faturas");
    await user.click(within(form).getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(ruleActions.saveMailRule).toHaveBeenCalledWith(
        null,
        expect.objectContaining({
          name: "Faturas",
          account_id: ACCOUNT.id,
          from_contains: "faturas@",
          tag_id: TAG.id,
          move_to: "Faturas",
          mark_read: false,
        }),
      ),
    );
    expect(await screen.findByText(/Regra guardada/)).toBeInTheDocument();
  });
});

describe("Agendar envio (ADR-0028 D4)", () => {
  it("sends the same request with sendAt as a Lisbon date and time, and says when", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date("2026-12-10T18:00:00Z") });
    try {
      const user = userEvent.setup();
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            ok: true,
            messageId: "<m>",
            appended: false,
            rejected: [],
            scheduledAt: "2027-07-01T08:30:00.000Z",
          }),
          { headers: { "content-type": "application/json" } },
        ),
      );
      vi.stubGlobal("fetch", fetchMock);
      const onSent = vi.fn();
      render(
        <Composer
          mode="new"
          accounts={[ACCOUNT]}
          initial={draftFor("new", [ACCOUNT])}
          onClose={() => {}}
          onSent={onSent}
        />,
      );
      await user.type(screen.getByLabelText("Para"), "clara@example.com");
      await user.click(screen.getByRole("button", { name: "Agendar envio" }));
      expect(screen.getByLabelText("Dia")).toHaveValue("2026-12-11");
      expect(screen.getByLabelText("Hora")).toHaveValue("09:00");
      await user.clear(screen.getByLabelText("Dia"));
      await user.type(screen.getByLabelText("Dia"), "2027-07-01");
      await user.clear(screen.getByLabelText("Hora"));
      await user.type(screen.getByLabelText("Hora"), "09:30");
      await user.click(screen.getByRole("button", { name: "Agendar" }));

      await waitFor(() =>
        expect(onSent).toHaveBeenCalledWith(
          "Mensagem agendada para 01/07 às 09:30. Está em Agendados.",
        ),
      );
      const form = (fetchMock.mock.calls[0] as [string, RequestInit])[1].body as FormData;
      // 09:30 in Lisbon in July is 08:30 UTC (summer time).
      expect(JSON.parse(String(form.get("message")))).toMatchObject({
        to: ["clara@example.com"],
        sendAt: "2027-07-01T08:30:00.000Z",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a time that has passed without calling the server", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(
      <Composer
        mode="new"
        accounts={[ACCOUNT]}
        initial={draftFor("new", [ACCOUNT])}
        onClose={() => {}}
        onSent={() => {}}
      />,
    );
    await user.type(screen.getByLabelText("Para"), "clara@example.com");
    await user.click(screen.getByRole("button", { name: "Agendar envio" }));
    await user.clear(screen.getByLabelText("Dia"));
    await user.type(screen.getByLabelText("Dia"), "2020-01-01");
    await user.click(screen.getByRole("button", { name: "Agendar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Essa hora já passou.");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("Agendar envio when nothing sends scheduled mail", () => {
  const WARNING = "Neste servidor ainda nada envia as mensagens agendadas.";
  const answer = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  const taken = {
    ok: true,
    messageId: "<m>",
    appended: false,
    rejected: [],
    scheduledAt: "2099-07-01T08:00:00.000Z",
  };
  const open = async (fetchMock: ReturnType<typeof vi.fn>) => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", fetchMock);
    const onSent = vi.fn();
    render(
      <Composer
        mode="new"
        accounts={[ACCOUNT]}
        initial={draftFor("new", [ACCOUNT])}
        onClose={() => {}}
        onSent={onSent}
      />,
    );
    await user.type(screen.getByLabelText("Para"), "clara@example.com");
    await user.click(screen.getByRole("button", { name: "Agendar envio" }));
    await user.clear(screen.getByLabelText("Dia"));
    await user.type(screen.getByLabelText("Dia"), "2099-07-01");
    return { user, onSent };
  };
  const messageOf = (fetchMock: ReturnType<typeof vi.fn>, call: number) =>
    JSON.parse(
      String(
        ((fetchMock.mock.calls[call] as [string, RequestInit])[1].body as FormData).get("message"),
      ),
    );

  it("says so before anything is sent, and schedules only when told to anyway", async () => {
    outboxActions.getScheduleWarning.mockResolvedValue({ ok: true, warning: WARNING });
    const fetchMock = vi.fn().mockResolvedValue(answer(taken));
    const { user, onSent } = await open(fetchMock);
    expect(await screen.findByRole("alert")).toHaveTextContent(WARNING);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Agendar" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Agendar mesmo assim" }));
    await waitFor(() => expect(onSent).toHaveBeenCalled());
    expect(messageOf(fetchMock, 0)).toMatchObject({ withoutRunner: true });
  });

  it("the server's refusal turns into the same question", async () => {
    outboxActions.getScheduleWarning.mockResolvedValue({ ok: true, warning: null });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        answer(
          {
            ok: false,
            error: {
              code: "validation_failed",
              message: WARNING,
              details: { reason: "no_runner" },
            },
          },
          422,
        ),
      )
      .mockResolvedValueOnce(answer(taken));
    const { user, onSent } = await open(fetchMock);
    await user.click(screen.getByRole("button", { name: "Agendar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(WARNING);
    expect(messageOf(fetchMock, 0)).not.toHaveProperty("withoutRunner");
    expect(onSent).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Agendar mesmo assim" }));
    await waitFor(() => expect(onSent).toHaveBeenCalled());
    expect(messageOf(fetchMock, 1)).toMatchObject({ withoutRunner: true });
  });

  it("the list says why its messages wait", async () => {
    const { ScheduledList } = await import("./ScheduledList");
    outboxActions.listScheduled.mockResolvedValue({ ok: true, messages: [], warning: WARNING });
    render(<ScheduledList labels={{}} reloadKey={0} onEdited={() => {}} />);
    expect(await screen.findByTestId("scheduled-warning")).toHaveTextContent(WARNING);
  });
});

describe("ScheduledList (ADR-0028 D4)", () => {
  const QUEUED = {
    id: "22222222-2222-4222-8222-222222222222",
    accountId: ACCOUNT.id,
    sendAt: "2026-12-11T09:00:00.000Z",
    status: "queued" as const,
    to: ["clara@example.com"],
    cc: [],
    bcc: ["oculto@example.com"],
    subject: "Proposta",
    sizeBytes: 2048,
    reason: null,
  };
  const HELD = {
    ...QUEUED,
    id: "33333333-3333-4333-8333-333333333333",
    status: "failed" as const,
    subject: "",
    reason: "Atrasada: o envio estava marcado para há mais de 24 horas.",
  };

  it("lists waiting and held messages; Enviar agora and Cancelar act on one and reload", async () => {
    const { ScheduledList } = await import("./ScheduledList");
    const user = userEvent.setup();
    outboxActions.listScheduled.mockResolvedValue({
      ok: true,
      messages: [QUEUED, HELD],
      warning: null,
    });
    outboxActions.sendScheduledNow.mockResolvedValue({ ok: true, note: "Mensagem enviada." });
    outboxActions.cancelScheduled.mockResolvedValue({ ok: true });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<ScheduledList labels={{ [ACCOUNT.id]: "Studio" }} reloadKey={0} onEdited={() => {}} />);

    const list = await screen.findByRole("list", { name: "Mensagens agendadas" });
    const [first, second] = within(list).getAllByRole("listitem");
    expect(first).toHaveTextContent("11/12 às 09:00");
    expect(first).toHaveTextContent("Studio");
    expect(first).toHaveTextContent("Para clara@example.com, oculto@example.com");
    expect(second).toHaveTextContent("Não enviada");
    expect(second).toHaveTextContent("(sem assunto)");
    expect(second).toHaveTextContent(/Atrasada/);

    await user.click(within(first!).getByRole("button", { name: "Enviar agora" }));
    expect(outboxActions.sendScheduledNow).toHaveBeenCalledWith(QUEUED.id);
    expect(await screen.findByRole("status")).toHaveTextContent("Mensagem enviada.");

    const again = await screen.findByRole("list", { name: "Mensagens agendadas" });
    await user.click(
      within(within(again).getAllByRole("listitem")[1]!).getByRole("button", { name: "Cancelar" }),
    );
    expect(outboxActions.cancelScheduled).toHaveBeenCalledWith(HELD.id);
    expect(await screen.findByRole("status")).toHaveTextContent("Envio cancelado.");
    expect(outboxActions.listScheduled).toHaveBeenCalledTimes(3);
  });

  it("Editar hands the draft's place to the panel; a refusal is shown", async () => {
    const { ScheduledList } = await import("./ScheduledList");
    const user = userEvent.setup();
    outboxActions.listScheduled.mockResolvedValue({ ok: true, messages: [QUEUED] });
    outboxActions.editScheduled
      .mockResolvedValueOnce({
        ok: false,
        error: {
          code: "not_found",
          message: "Esta mensagem já está a ser enviada ou já não está agendada.",
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        ref: { accountId: ACCOUNT.id, mailbox: "Drafts", uid: 9 },
      });
    const onEdited = vi.fn();
    render(<ScheduledList labels={{}} reloadKey={0} onEdited={onEdited} />);
    await user.click(await screen.findByRole("button", { name: "Editar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/já está a ser enviada/);
    expect(onEdited).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: "Editar" }));
    await waitFor(() =>
      expect(onEdited).toHaveBeenCalledWith({ accountId: ACCOUNT.id, mailbox: "Drafts", uid: 9 }),
    );
  });

  it("says when nothing is scheduled", async () => {
    const { ScheduledList } = await import("./ScheduledList");
    outboxActions.listScheduled.mockResolvedValue({ ok: true, messages: [] });
    render(<ScheduledList labels={{}} reloadKey={0} onEdited={() => {}} />);
    expect(await screen.findByText("Nada agendado")).toBeInTheDocument();
  });
});
