import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import ShareNotFound from "./not-found";

describe("share not-found page", () => {
  it("has a real page heading, so the guest (and a screen reader) knows where they are", () => {
    render(<ShareNotFound />);

    expect(screen.getByRole("heading", { level: 1, name: /Link inválido/ })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("não existe, foi desativado ou já expirou");
  });
});
