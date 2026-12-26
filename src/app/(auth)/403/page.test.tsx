import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getUser = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser } }) }));

const { default: ForbiddenPage } = await import("./page");

const signedInAs = (email: string) =>
  getUser.mockResolvedValue({ data: { user: { id: "u1", email } }, error: null });

beforeEach(() => vi.stubEnv("ADMIN_EMAIL", "owner@example.com"));
afterEach(() => vi.unstubAllEnvs());

describe("/403", () => {
  it("names the setup command to the admin whose account has no role yet", async () => {
    signedInAs("Owner@example.com");
    render(await ForbiddenPage());
    expect(screen.getByText(/npm run setup/)).toBeInTheDocument();
  });

  it("says nothing about the install to anybody else", async () => {
    signedInAs("someone@else.example");
    render(await ForbiddenPage());
    expect(screen.queryByText(/npm run setup/)).toBeNull();
    expect(screen.getByRole("button", { name: "Terminar sessão" })).toBeInTheDocument();
  });

  it("still renders when the auth server cannot be reached", async () => {
    getUser.mockRejectedValue(new Error("down"));
    render(await ForbiddenPage());
    expect(screen.queryByText(/npm run setup/)).toBeNull();
  });
});
