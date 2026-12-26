import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LoginState } from "./login-state";

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace, refresh: vi.fn() }) }));

const requestLoginCode = vi.fn();
const verifyLoginCode = vi.fn();
vi.mock("./actions", () => ({
  requestLoginCode: (previous: LoginState, data: FormData) => requestLoginCode(previous, data),
  verifyLoginCode: (previous: LoginState, data: FormData) => verifyLoginCode(previous, data),
}));

const { LoginForm } = await import("./LoginForm");

const sent = (mock: typeof verifyLoginCode): Record<string, unknown> =>
  Object.fromEntries((mock.mock.calls[0]?.[1] as FormData).entries());

beforeEach(() => {
  replace.mockReset();
  requestLoginCode.mockReset().mockResolvedValue({ status: "code", message: "Enviado." });
  verifyLoginCode.mockReset().mockResolvedValue({ status: "ok", message: "", next: "/sala" });
});

describe("LoginForm", () => {
  it("asks for a code by email, then signs in with it", async () => {
    render(<LoginForm next="/analytics" />);
    await userEvent.type(screen.getByLabelText("Email"), "owner@example.com");
    await userEvent.click(screen.getByRole("button", { name: "Enviar código" }));

    await userEvent.type(await screen.findByLabelText("Código do email"), "12345678");
    await userEvent.click(screen.getByRole("button", { name: "Entrar" }));

    await waitFor(() => expect(replace).toHaveBeenCalledWith("/sala"));
    expect(sent(verifyLoginCode)).toEqual({
      email: "owner@example.com",
      code: "12345678",
      next: "/analytics",
    });
  });

  it("takes a code that did not come by email, without asking for one", async () => {
    render(<LoginForm />);
    await userEvent.click(screen.getByRole("button", { name: "Já tenho um código" }));
    await userEvent.type(screen.getByLabelText("Email"), "owner@example.com");
    await userEvent.type(screen.getByLabelText("Código"), "87654321");
    await userEvent.click(screen.getByRole("button", { name: "Entrar" }));

    await waitFor(() => expect(replace).toHaveBeenCalledWith("/sala"));
    expect(requestLoginCode).not.toHaveBeenCalled();
    expect(sent(verifyLoginCode)).toEqual({ email: "owner@example.com", code: "87654321" });
  });

  it("goes back from the code step and keeps what was typed", async () => {
    render(<LoginForm />);
    await userEvent.type(screen.getByLabelText("Email"), "owner@example.com");
    await userEvent.click(screen.getByRole("button", { name: "Já tenho um código" }));
    expect(screen.getByLabelText("Email")).toHaveValue("owner@example.com");
    await userEvent.click(screen.getByRole("button", { name: "Receber um código por email" }));
    expect(screen.getByLabelText("Email")).toHaveValue("owner@example.com");
    expect(screen.getByRole("button", { name: "Enviar código" })).toBeEnabled();
  });
});
