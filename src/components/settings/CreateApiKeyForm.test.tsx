/**
 * A global key is created under a warning: it bypasses mandates and exists
 * only for the Hermes profiles. Nothing is sent until the owner acknowledges it; the audit row
 * is the database's (migration 081 trigger, supabase/tests/099-global-keys.test.sql §5).
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const createApiKey = vi.fn();

vi.mock("@/actions/settings", () => ({ createApiKey }));

const { CreateApiKeyForm, GLOBAL_KEY_WARNING } = await import("./CreateApiKeyForm");

const KEY = "gsk_0123456789abcdef0123456789abcdef";

beforeEach(() => {
  vi.clearAllMocks();
  createApiKey.mockResolvedValue({ ok: true, id: "k1", key: KEY, prefix: KEY.slice(0, 8) });
});

async function fill(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("Nome da chave (a fonte)"), "hermes:dev");
  await user.click(screen.getByRole("checkbox", { name: /^Ingestão/ }));
}

describe("CreateApiKeyForm", () => {
  it("warns, before creation, that a global key bypasses mandates and points to a mandate instead", () => {
    render(<CreateApiKeyForm />);
    const warning = screen.getByTestId("global-key-warning");
    expect(warning).toHaveTextContent("não passa por mandatos");
    expect(warning).toHaveTextContent("Para qualquer outro agente, cria um mandato na Sentinela");
    expect(warning).toHaveTextContent("cria um mandato na Sentinela");
    expect(GLOBAL_KEY_WARNING).toContain("sem limite de projeto, capacidade ou orçamento");
    // The warning comes before the button that creates the key.
    const button = screen.getByRole("button", { name: "Criar chave" });
    expect(warning.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("sends nothing until the warning is acknowledged", async () => {
    const user = userEvent.setup();
    render(<CreateApiKeyForm />);
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Criar chave" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Confirma que percebeste que esta chave não passa por mandatos.",
    );
    expect(createApiKey).not.toHaveBeenCalled();
  });

  it("acknowledged, it creates the key and shows it once", async () => {
    const user = userEvent.setup();
    render(<CreateApiKeyForm />);
    await fill(user);
    await user.click(screen.getByRole("checkbox", { name: /Percebi: é uma chave global/ }));
    await user.click(screen.getByRole("button", { name: "Criar chave" }));
    expect(await screen.findByText(KEY)).toBeInTheDocument();
    expect(createApiKey).toHaveBeenCalledWith("hermes:dev", ["ingest"]);
  });

  it("drops the plaintext box once that key is revoked", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<CreateApiKeyForm />);
    await fill(user);
    await user.click(screen.getByRole("checkbox", { name: /Percebi: é uma chave global/ }));
    await user.click(screen.getByRole("button", { name: "Criar chave" }));
    expect(await screen.findByText(KEY)).toBeInTheDocument();
    rerender(<CreateApiKeyForm revokedPrefixes={[KEY.slice(0, 8)]} />);
    expect(screen.queryByText(KEY)).not.toBeInTheDocument();
  });
});
