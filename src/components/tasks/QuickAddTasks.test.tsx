import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { AgentOption } from "@/components/slide-over/types";

import {
  QuickAddTasks,
  parseQuickTask,
  parseQuickTasks,
  type QuickAddResult,
  type QuickTaskDraft,
} from "./QuickAddTasks";

type SubmitFn = (drafts: readonly QuickTaskDraft[]) => Promise<QuickAddResult>;

/**
 * The multi-add composer. The parser is a pure function, so most of the behaviour is
 * tested without rendering anything; the component tests only cover the two ways a batch is
 * assembled and the fact that it stays open afterwards.
 */

const DEV: AgentOption = {
  id: "aaaaaaaa-0000-4000-8000-000000000001",
  name: "dev",
  slug: "dev",
  kind: "ai",
};
const OWNER: AgentOption = {
  id: "aaaaaaaa-0000-4000-8000-000000000002",
  name: "Alex",
  slug: "owner",
  kind: "human",
};
const AGENTS = [DEV, OWNER];

describe("parseQuickTasks", () => {
  it("makes one task per non-empty line, in order, medium by default", () => {
    const drafts = parseQuickTasks("Primeira\n\n   \nSegunda\n", AGENTS);

    expect(drafts.map((draft) => draft.title)).toEqual(["Primeira", "Segunda"]);
    expect(drafts[0]?.priority).toBe("medium");
    expect(drafts[0]?.is_ai_blocker).toBe(false);
    expect(drafts[0]?.deadline_at).toBeNull();
    expect(drafts[0]?.assignee_id).toBeNull();
  });

  it("reads the priority prefixes: !! urgente, ! alta, ~ baixa", () => {
    const drafts = parseQuickTasks("!! Arde\n! Importante\n~ Um dia\nNormal", AGENTS);

    expect(drafts.map((draft) => draft.priority)).toEqual(["urgent", "high", "low", "medium"]);
    expect(drafts[0]?.title).toBe("Arde");
    expect(drafts[2]?.title).toBe("Um dia");
  });

  it("matches a trailing @nome against the agents, case-insensitively, by name or slug", () => {
    const [byName, bySlug, byCase] = parseQuickTasks(
      "Rever contrato @dev\nLigar ao cliente @owner\nPreparar demo @ALEX",
      AGENTS,
    );

    expect(byName).toMatchObject({ title: "Rever contrato", assignee_id: DEV.id });
    expect(bySlug).toMatchObject({ title: "Ligar ao cliente", assignee_id: OWNER.id });
    expect(byCase).toMatchObject({ title: "Preparar demo", assignee_id: OWNER.id });
  });

  it("keeps an unknown @handle in the title instead of dropping the word", () => {
    const [draft] = parseQuickTasks("Escrever proposta @cliente", AGENTS);

    expect(draft?.title).toBe("Escrever proposta @cliente");
    expect(draft?.assignee_id).toBeNull();
  });

  it("reads #hitl and a trailing date, in any order, and drops them from the title", () => {
    const [draft] = parseQuickTasks("Aprovar orçamento #hitl 2026-09-30 @dev", AGENTS);

    expect(draft?.title).toBe("Aprovar orçamento");
    expect(draft?.is_ai_blocker).toBe(true);
    expect(draft?.assignee_id).toBe(DEV.id);

    // End of the written day in the instance's zone (23:59 in Lisbon, summer time): a deadline "on
    // the 30th" is not 00:00.
    expect(draft?.deadline_at).toBe("2026-09-30T22:59:00.000Z");
  });

  it("treats an impossible date as ordinary words", () => {
    const draft = parseQuickTask("Entregar 2026-02-31", AGENTS);

    expect(draft?.title).toBe("Entregar 2026-02-31");
    expect(draft?.deadline_at).toBeNull();
  });

  it("returns nothing for a line that is only marks", () => {
    expect(parseQuickTask("!!", AGENTS)).toBeNull();
    expect(parseQuickTasks("~ #hitl\n   \n!", AGENTS)).toEqual([]);
  });

  it("truncates a title to the 200 characters the database allows", () => {
    const [draft] = parseQuickTasks("x".repeat(260), AGENTS);

    expect(draft?.title).toHaveLength(200);
  });
});

describe("QuickAddTasks — lista", () => {
  it("previews every parsed line and submits the whole batch once", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn<SubmitFn>(async () => ({ ok: true as const }));

    render(<QuickAddTasks agents={AGENTS} onSubmit={onSubmit} onClose={vi.fn()} />);

    await user.type(
      screen.getByTestId("quick-add-textarea"),
      "!! Rever contrato @dev{Enter}Marcar reunião #hitl",
    );

    const preview = screen.getByTestId("quick-add-preview");
    expect(within(preview).getAllByTestId("quick-add-preview-item")).toHaveLength(2);

    const submit = screen.getByTestId("quick-add-submit");
    expect(submit).toHaveTextContent("Criar 2 tarefas");
    await user.click(submit);

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({
        title: "Rever contrato",
        priority: "urgent",
        assignee_id: DEV.id,
      }),
      expect.objectContaining({ title: "Marcar reunião", is_ai_blocker: true }),
    ]);
  });

  it("empties itself but stays open after a successful batch", async () => {
    const user = userEvent.setup();
    render(
      <QuickAddTasks
        agents={AGENTS}
        onSubmit={async () => ({ ok: true as const })}
        onClose={vi.fn()}
      />,
    );

    await user.type(screen.getByTestId("quick-add-textarea"), "Uma tarefa");
    await user.click(screen.getByTestId("quick-add-submit"));

    await waitFor(() => expect(screen.getByTestId("quick-add-textarea")).toHaveValue(""));
    expect(screen.getByTestId("quick-add-tasks")).toBeInTheDocument();
    expect(screen.getByTestId("quick-add-submit")).toBeDisabled();
  });

  it("shows a failed batch inline and keeps the text", async () => {
    const user = userEvent.setup();
    render(
      <QuickAddTasks
        agents={AGENTS}
        onSubmit={async () => ({
          ok: false as const,
          error: { message: "Projeto não encontrado." },
        })}
        onClose={vi.fn()}
      />,
    );

    await user.type(screen.getByTestId("quick-add-textarea"), "Uma tarefa");
    await user.click(screen.getByTestId("quick-add-submit"));

    expect(await screen.findByRole("alert")).toHaveTextContent("Projeto não encontrado.");
    expect(screen.getByTestId("quick-add-textarea")).toHaveValue("Uma tarefa");
  });
});

describe("QuickAddTasks — uma a uma", () => {
  it("adds a chip on Enter, keeps focus, and removes the last chip on Backspace", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn<SubmitFn>(async () => ({ ok: true as const }));

    render(<QuickAddTasks agents={AGENTS} onSubmit={onSubmit} onClose={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Uma a uma" }));

    const input = screen.getByTestId("quick-add-input");
    await user.type(input, "Primeira{Enter}! Segunda{Enter}");

    expect(screen.getAllByTestId("quick-add-preview-item")).toHaveLength(2);
    expect(input).toHaveValue("");
    expect(input).toHaveFocus();

    await user.keyboard("{Backspace}");
    expect(screen.getAllByTestId("quick-add-preview-item")).toHaveLength(1);

    await user.click(screen.getByTestId("quick-add-submit"));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({ title: "Primeira", priority: "medium" }),
    ]);
  });
});

describe("QuickAddTasks — auto-resize", () => {
  it("grows the textarea to the content height", async () => {
    const user = userEvent.setup();
    render(<QuickAddTasks agents={AGENTS} onSubmit={vi.fn()} onClose={vi.fn()} />);

    const textarea = screen.getByTestId("quick-add-textarea") as HTMLTextAreaElement;
    // jsdom has no layout engine, so `scrollHeight` is stubbed to a content-derived height.
    Object.defineProperty(textarea, "scrollHeight", { configurable: true, get: () => 220 });

    await user.type(textarea, "Primeira\nSegunda\nTerceira");

    await waitFor(() => expect(textarea.style.height).toBe("220px"));
  });
});
