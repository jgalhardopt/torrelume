import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadHelp } from "@/app/(app)/(admin)/manual/actions";
import { useEscapeOverlay } from "@/components/overlay-stack";
import { loadHelpSections } from "@/lib/manual";
import { HelpButton } from "./HelpButton";
import { HELP_DIALOG_TITLE } from "./HelpDialog";

vi.mock("@/app/(app)/(admin)/manual/actions", () => ({ loadHelp: vi.fn() }));
const HELP_SECTIONS = await loadHelpSections();

beforeEach(() => {
  vi.mocked(loadHelp).mockReset();
  vi.mocked(loadHelp).mockResolvedValue({ ok: true, sections: HELP_SECTIONS });
});

// "an information button that opens a popup with instructions for the operator".
describe("HelpButton", () => {
  it("renders a labelled button and no dialog until it is pressed", () => {
    render(<HelpButton />);

    const button = screen.getByRole("button", { name: "Ajuda" });
    expect(button).toHaveAttribute("aria-haspopup", "dialog");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens the manual on click, with every section and a jump chip per section", async () => {
    const user = userEvent.setup();
    render(<HelpButton />);

    await user.click(screen.getByRole("button", { name: "Ajuda" }));

    const dialog = screen.getByRole("dialog", { name: HELP_DIALOG_TITLE });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveFocus();
    expect(screen.getByRole("button", { name: "Ajuda" })).toHaveAttribute("aria-expanded", "true");

    await screen.findByTestId(`help-jump-${HELP_SECTIONS[0]!.id}`);
    for (const section of HELP_SECTIONS) {
      expect(screen.getByRole("heading", { name: section.title })).toBeInTheDocument();
      expect(screen.getByTestId(`help-jump-${section.id}`)).toHaveTextContent(section.label);
    }
    // The manual explains this in the same breath: wiring from any side.
    expect(dialog).toHaveTextContent(/quatro pontos/);
    // The excerpt links to the full printable manual.
    expect(screen.getByTestId("help-manual-link")).toHaveAttribute("href", "/manual");
  });

  it("reads the text once: a second opening shows it at once", async () => {
    const user = userEvent.setup();
    render(<HelpButton />);

    await user.click(screen.getByRole("button", { name: "Ajuda" }));
    await screen.findByTestId("help-jump-canvas");
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Ajuda" }));

    expect(screen.getByTestId("help-jump-canvas")).toBeInTheDocument();
    expect(loadHelp).toHaveBeenCalledTimes(1);
  });

  it("says that the text could not be read, and tries again", async () => {
    const user = userEvent.setup();
    vi.mocked(loadHelp).mockResolvedValueOnce({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    render(<HelpButton />);

    await user.click(screen.getByRole("button", { name: "Ajuda" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Sessão de administrador necessária.",
    );
    // The door to the full manual stays open meanwhile.
    expect(screen.getByTestId("help-manual-link")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByTestId("help-jump-canvas")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("closes on Esc and hands focus back to the button", async () => {
    const user = userEvent.setup();
    render(<HelpButton />);

    await user.click(screen.getByRole("button", { name: "Ajuda" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ajuda" })).toHaveFocus();
  });

  it("closes from the ✕ and from the backdrop, but not from a click inside the panel", async () => {
    const user = userEvent.setup();
    render(<HelpButton />);

    await user.click(screen.getByRole("button", { name: "Ajuda" }));
    await user.click(await screen.findByTestId("help-jump-shortcuts"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByTestId("help-jump-shortcuts")).toHaveAttribute("aria-current", "true");

    await user.click(screen.getByRole("button", { name: "Fechar ajuda" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Ajuda" }));
    await user.click(screen.getByTestId("help-dialog-backdrop"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("closes when a link of the text is followed, and stays when it opens a new tab", async () => {
    const user = userEvent.setup();
    // jsdom cannot navigate: stop the browser's own step, after React has seen the click.
    const stay = (event: Event): void => event.preventDefault();
    window.addEventListener("click", stay);
    try {
      render(<HelpButton />);
      await user.click(screen.getByRole("button", { name: "Ajuda" }));
      const link = (await screen.findAllByRole("link", { name: "Aprovações" }))[0]!;

      await user.keyboard("{Meta>}");
      await user.click(link);
      await user.keyboard("{/Meta}");
      expect(screen.getByRole("dialog")).toBeInTheDocument();

      await user.click(link);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    } finally {
      window.removeEventListener("click", stay);
    }
  });

  it("opens on the ? key from anywhere except a text field", async () => {
    const user = userEvent.setup();
    render(
      <>
        <input aria-label="campo" />
        <HelpButton />
      </>,
    );

    await user.click(screen.getByRole("textbox", { name: "campo" }));
    await user.keyboard("?");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(document.body);
    await user.keyboard("?");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  // Another dialog owns the keyboard while it is open, focus on a button or not.
  it("does not open on ? while another dialog is open", async () => {
    function OtherDialog() {
      useEscapeOverlay(() => undefined);
      return (
        <div role="dialog" aria-modal="true" aria-label="Outro">
          <button type="button">Botão do outro</button>
        </div>
      );
    }
    const user = userEvent.setup();
    render(
      <>
        <HelpButton />
        <OtherDialog />
      </>,
    );

    screen.getByRole("button", { name: "Botão do outro" }).focus();
    await user.keyboard("?");
    expect(screen.queryByRole("dialog", { name: HELP_DIALOG_TITLE })).not.toBeInTheDocument();
  });
});
