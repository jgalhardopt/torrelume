import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("./actions", () => ({ requestLoginCode: vi.fn(), verifyLoginCode: vi.fn() }));

const { default: LoginPage } = await import("./page");

const page = async () => render(await LoginPage({ searchParams: Promise.resolve({}) }));

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.example.com");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "key");
  vi.stubEnv("ADMIN_EMAIL", "owner@example.com");
  vi.stubEnv("LOGIN_PREFILL_EMAIL", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("the login page", () => {
  it("does not tell an anonymous visitor who the admin is", async () => {
    const { container } = await page();
    expect(screen.getByLabelText("Email")).toHaveValue("");
    expect(container.innerHTML).not.toContain("owner@example.com");
  });

  it("prefills the address only where the install asks for it", async () => {
    vi.stubEnv("LOGIN_PREFILL_EMAIL", "1");
    await page();
    expect(screen.getByLabelText("Email")).toHaveValue("owner@example.com");
  });

  it("offers no email on an install that sends none, and says how to get a code", async () => {
    vi.stubEnv("LOGIN_MAIL_HOST", "none");
    await page();
    expect(screen.getByText(/npm run admin:code/)).toBeInTheDocument();
    expect(screen.getByLabelText("Código")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /email/ })).toBeNull();
  });

  it("names the setup command and the missing settings instead of a dead form", async () => {
    vi.stubEnv("ADMIN_EMAIL", " ");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    await page();
    expect(screen.getByRole("alert")).toHaveTextContent("npm run setup");
    expect(screen.getByText("ADMIN_EMAIL")).toBeInTheDocument();
    expect(screen.getByText("NEXT_PUBLIC_SUPABASE_URL")).toBeInTheDocument();
    expect(screen.queryByLabelText("Email")).toBeNull();
  });
});
