import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Wordmark } from "./Wordmark";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Wordmark", () => {
  it("draws the app's own mark and says its name once", () => {
    const { container } = render(<Wordmark />);
    expect(screen.getByRole("link", { name: "Torrelume" })).toHaveAttribute("href", "/");
    expect(screen.getByTestId("app-mark")).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
  });

  it("uses the install's own logo when one is configured", () => {
    vi.stubEnv("NEXT_PUBLIC_LOGO_URL", "/brand/logo.png");
    const { container } = render(<Wordmark compact />);
    expect(container.querySelector("img")?.getAttribute("src")).toContain("logo.png");
    expect(screen.queryByTestId("app-mark")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Torrelume" })).toBeInTheDocument();
  });

  it.each(["https://evil.example/x.png", "//evil.example/x.png", "javascript:alert(1)"])(
    "ignores %s: only a path on this host",
    (value) => {
      vi.stubEnv("NEXT_PUBLIC_LOGO_URL", value);
      render(<Wordmark />);
      expect(screen.getByTestId("app-mark")).toBeInTheDocument();
    },
  );
});
