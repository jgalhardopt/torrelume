/**
 * The three `/contactos` routes as the server renders them: the failed read (an
 * `ErrorState` with a retry), the list, and a 404 for a person or organisation that is not there.
 * The pages are async server components: the test awaits them and renders the element.
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const notFound = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
);
vi.mock("next/navigation", () => ({
  notFound,
  redirect: vi.fn(),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

const actions = vi.hoisted(() => ({
  listDirectory: vi.fn(),
  getContact: vi.fn(),
  getOrganization: vi.fn(),
}));
vi.mock("@/actions/contacts", () => actions);
vi.mock("@/actions/crm", () => ({}));

const { default: ContactosPage } = await import("./page");
const { default: ContactPage } = await import("./[id]/page");
const { default: OrganizationPage } = await import("./organizacoes/[id]/page");
const { default: ContactosLoading } = await import("./loading");

const fail = (code: string, message: string) => ({ ok: false, error: { code, message } });

beforeEach(() => vi.clearAllMocks());

describe("/contactos", () => {
  it("a failed read shows the error and a retry, not an empty list", async () => {
    actions.listDirectory.mockResolvedValue(fail("internal_error", "A base de dados demorou."));
    render(await ContactosPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByText("Não foi possível ler os contactos.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Tentar de novo" })).toHaveAttribute(
      "href",
      "/contactos",
    );
    expect(screen.queryByText("Ainda não há pessoas.")).toBeNull();
  });

  it("renders the list, on the tab the URL asks for", async () => {
    actions.listDirectory.mockResolvedValue({
      ok: true,
      contacts: [],
      organizations: [],
      truncated: false,
    });
    render(await ContactosPage({ searchParams: Promise.resolve({ tab: "organizacoes" }) }));
    expect(screen.getByText("Ainda não há organizações.")).toBeInTheDocument();
  });

  it("has a loading shape", () => {
    render(<ContactosLoading />);
    expect(screen.getByText("A carregar a lista de contactos")).toBeInTheDocument();
  });
});

describe("a person or organisation that is not there", () => {
  it("is a 404 for a person", async () => {
    actions.getContact.mockResolvedValue(fail("not_found", "Pessoa não encontrada."));
    await expect(ContactPage({ params: Promise.resolve({ id: "x" }) })).rejects.toThrow(
      "NEXT_NOT_FOUND",
    );
  });

  it("is a 404 for an organisation", async () => {
    actions.getOrganization.mockResolvedValue(fail("not_found", "Organização não encontrada."));
    await expect(OrganizationPage({ params: Promise.resolve({ id: "x" }) })).rejects.toThrow(
      "NEXT_NOT_FOUND",
    );
  });

  it("another failure is an error with a retry, not a 404", async () => {
    actions.getContact.mockResolvedValue(fail("internal_error", "Sem ligação."));
    render(await ContactPage({ params: Promise.resolve({ id: "abc" }) }));
    expect(notFound).not.toHaveBeenCalled();
    expect(screen.getByText("Não foi possível ler esta pessoa.")).toBeInTheDocument();
  });
});
