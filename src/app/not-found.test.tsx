import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import AdminNotFound from "./(admin)/not-found";
import NotFound from "./not-found";

describe("the 404 pages", () => {
  it.each([
    ["any address", NotFound, "Página não encontrada"],
    ["an id inside the app", AdminNotFound, "Não encontrado"],
  ])("%s: says so and leads back to the control room", (_name, Page, title) => {
    render(<Page />);
    expect(screen.getByRole("heading", { level: 1, name: title })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Voltar à Sala" })).toHaveAttribute("href", "/sala");
  });
});
