/**
 * A mandate from a template in two clicks, and its key shown exactly once: never logged,
 * gone from the page (and from React state) once the dialog closes.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { addDays, localDate } from "@/lib/calendar/time";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CreateMandateResult } from "@/actions/mandates";

import { CreateMandateDialog } from "./CreateMandateDialog";
import { FIXTURE_AGENTS, FIXTURE_PRICED, FIXTURE_PROJECTS, FIXTURE_TEMPLATES } from "./fixtures";

// Placeholder in the real shape (gsk_ + 32): the secret scan's filler pattern, never a real key.
const KEY = "gsk_0123456789abcdef0123456789abcdef";
const MANDATE = "bbbbbbbb-0000-4000-8000-000000000009";

const success = (): CreateMandateResult => ({
  ok: true,
  mandateId: MANDATE,
  minted: {
    mandateId: MANDATE,
    key: KEY,
    prefix: "gsk_0123",
    name: "mandate:alex-mac:mac_sessions",
    expiresAt: "2026-12-10T19:30:00.000Z",
  },
});

const VK = {
  id: "aa5e3b67-0000-4000-8000-000000000001",
  value: "sk-bf-00000000-0000-4000-8000-00000000c0de",
};
const apiSuccess = (): CreateMandateResult => ({ ...success(), gatewayKey: VK });

/** The page's own pattern: the dialog exists only while open, so closing drops all its state. */
function Harness({
  createMandate,
  ...setup
}: {
  createMandate: (input: never) => Promise<CreateMandateResult>;
  gatewayConfigured?: boolean;
  pricedModels?: typeof FIXTURE_PRICED;
}) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        abrir
      </button>
      {open ? (
        <CreateMandateDialog
          templates={FIXTURE_TEMPLATES}
          agents={FIXTURE_AGENTS}
          projects={FIXTURE_PROJECTS}
          pricedModels={FIXTURE_PRICED}
          {...setup}
          createMandate={createMandate as never}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

afterEach(() => vi.restoreAllMocks());

describe("CreateMandateDialog", () => {
  it("template → agent → create: two clicks, the template's models, no project unless picked", async () => {
    const user = userEvent.setup();
    const createMandate = vi.fn(async () => success());
    render(<Harness createMandate={createMandate} />);

    await user.click(screen.getByTestId("template-mac_sessions")); // click 1
    await user.selectOptions(screen.getByTestId("mandate-agent"), FIXTURE_AGENTS[2]!.id);
    for (const box of within(screen.getByRole("group", { name: "Projetos" })).queryAllByRole(
      "checkbox",
    )) {
      expect(box).not.toBeChecked();
    }
    await user.click(screen.getByTestId("mandate-create")); // click 2

    expect(createMandate).toHaveBeenCalledWith({
      role: "mac_sessions",
      agentId: FIXTURE_AGENTS[2]!.id,
      projectIds: [],
      models: ["claude-haiku-5-5", "claude-opus-5-6", "claude-sonnet-5-6"],
    });
    expect(await screen.findByTestId("key-once")).toHaveTextContent(KEY);
  });

  it("shows the key once, never logs it, and it is gone after the dialog closes and reopens", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    );
    const user = userEvent.setup();
    render(<Harness createMandate={vi.fn(async () => success())} />);

    await user.click(screen.getByTestId("template-mac_sessions"));
    await user.selectOptions(screen.getByTestId("mandate-agent"), FIXTURE_AGENTS[2]!.id);
    await user.click(screen.getByTestId("mandate-create"));
    expect(await screen.findByText(KEY)).toBeInTheDocument();
    expect(screen.getByText(/não voltará a ser mostrada/)).toBeInTheDocument();

    await user.click(screen.getByTestId("key-once-done"));
    expect(document.body.textContent).not.toContain(KEY);

    await user.click(screen.getByText("abrir"));
    expect(screen.getByTestId("create-mandate")).toBeInTheDocument();
    expect(screen.queryByTestId("key-once")).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain(KEY);

    for (const spy of spies) {
      for (const args of spy.mock.calls) expect(JSON.stringify(args)).not.toContain(KEY);
    }
  });

  it("Escape closes the key dialog too, and the key goes with it", async () => {
    const user = userEvent.setup();
    render(<Harness createMandate={vi.fn(async () => success())} />);
    await user.click(screen.getByTestId("template-mac_sessions"));
    await user.selectOptions(screen.getByTestId("mandate-agent"), FIXTURE_AGENTS[2]!.id);
    await user.click(screen.getByTestId("mandate-create"));
    await screen.findByText(KEY);
    await user.keyboard("{Escape}");
    expect(document.body.textContent).not.toContain(KEY);
  });

  it("on the API meter only priced models: the template's unpriced ones are named and not sent", async () => {
    const user = userEvent.setup();
    const createMandate = vi.fn(async () => success());
    render(<Harness createMandate={createMandate} />);

    await user.click(screen.getByTestId("template-builder"));
    // The template seed names `deepseek-flash` / `deepseek-v4-pro`, which the gateway's sheet does not.
    expect(screen.getByTestId("unpriced-models")).toHaveTextContent(
      "deepseek-flash, deepseek-v4-pro",
    );
    await user.selectOptions(screen.getByTestId("mandate-agent"), FIXTURE_AGENTS[0]!.id);
    expect(screen.getByTestId("mandate-create")).toBeDisabled();

    await user.click(screen.getByRole("checkbox", { name: /deepseek\/deepseek-v4-flash/ }));
    await user.click(screen.getByRole("checkbox", { name: /torrelume/ }));
    await user.click(screen.getByTestId("mandate-create"));
    expect(createMandate).toHaveBeenCalledWith({
      role: "builder",
      agentId: FIXTURE_AGENTS[0]!.id,
      projectIds: [FIXTURE_PROJECTS[0]!.id],
      models: ["deepseek/deepseek-v4-flash"],
    });
  });

  it("the checker keeps its priced, non-Claude default and says 90 days", async () => {
    const user = userEvent.setup();
    render(<Harness createMandate={vi.fn(async () => success())} />);
    expect(screen.getByTestId("template-checker")).toHaveTextContent("90 dias");
    await user.click(screen.getByTestId("template-checker"));
    expect(screen.getByRole("checkbox", { name: /gemini\/gemini-3.5-flash-lite/ })).toBeChecked();
    expect(screen.queryByRole("checkbox", { name: /claude-/ })).not.toBeInTheDocument();
  });

  it.each([
    [{ gatewayConfigured: false }, "Precisa de um gateway de modelos"],
    [{ pricedModels: [] }, "Precisa da tabela de preços"],
  ])("templates this install cannot run come last, off, with the reason (%#)", (setup, reason) => {
    render(<Harness createMandate={vi.fn(async () => success())} {...setup} />);
    const cards = screen.getAllByRole("radio");
    expect(cards[0]).toHaveAttribute("data-testid", "template-mac_sessions");
    expect(cards[0]).toBeEnabled();
    for (const card of cards.slice(1)) {
      expect(card).toBeDisabled();
      expect(card).toHaveTextContent(reason);
    }
    expect(screen.getByTestId("gateway-needed")).toBeInTheDocument();
  });

  it("starts with the template's last day and sends another only when it was picked", async () => {
    const user = userEvent.setup();
    const createMandate = vi.fn(async () => success());
    render(<Harness createMandate={createMandate} />);
    await user.click(screen.getByTestId("template-mac_sessions"));
    await user.selectOptions(screen.getByTestId("mandate-agent"), FIXTURE_AGENTS[0]!.id);

    const day = screen.getByTestId<HTMLInputElement>("mandate-last-day");
    const today = localDate(new Date(), "Europe/Lisbon");
    expect(day.value).toBe(addDays(today, 30));
    const other = addDays(today, 60);
    fireEvent.change(day, { target: { value: other } });
    await user.click(screen.getByTestId("mandate-create"));
    expect(createMandate).toHaveBeenCalledWith(expect.objectContaining({ lastDay: other }));
  });

  it("links to where agents are added", async () => {
    const user = userEvent.setup();
    render(<Harness createMandate={vi.fn(async () => success())} />);
    await user.click(screen.getByTestId("template-mac_sessions"));
    expect(screen.getByRole("link", { name: "Adiciona um agente nas Definições" })).toHaveAttribute(
      "href",
      "/settings#agents",
    );
  });

  it("a refusal is shown and nothing is minted on screen", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        createMandate={vi.fn(async () => ({
          ok: false as const,
          error: { code: "validation_failed" as const, message: "O agente está inativo." },
        }))}
      />,
    );
    await user.click(screen.getByTestId("template-mac_sessions"));
    await user.selectOptions(screen.getByTestId("mandate-agent"), FIXTURE_AGENTS[2]!.id);
    await user.click(screen.getByTestId("mandate-create"));
    expect(await screen.findByRole("alert")).toHaveTextContent("O agente está inativo.");
    expect(screen.queryByTestId("key-once")).not.toBeInTheDocument();
  });

  it("an api mandate: the gateway key shows once next to the torrelume key, never logged, gone on close", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    );
    const user = userEvent.setup();
    render(<Harness createMandate={vi.fn(async () => apiSuccess())} />);
    await user.click(screen.getByTestId("template-builder"));
    await user.selectOptions(screen.getByTestId("mandate-agent"), FIXTURE_AGENTS[0]!.id);
    await user.click(screen.getByRole("checkbox", { name: /deepseek\/deepseek-v4-flash/ }));
    await user.click(screen.getByTestId("mandate-create"));

    const gateway = await screen.findByTestId("gateway-key-once");
    expect(gateway).toHaveTextContent("Chave do gateway LLM");
    expect(screen.getAllByText(VK.value)).toHaveLength(1);
    expect(screen.getAllByText(KEY)).toHaveLength(1);

    await user.click(screen.getByTestId("key-once-done"));
    expect(document.body.textContent).not.toContain(VK.value);
    await user.click(screen.getByText("abrir"));
    expect(screen.queryByTestId("gateway-key-once")).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain(VK.value);
    for (const spy of spies) {
      for (const args of spy.mock.calls) expect(JSON.stringify(args)).not.toContain(VK.value);
    }
  });

  it("a subscription mandate shows no gateway key", async () => {
    const user = userEvent.setup();
    render(<Harness createMandate={vi.fn(async () => success())} />);
    await user.click(screen.getByTestId("template-mac_sessions"));
    await user.selectOptions(screen.getByTestId("mandate-agent"), FIXTURE_AGENTS[2]!.id);
    await user.click(screen.getByTestId("mandate-create"));
    await screen.findByTestId("key-once");
    expect(screen.queryByTestId("gateway-key-once")).not.toBeInTheDocument();
  });

  it("a torrelume mint refused after the gateway key was bound: the gateway key is still shown once, with why", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        createMandate={vi.fn(async () => ({
          ok: false as const,
          mandateId: MANDATE,
          gatewayKey: VK,
          error: {
            code: "internal_error" as const,
            message: "Mandato criado, mas a chave não foi gerada: O agente está inativo.",
          },
        }))}
      />,
    );
    await user.click(screen.getByTestId("template-builder"));
    await user.selectOptions(screen.getByTestId("mandate-agent"), FIXTURE_AGENTS[0]!.id);
    await user.click(screen.getByRole("checkbox", { name: /deepseek\/deepseek-v4-flash/ }));
    await user.click(screen.getByTestId("mandate-create"));
    expect(await screen.findByText(VK.value)).toBeInTheDocument();
    expect(screen.getByTestId("key-once")).toHaveTextContent("a chave não foi gerada");
    await user.click(screen.getByTestId("key-once-done"));
    expect(document.body.textContent).not.toContain(VK.value);
  });
});
