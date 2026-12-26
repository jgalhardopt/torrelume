import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const saveMailDigestSettings = vi.fn();
vi.mock("@/actions/mail-digest", () => ({ saveMailDigestSettings }));

const { MailDigestPanel } = await import("./MailDigestPanel");

const ACC1 = "11111111-1111-4111-8111-111111111111";
const ACC2 = "22222222-2222-4222-8222-222222222222";
const SETTINGS = {
  enabled: false,
  account_ids: [],
  folders: ["INBOX"],
  times: ["08:15"],
  weekdays: [1, 2, 3, 4, 5],
};
const ACCOUNTS = [
  { id: ACC1, label: "Gmail", email: "alex@gmail.test" },
  { id: ACC2, label: "Trabalho", email: "alex@example.test" },
];

beforeEach(() => {
  saveMailDigestSettings.mockReset();
  saveMailDigestSettings.mockResolvedValue({ ok: true });
});

describe("MailDigestPanel", () => {
  it("says headers only and offers no content option", () => {
    render(<MailDigestPanel settings={SETTINGS} accounts={ACCOUNTS} runs={[]} />);
    expect(screen.getByText("Só cabeçalhos, nunca o conteúdo.")).toBeInTheDocument();
    expect(screen.queryByLabelText(/conteúdo/i)).toBeNull();
    expect(screen.getByText("Ainda nenhum.")).toBeInTheDocument();
  });

  it("saves the accounts, times, days and folders Alex chose", async () => {
    const user = userEvent.setup();
    render(<MailDigestPanel settings={SETTINGS} accounts={ACCOUNTS} runs={[]} />);
    await user.click(screen.getByLabelText("Ativo"));
    await user.click(screen.getByLabelText(/Gmail/));
    const times = screen.getByLabelText("Horas (Lisboa)");
    await user.clear(times);
    await user.type(times, "08:15, 18:00");
    await user.click(screen.getByLabelText("Sáb"));
    const folders = screen.getByLabelText("Pastas");
    await user.clear(folders);
    // `[[` is a literal "[" for user-event.
    await user.type(folders, "INBOX, [[Gmail]/All Mail");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    expect(saveMailDigestSettings).toHaveBeenCalledWith({
      enabled: true,
      account_ids: [ACC1],
      times: ["08:15", "18:00"],
      weekdays: [1, 2, 3, 4, 5, 6],
      // A folder name keeps its space.
      folders: ["INBOX", "[Gmail]/All Mail"],
    });
    expect(await screen.findByRole("status")).toHaveTextContent("Guardado.");
  });

  it("shows the action's message when it refuses", async () => {
    saveMailDigestSettings.mockResolvedValue({
      ok: false,
      error: { code: "validation_failed", message: "Horas inválidas: usa HH:MM, de 1 a 6 horas." },
    });
    const user = userEvent.setup();
    render(<MailDigestPanel settings={SETTINGS} accounts={ACCOUNTS} runs={[]} />);
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Horas inválidas");
  });

  it("with no account open to Atlas, says where to open one", () => {
    render(<MailDigestPanel settings={SETTINGS} accounts={[]} runs={[]} />);
    expect(screen.getByTestId("mail-digest-no-accounts")).toHaveTextContent("Correio");
  });

  it("lists the last runs with status and a count, never a subject", () => {
    render(
      <MailDigestPanel
        settings={SETTINGS}
        accounts={ACCOUNTS}
        runs={[
          { slot_at: "2026-12-10T08:15:00Z", status: "ok", reason: null, total: 12 },
          {
            slot_at: "2026-12-09T08:15:00Z",
            status: "refused",
            reason: "no_mail_key",
            total: null,
          },
        ]}
      />,
    );
    const list = screen.getByTestId("mail-digest-runs");
    expect(list).toHaveTextContent("10/12, 08:15");
    expect(list).toHaveTextContent("feito");
    expect(list).toHaveTextContent("12 mensagens");
    expect(list).toHaveTextContent("recusado");
    expect(list).toHaveTextContent("Parar tudo");
  });
});
