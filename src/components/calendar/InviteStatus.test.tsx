/** The invitation's three states: Teal when sent, Terracotta with Reenviar otherwise. */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { InviteStatus } from "./InviteStatus";

describe("InviteStatus", () => {
  it("sent: «Convite enviado» in Teal, nothing to resend", () => {
    render(<InviteStatus status="sent" onResend={vi.fn()} />);
    const pill = screen.getByText("Convite enviado").closest("[data-tone]");
    expect(pill).toHaveAttribute("data-tone", "teal");
    expect(screen.queryByRole("button", { name: "Reenviar" })).toBeNull();
  });

  it("pending: «A enviar» in Terracotta, with Reenviar", () => {
    render(<InviteStatus status="pending" onResend={vi.fn()} />);
    expect(screen.getByText("A enviar").closest("[data-tone]")).toHaveAttribute(
      "data-tone",
      "terracotta",
    );
    expect(screen.getByRole("button", { name: "Reenviar" })).toBeEnabled();
  });

  it("failed: «Falhou» in Terracotta, the error as its tooltip, Reenviar resends", async () => {
    const onResend = vi.fn();
    render(<InviteStatus status="failed" error="SMTP 535 auth" onResend={onResend} />);
    const pill = screen.getByText("Falhou").closest("[data-tone]");
    expect(pill).toHaveAttribute("data-tone", "terracotta");
    expect(pill).toHaveAttribute("title", "SMTP 535 auth");
    await userEvent.click(screen.getByRole("button", { name: "Reenviar" }));
    expect(onResend).toHaveBeenCalledTimes(1);
  });

  it("while resending the button says so and is disabled", () => {
    render(<InviteStatus status="failed" busy onResend={vi.fn()} />);
    expect(screen.getByRole("button", { name: "A reenviar…" })).toBeDisabled();
  });
});
