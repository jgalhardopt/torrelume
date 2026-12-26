import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const createShareLink = vi.fn();
const revokeShareLink = vi.fn();
const listShareLinks = vi.fn();

vi.mock("@/actions/share", () => ({ createShareLink, revokeShareLink, listShareLinks }));

const { ShareDialog } = await import("./ShareDialog");

const PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const LINK_ID = "22222222-2222-4222-8222-222222222222";
const URL_ONCE = "https://app.example.com/share/TOKEN-SHOWN-ONCE";

const LINK = {
  id: LINK_ID,
  label: "Cliente X",
  scope: "project" as const,
  project_id: PROJECT_ID,
  task_ids: null,
  can_complete: true,
  can_notes: false,
  expires_at: null,
  revoked_at: null,
  uses: 4,
  last_used_at: "2026-09-15T10:00:00.000Z",
  created_at: "2026-09-01T10:00:00.000Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  listShareLinks.mockResolvedValue({ ok: true, links: [] });
  createShareLink.mockResolvedValue({ ok: true, id: LINK_ID, token: "t", url: URL_ONCE });
  revokeShareLink.mockResolvedValue({ ok: true });
});

describe("ShareDialog — project scope", () => {
  it("creates a link for the project and shows the URL once", async () => {
    const user = userEvent.setup();
    render(
      <ShareDialog
        target={{ scope: "project", projectId: PROJECT_ID, name: "Example Studio" }}
        onClose={vi.fn()}
      />,
    );

    expect(await screen.findByTestId("share-scope-summary")).toHaveTextContent(
      "Projeto: Example Studio",
    );
    await user.click(screen.getByTestId("share-create"));

    await waitFor(() => expect(createShareLink).toHaveBeenCalledTimes(1));
    expect(createShareLink).toHaveBeenCalledWith(
      expect.objectContaining({
        label: "Example Studio",
        scope: "project",
        project_id: PROJECT_ID,
        can_complete: true,
      }),
    );

    // The plaintext URL is rendered exactly once, in the copy box, with the "once" warning.
    const created = await screen.findByTestId("share-created");
    expect(within(created).getByText(URL_ONCE)).toBeInTheDocument();
    expect(created).toHaveTextContent("O link só é mostrado uma vez.");
    expect(screen.getAllByText(URL_ONCE)).toHaveLength(1);
    // A link is not an API key: no English key sentence under it.
    expect(created).not.toHaveTextContent("This key will not be shown again");
  });

  it("the close ✕ is in the dialog's header corner, not beside 'Criar link'", async () => {
    render(
      <ShareDialog
        target={{ scope: "project", projectId: PROJECT_ID, name: "Example Studio" }}
        onClose={vi.fn()}
      />,
    );

    const close = await screen.findByRole("button", { name: "Fechar" });
    expect(close.closest("header")).not.toBeNull();
    expect(close.closest("form")).toBeNull();
    // The dialog opens on its first field, not on the ✕ that comes first in the DOM.
    await waitFor(() => expect(screen.getByLabelText("Nome do link")).toHaveFocus());
  });

  it("renders through a portal, outside the calling tree (so the slide-over cannot clip it)", async () => {
    const { container } = render(
      <ShareDialog
        target={{ scope: "project", projectId: PROJECT_ID, name: "Example Studio" }}
        onClose={vi.fn()}
      />,
    );

    await screen.findByTestId("share-dialog");
    // The dialog is not a descendant of the render container; it lives on `document.body`.
    expect(container.querySelector('[data-testid="share-dialog"]')).toBeNull();
    expect(document.body.querySelector('[data-testid="share-dialog"]')).not.toBeNull();
  });

  it("sends the chosen expiry as an ISO instant and never as a day count", async () => {
    const user = userEvent.setup();
    render(
      <ShareDialog
        target={{ scope: "project", projectId: PROJECT_ID, name: "Atlas" }}
        onClose={vi.fn()}
      />,
    );

    await user.selectOptions(screen.getByLabelText("Validade"), "7d");
    await user.click(screen.getByTestId("share-create"));

    await waitFor(() => expect(createShareLink).toHaveBeenCalled());
    const input = createShareLink.mock.calls[0]?.[0] as { expires_at: string | null };
    expect(input.expires_at).not.toBeNull();
    const days = (new Date(input.expires_at as string).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);
  });

  it("sends a null expiry for 'Nunca' and false for a read-only link", async () => {
    const user = userEvent.setup();
    render(
      <ShareDialog
        target={{ scope: "project", projectId: PROJECT_ID, name: "Atlas" }}
        onClose={vi.fn()}
      />,
    );

    await user.selectOptions(screen.getByLabelText("Validade"), "never");
    await user.click(screen.getByLabelText("Permitir concluir tarefas"));
    await user.click(screen.getByTestId("share-create"));

    await waitFor(() => expect(createShareLink).toHaveBeenCalled());
    expect(createShareLink).toHaveBeenCalledWith(
      expect.objectContaining({ expires_at: null, neverExpires: true, can_complete: false }),
    );
  });

  /* ------------------------- notes and short expiry ------------------------ */

  it("sends canNotes and an hour horizon, and defaults a notes link to 3 h", async () => {
    const user = userEvent.setup();
    render(
      <ShareDialog
        target={{ scope: "project", projectId: PROJECT_ID, name: "Atlas" }}
        onClose={vi.fn()}
      />,
    );

    await user.click(screen.getByTestId("share-can-notes"));
    // Enabling notes moves the preset to the owner's three hours.
    expect(screen.getByLabelText("Validade")).toHaveValue("3h");

    await user.click(screen.getByTestId("share-create"));

    await waitFor(() => expect(createShareLink).toHaveBeenCalled());
    expect(createShareLink).toHaveBeenCalledWith(
      expect.objectContaining({ canNotes: true, expiresInHours: 3, expires_at: null }),
    );
  });

  it("offers the agent curl with the notes route and X-Agent-Name once the link exists", async () => {
    const user = userEvent.setup();
    render(
      <ShareDialog
        target={{ scope: "project", projectId: PROJECT_ID, name: "Atlas" }}
        onClose={vi.fn()}
      />,
    );

    await user.click(screen.getByTestId("share-can-notes"));
    await user.click(screen.getByTestId("share-create"));

    const agentBox = await screen.findByTestId("share-agent-curl");
    expect(agentBox).toHaveTextContent("Para agentes");
    expect(agentBox).toHaveTextContent("X-Agent-Name");
    expect(agentBox).toHaveTextContent("https://app.example.com/api/share/TOKEN-SHOWN-ONCE/notes");
  });

  it("never offers notes on a task_list link and hides the curl without the grant", async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <ShareDialog
        target={{ scope: "project", projectId: PROJECT_ID, name: "Atlas" }}
        onClose={vi.fn()}
      />,
    );

    await user.click(screen.getByTestId("share-create"));
    await screen.findByTestId("share-created");
    expect(screen.queryByTestId("share-agent-curl")).not.toBeInTheDocument();
    expect(createShareLink).toHaveBeenCalledWith(expect.objectContaining({ canNotes: false }));
    unmount();

    render(<ShareDialog target={{ scope: "task_list", taskIds: [] }} onClose={vi.fn()} />);
    expect(screen.queryByTestId("share-can-notes")).not.toBeInTheDocument();
  });

  it("says what a guest will see before the link exists", async () => {
    const user = userEvent.setup();
    render(
      <ShareDialog
        target={{ scope: "project", projectId: PROJECT_ID, name: "Atlas" }}
        onClose={vi.fn()}
      />,
    );
    const sees = screen.getByTestId("share-guest-sees");
    expect(sees).toHaveTextContent("todas as tarefas abertas do projeto e a sua descrição");
    expect(sees).not.toHaveTextContent("todas as notas");

    await user.click(screen.getByTestId("share-can-notes"));
    expect(sees).toHaveTextContent("todas as notas do projeto");
    await user.selectOptions(screen.getByLabelText("Validade"), "never");
    expect(sees).toHaveTextContent("Funciona até a revogares.");
  });

  it("lists existing links with uses and last used, and revokes one immediately", async () => {
    listShareLinks.mockResolvedValue({ ok: true, links: [LINK] });
    const user = userEvent.setup();

    render(
      <ShareDialog
        target={{ scope: "project", projectId: PROJECT_ID, name: "Atlas" }}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => expect(listShareLinks).toHaveBeenCalledWith({ projectId: PROJECT_ID }));
    const list = await screen.findByTestId("share-link-list");
    expect(list).toHaveTextContent("Cliente X");
    expect(list).toHaveTextContent("4 usos");
    expect(list).toHaveTextContent("Expira: nunca");

    listShareLinks.mockResolvedValue({
      ok: true,
      links: [{ ...LINK, revoked_at: "2026-09-16T09:00:00.000Z" }],
    });
    // The revoke is two-step: arm, then confirm.
    await user.click(screen.getByRole("button", { name: "Revogar Cliente X" }));
    await user.click(screen.getByRole("button", { name: "Confirmar" }));

    await waitFor(() => expect(revokeShareLink).toHaveBeenCalledWith(LINK_ID));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Revogar Cliente X" })).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("share-link-list")).toHaveTextContent("Revogado");
  });

  it("shows the action's error and creates nothing when the label is empty", async () => {
    const user = userEvent.setup();
    render(
      <ShareDialog
        target={{ scope: "project", projectId: PROJECT_ID, name: "Atlas" }}
        onClose={vi.fn()}
      />,
    );

    await user.clear(screen.getByLabelText("Nome do link"));
    await user.click(screen.getByTestId("share-create"));

    expect(await screen.findByRole("alert")).toHaveTextContent("Dá um nome ao link.");
    expect(createShareLink).not.toHaveBeenCalled();

    createShareLink.mockResolvedValueOnce({
      ok: false,
      error: { code: "internal_error", message: "Falha ao criar o link." },
    });
    await user.type(screen.getByLabelText("Nome do link"), "X");
    await user.click(screen.getByTestId("share-create"));

    expect(await screen.findByRole("alert")).toHaveTextContent("Falha ao criar o link.");
    expect(screen.queryByTestId("share-created")).not.toBeInTheDocument();
  });

  it("closes on Escape without creating anything", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(
      <ShareDialog
        target={{ scope: "project", projectId: PROJECT_ID, name: "Atlas" }}
        onClose={onClose}
      />,
    );

    await screen.findByRole("dialog", { name: "Partilhar" });
    await user.keyboard("{Escape}");

    expect(onClose).toHaveBeenCalled();
    expect(createShareLink).not.toHaveBeenCalled();
  });
});

describe("ShareDialog — task_list scope", () => {
  it("summarises the selection and sends exactly the selected ids", async () => {
    const user = userEvent.setup();
    const taskIds = [
      "44444444-4444-4444-8444-444444444444",
      "55555555-5555-4555-8555-555555555555",
    ];

    render(<ShareDialog target={{ scope: "task_list", taskIds }} onClose={vi.fn()} />);

    expect(await screen.findByTestId("share-scope-summary")).toHaveTextContent(
      "2 tarefas selecionadas",
    );
    await waitFor(() => expect(listShareLinks).toHaveBeenCalledWith({ scope: "task_list" }));

    await user.click(screen.getByTestId("share-create"));

    await waitFor(() => expect(createShareLink).toHaveBeenCalled());
    expect(createShareLink).toHaveBeenCalledWith(
      expect.objectContaining({ scope: "task_list", task_ids: taskIds, label: "2 tarefas" }),
    );
    expect(createShareLink.mock.calls[0]?.[0]).not.toHaveProperty("project_id");
  });

  // J (ADR-0022 D9) — a failed list read is an error with a retry, not "Ainda não há links".
  it("says the links could not be read, with a retry, instead of the empty state", async () => {
    listShareLinks.mockResolvedValueOnce({
      ok: false,
      error: { code: "internal_error", message: "A base de dados não aceitou a operação." },
    });
    render(
      <ShareDialog
        target={{ scope: "project", projectId: PROJECT_ID, name: "Example Studio" }}
        onClose={vi.fn()}
      />,
    );
    expect(
      await screen.findByText("Não foi possível ler os links deste âmbito."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Ainda não há links para este âmbito")).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Ainda não há links para este âmbito")).toBeInTheDocument();
  });
});
