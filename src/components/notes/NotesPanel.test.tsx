import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectNoteRow } from "@/actions/notes";

/**
 * The "Notas" section of the project panel, its composer and its dictation button.
 *
 * Two modules stand in for the world: `@/actions/notes` (the Server Actions, which would reach
 * for Supabase) and `@/lib/speech/recognition` (the Web Speech API, which jsdom does not have).
 * The recognizer stub is driven by hand, so "the words stream into the textarea" is asserted
 * rather than assumed.
 */
const listNotes = vi.fn();
const createNote = vi.fn();
const updateNote = vi.fn();
const deleteNote = vi.fn();

vi.mock("@/actions/notes", () => ({ listNotes, createNote, updateNote, deleteNote }));

const unsubscribe = vi.fn();
type NoteHandlers = {
  onInsert: (note: ProjectNoteRow) => void;
  onDelete: (id: string) => void;
  onStatus?: (status: "live" | "reconnecting" | "error") => void;
  onJoin?: () => void;
};

/** What `subscribeProjectNotes` does on SUBSCRIBED: report "live", then the join. */
const join = (handlers: NoteHandlers | undefined): void => {
  act(() => {
    handlers?.onStatus?.("live");
    handlers?.onJoin?.();
  });
};
const subscribeProjectNotes = vi.fn<(projectId: string, handlers: NoteHandlers) => () => void>(
  () => unsubscribe,
);
vi.mock("@/lib/notes/live", () => ({ subscribeProjectNotes }));

const recognizer = vi.hoisted(() => ({
  handlers: null as {
    onChunk?: (chunk: { final: string; interim: string }) => void;
    onEnd?: () => void;
  } | null,
  supported: true,
  stopped: 0,
}));

vi.mock("@/lib/speech/recognition", () => ({
  isDictationSupported: () => recognizer.supported,
  createRecognizer: () =>
    recognizer.supported
      ? {
          start: (handlers: Record<string, unknown>) => {
            recognizer.handlers = handlers;
          },
          stop: () => {
            recognizer.stopped += 1;
            recognizer.handlers?.onEnd?.();
          },
        }
      : null,
}));

const { NotesPanel } = await import("./NotesPanel");

const PROJECT = "11111111-1111-4111-8111-111111111111";

function makeNote(overrides: Partial<ProjectNoteRow> = {}): ProjectNoteRow {
  return {
    id: "77777777-7777-4777-8777-777777777771",
    project_id: PROJECT,
    body_md: "Ficou decidido usar Postgres.",
    category: "decision",
    tags: ["infra"],
    source: "text",
    author_kind: "admin",
    author_label: "admin",
    author_token_hash: null,
    author_profile_id: null,
    is_money: false,
    share_link_id: null,
    created_at: "2026-09-16T09:00:00.000Z",
    updated_at: "2026-09-16T09:00:00.000Z",
    ...overrides,
  };
}

const AGENT_NOTE = makeNote({
  id: "77777777-7777-4777-8777-777777777772",
  body_md: "Deploy feito.",
  category: "note",
  tags: ["deploy"],
  author_kind: "agent",
  author_label: "agent:dev",
  created_at: "2026-09-16T08:00:00.000Z",
  updated_at: "2026-09-16T08:00:00.000Z",
});

beforeEach(() => {
  vi.clearAllMocks();
  recognizer.handlers = null;
  recognizer.supported = true;
  recognizer.stopped = 0;
  listNotes.mockResolvedValue({ ok: true, notes: [makeNote(), AGENT_NOTE] });
  createNote.mockResolvedValue({ ok: true, id: "new-note" });
  updateNote.mockResolvedValue({ ok: true });
  deleteNote.mockResolvedValue({ ok: true });
});

describe("NotesPanel", () => {
  it("lists the project's notes newest first, with category, tags and author", async () => {
    render(<NotesPanel projectId={PROJECT} />);

    await waitFor(() => expect(listNotes).toHaveBeenCalledWith(PROJECT, { is_money: false }));
    const items = await screen.findAllByTestId("note-item");

    expect(items).toHaveLength(2);
    expect(items[0]).toHaveAttribute("data-category", "decision");
    expect(within(items[0]!).getByTestId("note-category")).toHaveTextContent("Decisão");
    expect(items[0]).toHaveTextContent("#infra");
    // No raw actor strings — the admin is "Alex", `agent:dev` is "dev".
    expect(items[0]).toHaveTextContent("de Alex");
    // The body goes through the safe renderer, never `dangerouslySetInnerHTML`.
    expect(within(items[0]!).getByTestId("markdown")).toHaveTextContent("Postgres");
    expect(items[1]).toHaveTextContent("de Agente: dev");
    expect(items[1]).not.toHaveTextContent("agent:dev");
  });

  // A link holder's `X-Agent-Name` is shown as what it is, not as the API agent.
  it("says when an agent note came through a share link", async () => {
    listNotes.mockResolvedValue({
      ok: true,
      notes: [
        { ...AGENT_NOTE, author_label: "agent:atlas", share_link_id: null },
        {
          ...AGENT_NOTE,
          id: "77777777-7777-4777-8777-777777777773",
          author_label: "agent:atlas",
          share_link_id: "88888888-8888-4888-8888-888888888888",
        },
      ],
    });
    render(<NotesPanel projectId={PROJECT} />);

    const items = await screen.findAllByTestId("note-item");
    expect(items[0]).toHaveTextContent("de Agente: atlas");
    expect(items[1]).toHaveTextContent("de Agente (link): atlas");
  });

  it("subscribes to this project's notes and adds a realtime insert to the top", async () => {
    render(<NotesPanel projectId={PROJECT} />);
    await screen.findAllByTestId("note-item");

    expect(subscribeProjectNotes).toHaveBeenCalledWith(PROJECT, expect.any(Object));
    const handlers = subscribeProjectNotes.mock.calls[0]?.[1];

    handlers?.onInsert(
      makeNote({
        id: "77777777-7777-4777-8777-777777777773",
        body_md: "Nota de um agente, ao vivo.",
        created_at: "2026-09-16T12:00:00.000Z",
      }),
    );

    await waitFor(() => expect(screen.getAllByTestId("note-item")).toHaveLength(3));
    expect(screen.getAllByTestId("note-item")[0]).toHaveTextContent("ao vivo");
  });

  // The join reads again, and a note delivered while that read is in flight
  // is kept even when the read's answer does not hold it yet.
  it("reads again when the channel joins and keeps a note delivered meanwhile", async () => {
    render(<NotesPanel projectId={PROJECT} />);
    await screen.findAllByTestId("note-item");
    const handlers = subscribeProjectNotes.mock.calls[0]?.[1];
    const before = listNotes.mock.calls.length;

    // Written before the join (never delivered): only the catch-up read has it.
    const missed = makeNote({
      id: "77777777-7777-4777-8777-777777777774",
      body_md: "Escrita antes da ligação.",
      created_at: "2026-09-16T11:00:00.000Z",
    });
    let answer: (value: unknown) => void = () => undefined;
    listNotes.mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)) as ReturnType<typeof listNotes>,
    );
    join(handlers);
    expect(listNotes.mock.calls.length).toBe(before + 1);

    // Committed after the server's read, delivered before its answer lands.
    const late = makeNote({
      id: "77777777-7777-4777-8777-777777777775",
      body_md: "Chegou durante a leitura.",
      created_at: "2026-09-16T12:30:00.000Z",
    });
    act(() => handlers?.onInsert(late));
    await act(async () => answer({ ok: true, notes: [makeNote(), AGENT_NOTE, missed] }));

    await waitFor(() => expect(screen.getAllByTestId("note-item")).toHaveLength(4));
    expect(screen.getByTestId("note-list")).toHaveTextContent("Escrita antes da ligação.");
    expect(screen.getByTestId("note-list")).toHaveTextContent("Chegou durante a leitura.");
  });

  // The races around a read in flight: a delete delivered while it runs,
  // and two reads in flight at once (the mount read and the join read), each keeping its own
  // delivered changes.
  it("drops a note deleted while a read is in flight, even when the read still holds it", async () => {
    render(<NotesPanel projectId={PROJECT} />);
    await screen.findAllByTestId("note-item");
    const handlers = subscribeProjectNotes.mock.calls[0]?.[1];

    let answer: (value: unknown) => void = () => undefined;
    listNotes.mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)) as ReturnType<typeof listNotes>,
    );
    join(handlers);
    act(() => handlers?.onDelete(AGENT_NOTE.id));
    expect(screen.getAllByTestId("note-item")).toHaveLength(1);

    // The read ran before the delete committed: it still lists the note.
    await act(async () => answer({ ok: true, notes: [makeNote(), AGENT_NOTE] }));
    await waitFor(() => expect(screen.getAllByTestId("note-item")).toHaveLength(1));
    expect(screen.getByTestId("note-list")).not.toHaveTextContent(AGENT_NOTE.body_md);
  });

  it("keeps a note delivered while two reads are in flight, whichever lands", async () => {
    let first: (value: unknown) => void = () => undefined;
    let second: (value: unknown) => void = () => undefined;
    listNotes
      .mockImplementationOnce(
        () => new Promise((resolve) => (first = resolve)) as ReturnType<typeof listNotes>,
      )
      .mockImplementationOnce(
        () => new Promise((resolve) => (second = resolve)) as ReturnType<typeof listNotes>,
      );
    render(<NotesPanel projectId={PROJECT} />);
    const handlers = subscribeProjectNotes.mock.calls[0]?.[1];
    join(handlers);
    expect(listNotes).toHaveBeenCalledTimes(2);

    const late = makeNote({
      id: "77777777-7777-4777-8777-777777777776",
      body_md: "Chegou com duas leituras abertas.",
      created_at: "2026-09-16T12:45:00.000Z",
    });
    act(() => handlers?.onInsert(late));

    // Neither read holds it (both ran before it committed).
    await act(async () => first({ ok: true, notes: [makeNote(), AGENT_NOTE] }));
    await waitFor(() => expect(screen.getAllByTestId("note-item")).toHaveLength(3));
    await act(async () => second({ ok: true, notes: [makeNote(), AGENT_NOTE] }));
    await waitFor(() => expect(screen.getAllByTestId("note-item")).toHaveLength(3));
    expect(screen.getByTestId("note-list")).toHaveTextContent("Chegou com duas leituras abertas.");
  });

  // A buffer bridges a read only while the channel is live: a dropped socket
  // may have missed a delete, and a note edited before the drop must not come back over a read
  // that no longer lists it.
  it("takes a read that lands while the channel is down as it is", async () => {
    render(<NotesPanel projectId={PROJECT} />);
    await screen.findAllByTestId("note-item");
    const handlers = subscribeProjectNotes.mock.calls[0]?.[1];

    let respond: (value: unknown) => void = () => undefined;
    listNotes.mockImplementationOnce(
      () => new Promise((resolve) => (respond = resolve)) as ReturnType<typeof listNotes>,
    );
    join(handlers);
    act(() => handlers?.onInsert({ ...AGENT_NOTE, body_md: "Editada antes da quebra." }));
    act(() => handlers?.onStatus?.("error"));

    // Deleted elsewhere while the socket was down (never delivered); the read no longer lists it.
    await act(async () => respond({ ok: true, notes: [makeNote()] }));
    await waitFor(() => expect(screen.getAllByTestId("note-item")).toHaveLength(1));
    expect(screen.getByTestId("note-list")).not.toHaveTextContent("Editada antes da quebra.");
  });

  // An answer older than the one on screen is dropped, whatever order the
  // Server Actions come back in.
  it("drops a read's answer when a read asked after it has already landed", async () => {
    let first: (value: unknown) => void = () => undefined;
    let second: (value: unknown) => void = () => undefined;
    listNotes
      .mockImplementationOnce(
        () => new Promise((resolve) => (first = resolve)) as ReturnType<typeof listNotes>,
      )
      .mockImplementationOnce(
        () => new Promise((resolve) => (second = resolve)) as ReturnType<typeof listNotes>,
      );
    render(<NotesPanel projectId={PROJECT} />);
    const handlers = subscribeProjectNotes.mock.calls[0]?.[1];
    join(handlers);

    // Written before the join, never delivered: only the second read has it.
    const missed = makeNote({
      id: "77777777-7777-4777-8777-777777777777",
      body_md: "Só a segunda leitura a tem.",
      created_at: "2026-09-16T13:00:00.000Z",
    });
    await act(async () => second({ ok: true, notes: [makeNote(), AGENT_NOTE, missed] }));
    await waitFor(() => expect(screen.getAllByTestId("note-item")).toHaveLength(3));
    await act(async () => first({ ok: true, notes: [makeNote(), AGENT_NOTE] }));

    expect(screen.getAllByTestId("note-item")).toHaveLength(3);
    expect(screen.getByTestId("note-list")).toHaveTextContent("Só a segunda leitura a tem.");
  });

  it("filters by category and by tag, and back to everything", async () => {
    const user = userEvent.setup();
    render(<NotesPanel projectId={PROJECT} />);
    await screen.findAllByTestId("note-item");

    await user.click(
      within(screen.getByTestId("note-filters")).getByRole("button", { name: "Decisão" }),
    );
    expect(screen.getAllByTestId("note-item")).toHaveLength(1);
    expect(screen.getByTestId("note-list")).toHaveTextContent("Postgres");

    await user.click(
      within(screen.getByTestId("note-filters")).getByRole("button", { name: "Todas" }),
    );
    expect(screen.getAllByTestId("note-item")).toHaveLength(2);

    await user.click(
      within(screen.getByTestId("note-filters")).getByRole("button", { name: "#deploy" }),
    );
    expect(screen.getAllByTestId("note-item")).toHaveLength(1);
    expect(screen.getByTestId("note-list")).toHaveTextContent("Deploy feito.");
  });

  it("writes a typed note with its category and normalised tags", async () => {
    const user = userEvent.setup();
    render(<NotesPanel projectId={PROJECT} />);
    await screen.findAllByTestId("note-item");

    await user.click(screen.getByRole("button", { name: "Nova nota" }));
    const composer = screen.getByTestId("note-composer");
    await user.type(within(composer).getByLabelText("Nota"), "Reunião com o cliente");
    await user.selectOptions(within(composer).getByLabelText("Categoria"), "meeting");
    await user.type(within(composer).getByLabelText("Etiquetas"), "#Infra, cliente");
    await user.click(within(composer).getByRole("button", { name: "Guardar nota" }));

    await waitFor(() => expect(createNote).toHaveBeenCalledTimes(1));
    expect(createNote).toHaveBeenCalledWith(PROJECT, {
      body_md: "Reunião com o cliente",
      category: "meeting",
      tags: ["infra", "cliente"],
      source: "text",
    });
  });

  it("saves on Cmd/Ctrl+Enter", async () => {
    const user = userEvent.setup();
    render(<NotesPanel projectId={PROJECT} />);
    await screen.findAllByTestId("note-item");

    await user.click(screen.getByRole("button", { name: "Nova nota" }));
    await user.type(screen.getByLabelText("Nota"), "Rápida");
    await user.keyboard("{Control>}{Enter}{/Control}");

    await waitFor(() => expect(createNote).toHaveBeenCalledTimes(1));
    expect(createNote.mock.calls[0]?.[1]).toMatchObject({ body_md: "Rápida" });
  });

  it("edits and deletes a note, the delete behind a confirmation", async () => {
    const user = userEvent.setup();
    render(<NotesPanel projectId={PROJECT} />);
    const items = await screen.findAllByTestId("note-item");
    const first = items[0]!;

    await user.click(within(first).getByRole("button", { name: "Editar nota" }));
    const body = within(first).getByLabelText("Corpo da nota");
    await user.clear(body);
    await user.type(body, "Decidido: Postgres.");
    await user.click(within(first).getByRole("button", { name: "Guardar" }));

    await waitFor(() => expect(updateNote).toHaveBeenCalledTimes(1));
    expect(updateNote.mock.calls[0]?.[1]).toMatchObject({ body_md: "Decidido: Postgres." });

    await user.click(within(first).getByRole("button", { name: "Eliminar nota" }));
    expect(deleteNote).not.toHaveBeenCalled();
    await user.click(within(first).getByRole("button", { name: "Confirmar eliminação da nota" }));
    await waitFor(() => expect(deleteNote).toHaveBeenCalledWith(makeNote().id));
  });

  it("surfaces a failed load as inline error text", async () => {
    listNotes.mockResolvedValueOnce({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    render(<NotesPanel projectId={PROJECT} />);

    expect(await screen.findByTestId("notes-error")).toHaveTextContent(
      "Sessão de administrador necessária.",
    );
  });
});

describe("NotesPanel — dictation", () => {
  it("streams the recognised text into the textarea and stores the note as voice", async () => {
    const user = userEvent.setup();
    render(<NotesPanel projectId={PROJECT} />);
    await screen.findAllByTestId("note-item");

    await user.click(screen.getByRole("button", { name: "Nova nota" }));
    await user.click(await screen.findByTestId("dictation-button"));

    expect(screen.getByTestId("dictation-button")).toHaveAttribute("data-recording", "true");

    // Interim text is replaced as it settles, so the field never stutters.
    recognizer.handlers?.onChunk?.({ final: "", interim: "reuni" });
    await waitFor(() => expect(screen.getByLabelText("Nota")).toHaveValue("reuni"));
    recognizer.handlers?.onChunk?.({ final: "reunião com o cliente", interim: "" });
    await waitFor(() => expect(screen.getByLabelText("Nota")).toHaveValue("reunião com o cliente"));

    await user.click(screen.getByTestId("dictation-button"));
    expect(recognizer.stopped).toBe(1);
    await waitFor(() =>
      expect(screen.getByTestId("dictation-button")).toHaveAttribute("data-recording", "false"),
    );

    await user.click(screen.getByRole("button", { name: "Guardar nota" }));
    await waitFor(() => expect(createNote).toHaveBeenCalledTimes(1));
    expect(createNote.mock.calls[0]?.[1]).toMatchObject({
      body_md: "reunião com o cliente",
      source: "voice",
    });
  });

  it("replaces the button with a muted note where the browser cannot dictate", async () => {
    recognizer.supported = false;
    const user = userEvent.setup();
    render(<NotesPanel projectId={PROJECT} />);
    await screen.findAllByTestId("note-item");

    await user.click(screen.getByRole("button", { name: "Nova nota" }));

    expect(await screen.findByTestId("dictation-unsupported")).toHaveTextContent(
      // A sentence, sentence case.
      "Este browser não permite ditar.",
    );
    expect(screen.queryByTestId("dictation-button")).not.toBeInTheDocument();
  });
});
