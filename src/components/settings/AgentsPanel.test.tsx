import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const createAgent = vi.fn();
const updateAgent = vi.fn();
const setAgentActive = vi.fn();
vi.mock("@/actions/agents", () => ({ createAgent, updateAgent, setAgentActive }));

const { AgentsPanel } = await import("./AgentsPanel");

const agent = (slug: string, extra = {}) => ({
  id: slug,
  slug,
  name: slug.toUpperCase(),
  kind: "ai" as const,
  hermes_profile: null,
  active: true,
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  for (const action of [createAgent, updateAgent, setAgentActive]) {
    action.mockResolvedValue({ ok: true });
  }
});

describe("AgentsPanel", () => {
  it("adds an agent and empties the form", async () => {
    const user = userEvent.setup();
    render(<AgentsPanel agents={[]} />);
    const name = screen.getByLabelText("Nome");
    await user.type(name, "Construtor");
    expect(screen.getByLabelText("Slug (opcional)")).toHaveAttribute("placeholder", "construtor");
    await user.click(screen.getByRole("button", { name: "Adicionar agente" }));

    await waitFor(() =>
      expect(createAgent).toHaveBeenCalledWith({
        name: "Construtor",
        slug: "",
        kind: "ai",
        hermesProfile: "",
      }),
    );
    await waitFor(() => expect(name).toHaveValue(""));
  });

  it("asks for a Hermes profile only for an AI agent", async () => {
    const user = userEvent.setup();
    render(<AgentsPanel agents={[]} />);
    expect(screen.getByLabelText("Perfil do Hermes (opcional)")).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Tipo"), "Pessoa");
    expect(screen.queryByLabelText("Perfil do Hermes (opcional)")).toBeNull();
  });

  it("shows the reason next to the form when the agent is refused", async () => {
    createAgent.mockResolvedValue({
      ok: false,
      error: { code: "conflict", message: "Já existe." },
    });
    const user = userEvent.setup();
    render(<AgentsPanel agents={[]} />);
    await user.type(screen.getByLabelText("Nome"), "Dev");
    await user.click(screen.getByRole("button", { name: "Adicionar agente" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Já existe.");
    expect(screen.getByLabelText("Nome")).toHaveValue("Dev");
  });

  it("renames; the owner and Atlas have no off switch", async () => {
    const user = userEvent.setup();
    render(
      <AgentsPanel agents={[agent("atlas"), agent("dev"), agent("old", { active: false })]} />,
    );
    const [atlas, dev, old] = screen.getAllByTestId("agent-row");
    expect(within(atlas!).queryByRole("button", { name: /Desativar/ })).toBeNull();
    await user.click(within(old!).getByRole("button", { name: "Ativar OLD" }));
    expect(setAgentActive).toHaveBeenCalledWith("old", true);

    await user.click(within(dev!).getByRole("button", { name: "Editar DEV" }));
    const form = screen.getByRole("form", { name: "Editar DEV" });
    await user.clear(within(form).getByLabelText("Nome"));
    await user.type(within(form).getByLabelText("Nome"), "Dev 2");
    await user.click(within(form).getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(updateAgent).toHaveBeenCalledWith({ id: "dev", name: "Dev 2", hermesProfile: "" }),
    );
  });
});
