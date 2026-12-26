import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const delegateTask = vi.fn();
const undelegateTask = vi.fn();
const listProjectRepos = vi.fn();

vi.mock("@/actions/delegate", () => ({ delegateTask, undelegateTask }));
vi.mock("@/actions/project-repos", () => ({ listProjectRepos }));

const { DelegateButton } = await import("./DelegateButton");

const AI_AGENTS = [
  { id: "ai-1", name: "dev", slug: "dev", kind: "ai" as const },
  { id: "ai-2", name: "ops", slug: "ops", kind: "ai" as const },
];

const TASK_TODO = {
  id: "task-1",
  assignee_type: "unassigned" as const,
  status: "todo" as const,
  project_id: null,
  repo_id: null,
};
const TASK_DELEGATED = {
  id: "task-1",
  assignee_type: "ai" as const,
  status: "in_progress" as const,
  project_id: null,
  repo_id: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  listProjectRepos.mockResolvedValue({ ok: true, repos: [] });
});

describe("DelegateButton", () => {
  it("delegates the picked AI agent and shows the success state (teal)", async () => {
    const user = userEvent.setup();
    delegateTask.mockResolvedValue({ ok: true });

    render(<DelegateButton task={TASK_TODO} agents={AI_AGENTS} />);

    await user.selectOptions(screen.getByTestId("assignee-picker"), "ai-1");
    await user.click(screen.getByRole("button", { name: "Delegar" }));

    expect(delegateTask).toHaveBeenCalledWith({
      taskId: "task-1",
      agentId: "ai-1",
      brief: undefined,
    });
    expect(await screen.findByText("Delegado com sucesso.")).toHaveClass("text-teal");
  });

  it("shows the pending label while the transition is in flight", async () => {
    const user = userEvent.setup();
    let resolveDelegate: (value: { ok: true }) => void = () => {};
    delegateTask.mockReturnValue(
      new Promise((resolve) => {
        resolveDelegate = resolve as (value: { ok: true }) => void;
      }),
    );

    render(<DelegateButton task={TASK_TODO} agents={AI_AGENTS} />);
    await user.selectOptions(screen.getByTestId("assignee-picker"), "ai-1");
    await user.click(screen.getByRole("button", { name: "Delegar" }));

    expect(await screen.findByRole("button", { name: "A delegar…" })).toBeDisabled();

    await act(async () => {
      resolveDelegate({ ok: true });
    });
  });

  it("shows the error text (terracotta) when delegateTask fails", async () => {
    const user = userEvent.setup();
    delegateTask.mockResolvedValue({
      ok: false,
      error: { code: "internal_error", message: "Hermes indisponível." },
    });

    render(<DelegateButton task={TASK_TODO} agents={AI_AGENTS} />);
    await user.selectOptions(screen.getByTestId("assignee-picker"), "ai-1");
    await user.click(screen.getByRole("button", { name: "Delegar" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Hermes indisponível.");
    expect(alert).toHaveClass("text-terracotta");
  });

  it("shows nobody chosen until one is, and sends the only agent there is", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<DelegateButton task={TASK_TODO} agents={AI_AGENTS} />);
    expect(screen.getByRole("combobox")).toHaveDisplayValue("Escolhe o agente…");
    unmount();

    delegateTask.mockResolvedValue({ ok: true });
    render(<DelegateButton task={TASK_TODO} agents={AI_AGENTS.slice(0, 1)} />);
    expect(screen.getByRole("combobox")).toHaveDisplayValue("dev");
    await user.click(screen.getByRole("button", { name: "Delegar" }));
    expect(delegateTask).toHaveBeenCalledWith(expect.objectContaining({ agentId: "ai-1" }));
  });

  it("links to Settings when there is no agent", () => {
    render(<DelegateButton task={TASK_TODO} agents={[]} />);
    expect(screen.getByRole("link", { name: "Adicionar um agente" })).toHaveAttribute(
      "href",
      "/settings#agents",
    );
  });

  it("blocks delegation with an inline error when no agent is picked", async () => {
    const user = userEvent.setup();
    render(<DelegateButton task={TASK_TODO} agents={AI_AGENTS} />);

    await user.click(screen.getByRole("button", { name: "Delegar" }));

    // pt-PT, the app's "tu" register, "agente" for "AI".
    expect(await screen.findByRole("alert")).toHaveTextContent("Escolhe um agente.");
    expect(delegateTask).not.toHaveBeenCalled();
  });

  it("shows 'Cancelar delegação' instead of the form when the task is already delegated and running", async () => {
    const user = userEvent.setup();
    undelegateTask.mockResolvedValue({ ok: true });

    render(<DelegateButton task={TASK_DELEGATED} agents={AI_AGENTS} />);

    expect(screen.queryByTestId("assignee-picker")).not.toBeInTheDocument();
    const cancelButton = screen.getByRole("button", { name: "Cancelar delegação" });

    await user.click(cancelButton);
    expect(undelegateTask).toHaveBeenCalledWith("task-1");
  });
});
