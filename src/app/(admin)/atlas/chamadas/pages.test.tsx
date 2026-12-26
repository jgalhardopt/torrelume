/**
 * The two `/atlas/chamadas` routes as the server renders them: a failed read (an
 * `ErrorState` with a retry, not an empty list), the list, the loading shape, and a 404 for a call
 * that is not there.
 */
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const notFound = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
);
vi.mock("next/navigation", () => ({
  notFound,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

const actions = vi.hoisted(() => ({
  listAtlasCalls: vi.fn(),
  getAtlasCall: vi.fn(),
  deleteAtlasCall: vi.fn(),
}));
vi.mock("@/actions/atlas-calls", () => actions);

const { default: CallsPage } = await import("./page");
const { default: CallPage } = await import("./[id]/page");
const { default: CallsLoading } = await import("./loading");

const fail = (code: string, message: string) => ({ ok: false, error: { code, message } });
const CALL = "33333333-3333-4333-8333-333333333333";

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllEnvs());

describe("/atlas/chamadas", () => {
  it("a failed read shows the error and a retry, not the empty state", async () => {
    actions.listAtlasCalls.mockResolvedValue(
      fail("internal_error", "Não foi possível ler as chamadas."),
    );
    render(await CallsPage());
    expect(screen.getByRole("heading", { level: 1, name: "Chamadas" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Tentar de novo" })).toHaveAttribute(
      "href",
      "/atlas/chamadas",
    );
    expect(screen.queryByText("Ainda não há chamadas.")).toBeNull();
  });

  it("renders the empty list", async () => {
    vi.stubEnv("GEMINI_VOICE_API_KEY", "k");
    actions.listAtlasCalls.mockResolvedValue({ ok: true, calls: [], truncated: false });
    render(await CallsPage());
    expect(screen.getByText("Ainda não há chamadas.")).toBeInTheDocument();
    expect(screen.getByText(/Usa «Ligar» no Atlas/)).toBeInTheDocument();
  });

  it("an empty list without a voice key says what to set instead of pointing at a button", async () => {
    vi.stubEnv("GEMINI_VOICE_API_KEY", "");
    actions.listAtlasCalls.mockResolvedValue({ ok: true, calls: [], truncated: false });
    render(await CallsPage());
    expect(screen.getByText(/define GEMINI_VOICE_API_KEY/)).toBeInTheDocument();
    expect(screen.queryByText(/Usa «Ligar» no Atlas/)).toBeNull();
  });

  it("has a loading shape in pt-PT", () => {
    render(<CallsLoading />);
    expect(screen.getAllByRole("status")[0]).toHaveTextContent("A carregar as chamadas");
  });

  it("a call that is not there is a 404", async () => {
    actions.getAtlasCall.mockResolvedValue(fail("not_found", "Chamada não encontrada."));
    await expect(CallPage({ params: Promise.resolve({ id: CALL }) })).rejects.toThrow(
      "NEXT_NOT_FOUND",
    );
    expect(notFound).toHaveBeenCalled();
  });

  it("a failed call read shows the error with a retry to the same call", async () => {
    actions.getAtlasCall.mockResolvedValue(
      fail("internal_error", "Não foi possível ler esta chamada."),
    );
    render(await CallPage({ params: Promise.resolve({ id: CALL }) }));
    expect(screen.getByRole("link", { name: "Tentar de novo" })).toHaveAttribute(
      "href",
      `/atlas/chamadas/${CALL}`,
    );
  });
});
