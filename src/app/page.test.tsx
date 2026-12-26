import { Children, Suspense, isValidElement, type ReactElement, type ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The shell's top bar is a client component (the view toggle writes `?view=list`),
// so rendering the page in jsdom needs a router the same way the slide-over's tests do.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  redirect: vi.fn(),
}));

const { default: Home } = await import("./page");

const withEnv = () => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
  vi.stubEnv("ADMIN_EMAIL", "admin@example.com");
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("canvas page shell", () => {
  it("always renders the top bar wordmark", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    render(Home());

    expect(screen.getByRole("banner")).toHaveTextContent("Torrelume");
  });

  it("degrades to an 'environment not configured' panel instead of crashing the build", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "");
    vi.stubEnv("ADMIN_EMAIL", "");
    render(Home());

    expect(screen.getByRole("main", { name: "Canvas" })).toBeInTheDocument();
    expect(screen.getByText("Ambiente não configurado")).toBeInTheDocument();
  });

  it("still degrades when only ADMIN_EMAIL is missing", () => {
    withEnv();
    vi.stubEnv("ADMIN_EMAIL", "");
    render(Home());

    expect(screen.getByText("Ambiente não configurado")).toBeInTheDocument();
  });

  it("wraps the canvas in a Suspense boundary with a glass skeleton", () => {
    withEnv();

    // The canvas itself is an async Server Component, so only the boundary and its
    // fallback can be exercised in jsdom; the rest is covered by the e2e suite.
    // Provider → Shell → boundary.
    const provider = Home() as ReactElement<{ children: ReactElement<{ children: ReactNode }> }>;
    const boundary = Children.toArray(provider.props.children.props.children).find(
      (child) => isValidElement(child) && child.type === Suspense,
    ) as ReactElement<{ fallback: ReactElement }> | undefined;

    expect(boundary).toBeDefined();

    render(boundary!.props.fallback);
    const main = screen.getByRole("main", { name: "Canvas" });
    expect(main).toHaveAttribute("aria-busy", "true");
    expect(screen.getByText("A carregar o canvas")).toBeInTheDocument();
  });
});
