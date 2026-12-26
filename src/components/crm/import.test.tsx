import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ImportSnapshot } from "@/lib/crm/import";

/**
 * The import's preview states and the batches it sends; the transcript form (model
 * mocked, and the "no model" path); a kept transcript read on demand.
 */
const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const transcriptActions = vi.hoisted(() => ({
  summariseCallTranscript: vi.fn(),
  logTranscriptCall: vi.fn(),
  getCallTranscript: vi.fn(),
}));
vi.mock("@/actions/transcript", () => transcriptActions);
vi.mock("@/actions/contacts-import", () => ({
  getImportSnapshot: vi.fn(),
  applyContactImport: vi.fn(),
}));
vi.mock("@/actions/crm", () => ({
  updateInteraction: vi.fn(),
  deleteInteraction: vi.fn(),
  logInteraction: vi.fn(),
  listProjectConversations: vi.fn(),
}));

const { ContactImport, importResultLine } = await import("./ContactImport");
const { TranscriptCallForm } = await import("./TranscriptCallForm");
const { ConversationItem } = await import("./ProjectConversations");

const TOMAS = "22222222-2222-4222-8222-222222222222";
const FENNIMOOR = "44444444-4444-4444-8444-444444444444";
const NOW = new Date("2026-12-11T10:00:00Z");

const SNAPSHOT: ImportSnapshot = {
  contacts: [
    {
      id: TOMAS,
      name: "Tomas Vidal",
      job_title: null,
      organization_id: null,
      has_notes: false,
      phones: [],
      emails: ["tomas@fennimoor.example"],
      tags: [],
      created_at: "2026-12-01T10:00:00+00:00",
    },
    {
      id: "clara",
      name: "Clara Nunes",
      job_title: null,
      organization_id: null,
      has_notes: false,
      phones: ["913 000 000"],
      emails: ["clara@nettlebrook.example"],
      tags: [],
      created_at: "2026-12-01T10:00:00+00:00",
    },
    {
      id: "maria",
      name: "Maria Silva",
      job_title: null,
      organization_id: null,
      has_notes: false,
      phones: [],
      emails: [],
      tags: [],
      created_at: "2026-12-01T10:00:00+00:00",
    },
    {
      id: "zz",
      name: "Zé Zé",
      job_title: null,
      organization_id: null,
      has_notes: false,
      phones: [],
      emails: ["zz@y.example"],
      tags: [],
      created_at: "2026-12-01T10:00:00+00:00",
    },
  ],
  organizations: [{ id: "o-fennimoor", name: "Fennimoor Ferries", domains: ["fennimoor.example"] }],
};

const HEADER =
  "First Name,Last Name,Organization Name,Organization Title,Notes,Labels,E-mail 1 - Value,E-mail 2 - Value,Phone 1 - Value";
const CSV = [
  HEADER,
  "Zé,Novo,Quillfern Press,,,Clientes,ze@quillfern.example,,",
  "Tomas,V,,Gestor,,,tomas@fennimoor.example,,912 000 000",
  "Misto,,,,,,zz@y.example,clara@nettlebrook.example,",
  "Maria,Silva,,,,,,,",
].join("\n");

const file = (text: string, name = "contacts.csv") => new File([text], name, { type: "text/csv" });

function renderImport() {
  const loadSnapshot = vi.fn().mockResolvedValue({ ok: true, snapshot: SNAPSHOT });
  const applyBatch = vi.fn().mockResolvedValue({
    ok: true,
    created: 1,
    updated: 1,
    skipped: { unchanged: 0, conflict: 0, failed: 0 },
    emailsNotSaved: 0,
  });
  const onImported = vi.fn();
  render(
    <ContactImport
      onClose={vi.fn()}
      onImported={onImported}
      loadSnapshot={loadSnapshot}
      applyBatch={applyBatch}
    />,
  );
  return { loadSnapshot, applyBatch, onImported };
}

beforeEach(() => vi.clearAllMocks());

describe("ContactImport", () => {
  it("previews new people, matches with what they gain, conflicts and unchanged rows", async () => {
    const user = userEvent.setup();
    renderImport();
    await user.upload(screen.getByLabelText("Ficheiro"), file(CSV));

    const preview = await screen.findByTestId("import-preview");
    expect(within(preview).getByText(/Google Contactos \(CSV\) · 4 contactos/)).toBeInTheDocument();
    const create = screen.getByTestId("import-create");
    expect(within(create).getByText("Novas pessoas (1 de 1)")).toBeInTheDocument();
    expect(
      within(create).getByText(
        /ze@quillfern\.example · organização Quillfern Press \(nova\) · 1 etiqueta/,
      ),
    ).toBeInTheDocument();
    const merge = screen.getByTestId("import-merge");
    expect(within(merge).getByText("Tomas V")).toBeInTheDocument();
    expect(
      within(merge).getByText(
        /Tomas Vidal, pelo email · \+ 1 telefone · cargo · organização Fennimoor Ferries/,
      ),
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId("import-conflict")).getByText(
        /zz@y\.example é de Zé Zé; clara@nettlebrook\.example é de Clara Nunes/,
      ),
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId("import-unchanged")).getByText(
        /Maria Silva → Maria Silva, pelo nome/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByTestId("import-orgs")).toHaveTextContent("Quillfern Press");
    expect(screen.getByRole("button", { name: "Importar 2" })).toBeEnabled();
  });

  it("sends only the ticked rows (never the plan) and says what happened", async () => {
    const user = userEvent.setup();
    const { applyBatch, onImported } = renderImport();
    await user.upload(screen.getByLabelText("Ficheiro"), file(CSV));
    await screen.findByTestId("import-preview");
    await user.click(within(screen.getByTestId("import-create")).getByRole("checkbox"));
    await user.click(screen.getByRole("checkbox", { name: /Guardar as etiquetas/ }));
    await user.click(screen.getByRole("button", { name: "Importar 1" }));

    await waitFor(() => expect(applyBatch).toHaveBeenCalledTimes(1));
    const sent = applyBatch.mock.calls[0]![0];
    expect(sent.keep_tags).toBe(false);
    // Phone and name matches on the server see only the people this preview saw.
    expect(sent.known_until).toBe("2026-12-01T10:00:00+00:00");
    expect(sent.rows).toEqual([
      {
        key: "r2",
        name: "Tomas V",
        job_title: "Gestor",
        organization: null,
        emails: ["tomas@fennimoor.example"],
        phones: ["912 000 000"],
        notes: null,
        tags: [],
      },
    ]);
    expect(await screen.findByTestId("import-result")).toHaveTextContent(
      "1 criados, 1 atualizados, 3 ignorados (1 sem nada a acrescentar, 1 email de outra pessoa, 1 não selecionados).",
    );
    expect(onImported).toHaveBeenCalled();
  });

  it("refuses a file over 2 MB and one it does not know, before reading anything else", async () => {
    const user = userEvent.setup();
    const { loadSnapshot } = renderImport();
    await user.upload(screen.getByLabelText("Ficheiro"), file("x".repeat(2 * 1024 * 1024 + 1)));
    expect(await screen.findByRole("alert")).toHaveTextContent("mais de 2 MB");
    await user.upload(screen.getByLabelText("Ficheiro"), file("a;b\n1;2"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Não reconheço");
    expect(loadSnapshot).not.toHaveBeenCalled();
  });

  it("stops at a failed batch and says a re-run is safe", async () => {
    const user = userEvent.setup();
    const { applyBatch } = renderImport();
    applyBatch.mockResolvedValueOnce({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    await user.upload(screen.getByLabelText("Ficheiro"), file(CSV));
    await screen.findByTestId("import-preview");
    await user.click(screen.getByRole("button", { name: "Importar 2" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Sessão de administrador necessária\. Parou a meio: .*Podes importar o mesmo ficheiro outra vez/,
    );
  });

  it("writes the result line", () => {
    expect(
      importResultLine({
        created: 0,
        updated: 0,
        skipped: { unchanged: 2, conflict: 0, failed: 0, unselected: 0 },
        emailsNotSaved: 1,
      }),
    ).toBe(
      "0 criados, 0 atualizados, 2 ignorados (2 sem nada a acrescentar). 1 email(s) não guardado(s): já eram de outra pessoa.",
    );
  });
});

describe("TranscriptCallForm", () => {
  const renderForm = () => {
    const onSaved = vi.fn();
    render(
      <TranscriptCallForm
        contact={{ id: TOMAS, name: "Tomas Vidal" }}
        projects={[{ id: FENNIMOOR, name: "Fennimoor" }]}
        projectId={FENNIMOOR}
        now={NOW}
        onSaved={onSaved}
        onCancel={vi.fn()}
      />,
    );
    return { onSaved };
  };

  it("summarises with the model and saves the call as the model's summary, without the transcript", async () => {
    const user = userEvent.setup();
    transcriptActions.summariseCallTranscript.mockResolvedValue({
      ok: true,
      model: "deepseek-flash",
      summary: {
        assunto: "Orçamento das obras",
        o_que_se_falou: "Prazos e valor.",
        proximo_passo: "Tomas manda o orçamento",
      },
    });
    transcriptActions.logTranscriptCall.mockResolvedValue({ ok: true, id: "i1" });
    const { onSaved } = renderForm();

    await user.type(screen.getByLabelText("Transcrição da chamada"), "Olá Tomas, é o Alex…");
    await user.click(screen.getByRole("button", { name: "Resumir" }));
    expect(transcriptActions.summariseCallTranscript).toHaveBeenCalledWith({
      text: "Olá Tomas, é o Alex…",
      person: "Tomas Vidal",
    });
    expect(await screen.findByDisplayValue("Orçamento das obras")).toBeInTheDocument();
    expect(screen.getByText(/Resumo feito pelo modelo/)).toBeInTheDocument();
    await user.type(screen.getByLabelText("Duração (min)"), "12");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(undefined));
    const sent = transcriptActions.logTranscriptCall.mock.calls[0]![0];
    expect(sent).toMatchObject({
      direction: "out",
      duration_min: 12,
      project_id: FENNIMOOR,
      contact_ids: [TOMAS],
      summary_by: "ai",
      keep_transcript: false,
      summary: {
        assunto: "Orçamento das obras",
        o_que_se_falou: "Prazos e valor.",
        proximo_passo: "Tomas manda o orçamento",
      },
    });
    expect(sent.summary.decisoes).toBeUndefined();
    expect(sent).not.toHaveProperty("transcript");
  });

  it("without a model Alex writes the parts; ticking 'guardar' sends the transcript", async () => {
    const user = userEvent.setup();
    transcriptActions.summariseCallTranscript.mockResolvedValue({
      ok: false,
      reason: "no_llm",
      message:
        "Não há nenhum modelo configurado (Definições › Modelos). Escreve tu as quatro partes.",
    });
    transcriptActions.logTranscriptCall.mockResolvedValue({ ok: true, id: "i1" });
    renderForm();

    await user.type(screen.getByLabelText("Transcrição da chamada"), "Bom dia.");
    await user.click(screen.getByRole("button", { name: "Resumir" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Não há nenhum modelo configurado");
    expect(screen.getByText(/Resumo escrito por ti/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Guardar" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Escreve pelo menos o assunto");
    await user.type(screen.getByLabelText("Assunto"), "Visita");
    await user.type(screen.getByLabelText("O que se falou"), "Combinámos a visita.");
    await user.click(screen.getByRole("checkbox", { name: /Guardar a transcrição/ }));
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() => expect(transcriptActions.logTranscriptCall).toHaveBeenCalled());
    expect(transcriptActions.logTranscriptCall.mock.calls[0]![0]).toMatchObject({
      summary_by: "owner",
      keep_transcript: true,
      transcript: "Bom dia.",
      summary: { assunto: "Visita", o_que_se_falou: "Combinámos a visita." },
    });
  });

  it("'Escrever eu' skips the model", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole("button", { name: "Escrever eu" }));
    expect(transcriptActions.summariseCallTranscript).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Assunto")).toBeInTheDocument();
    // Nothing pasted: nothing to keep.
    expect(screen.getByRole("checkbox", { name: /Guardar a transcrição/ })).toBeDisabled();
  });
});

describe("a conversation from a transcript", () => {
  const row = {
    id: "i1",
    kind: "call" as const,
    direction: "out" as const,
    occurred_at: "2026-12-11T09:00:00Z",
    duration_min: 12,
    outcome: "connected" as const,
    subject: "Obras",
    summary_md: null,
    ai_summary_md: "Assunto: Obras\nO que se falou: Prazos.\nDecisões: —\nPróximo passo: —",
    next_step: null,
    next_step_due: null,
    follow_up_task_id: null,
    mail_from: null,
    source: "transcript",
    created_by: "owner",
    people: [],
    has_transcript: true,
  };

  it("says it is an automatic summary of a transcript and reads the kept text only on demand", async () => {
    const user = userEvent.setup();
    transcriptActions.getCallTranscript.mockResolvedValue({ ok: true, text: "Olá Tomas…" });
    render(
      <ul>
        <ConversationItem
          row={row}
          busy={false}
          editing={false}
          onStartEdit={vi.fn()}
          onCancelEdit={vi.fn()}
          onSave={vi.fn()}
          onDelete={vi.fn()}
        />
      </ul>,
    );
    expect(screen.getByText("resumo automático · da transcrição")).toBeInTheDocument();
    expect(screen.queryByText("por Atlas")).not.toBeInTheDocument();
    expect(transcriptActions.getCallTranscript).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Ver transcrição" }));
    expect(await screen.findByTestId("kept-transcript")).toHaveTextContent("Olá Tomas…");
    expect(transcriptActions.getCallTranscript).toHaveBeenCalledWith("i1");
  });

  it("keeps 'por Atlas' for Atlas's rows", () => {
    render(
      <ul>
        <ConversationItem
          row={{ ...row, created_by: "atlas", has_transcript: false }}
          busy={false}
          editing={false}
          onStartEdit={vi.fn()}
          onCancelEdit={vi.fn()}
          onSave={vi.fn()}
          onDelete={vi.fn()}
        />
      </ul>,
    );
    expect(screen.getByText("por Atlas · da transcrição")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ver transcrição" })).not.toBeInTheDocument();
  });
});
