/**
 * The guest page's four states, rendered in jsdom against the in-memory
 * repository. The page is an async server component, so the test awaits it and
 * renders the resulting element.
 */
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hashShareToken } from "@/lib/crypto/hash";
import { generateShareToken } from "@/lib/crypto/tokens";
import { createRateLimiter } from "@/lib/ratelimit";
import {
  createMemoryShareRepository,
  makeProjectNote,
  makeShareLink,
  makeShareTask,
} from "@/lib/share/memory-repository";
import type { ShareDeps } from "@/lib/share/service";

const state = vi.hoisted(() => ({ deps: null as ShareDeps | null }));
const notFound = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
);

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": "198.51.100.77" }),
}));
vi.mock("next/navigation", () => ({ notFound }));
vi.mock("@/lib/share/deps", () => ({
  createShareDeps: (): ShareDeps => {
    if (!state.deps) throw new Error("test deps not set");
    return state.deps;
  },
}));

const { default: SharePage, metadata } = await import("./page");

const PEPPER = "page-test-pepper";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const TOKEN = generateShareToken();

function setup(
  link = makeShareLink({ scope: "project", project_id: PROJECT, label: "Obra da praia" }),
  tasks = [makeShareTask({ project_id: PROJECT, title: "Medir a sala", priority: "urgent" })],
  /** `project_notes` the page shows when the link carries `can_notes`. */
  notes: ReturnType<typeof makeProjectNote>[] = [],
) {
  state.deps = {
    repo: createMemoryShareRepository({
      links: [{ link, token_hash: hashShareToken(TOKEN, PEPPER) }],
      tasks,
      projects: [{ id: PROJECT, name: "Fennimoor Ferries" }],
      notes,
    }),
    pepper: PEPPER,
    now: () => new Date("2026-09-16T10:00:00.000Z"),
    limiter: createRateLimiter(),
  };
  return link;
}

async function renderPage(token = TOKEN) {
  render(await SharePage({ params: Promise.resolve({ token }) }));
}

beforeEach(() => {
  notFound.mockClear();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("share page metadata", () => {
  it("is noindex and no-referrer (docs/00 §6)", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(metadata.referrer).toBe("no-referrer");
  });
});

describe("share page", () => {
  it("renders the label, the project and the tasks in pt-PT", async () => {
    setup();
    await renderPage();

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Obra da praia");
    expect(screen.getByText("Projeto: Fennimoor Ferries")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Medir a sala");
    expect(screen.getByRole("button", { name: "Concluir" })).toBeEnabled();
  });

  it("a long unbroken title wraps instead of pushing the page sideways", async () => {
    const title = `Medir${"x".repeat(120)}`;
    setup(undefined, [makeShareTask({ project_id: PROJECT, title })]);
    await renderPage();

    expect(screen.getByRole("heading", { level: 2 })).toHaveClass("wrap-anywhere");
    // Everything else on the page (label, descriptions, notes) inherits a break inside a word.
    expect(screen.getByRole("main")).toHaveClass("wrap-break-word");
  });

  it("markdown on the guest page reads in the kit's type, not tracked capitals", async () => {
    setup(undefined, [
      makeShareTask({
        project_id: PROJECT,
        title: "Medir",
        description_md: "## Contexto\n\nTexto.",
      }),
    ]);
    await renderPage();

    expect(screen.getByRole("main")).toHaveClass("torrelume-md");
    expect(screen.getByRole("main").querySelector('[data-testid="markdown"] h4')).toHaveTextContent(
      "Contexto",
    );
  });

  it("once a task is done its passed deadline is no longer 'Atrasada'", async () => {
    const { GuestTaskRow } = await import("./GuestTaskRow");
    const task = makeShareTask({ project_id: PROJECT, title: "Medir a sala" });
    const row = (status: "todo" | "done") => (
      <GuestTaskRow
        token={TOKEN}
        task={{ ...task, status }}
        canComplete
        deadlineLabel="10 set 2026, 10:00"
        overdue
        priorityLabel="Média"
      />
    );

    const open = render(row("todo"));
    expect(screen.getByText(/Atrasada desde/)).toHaveClass("text-terracotta");
    open.unmount();

    render(row("done"));
    expect(screen.queryByText(/Atrasada desde/)).not.toBeInTheDocument();
    expect(screen.getByText("Prazo 10 set 2026, 10:00")).not.toHaveClass("text-terracotta");
  });

  it("disables the button on a read-only link", async () => {
    setup(makeShareLink({ scope: "project", project_id: PROJECT, can_complete: false }));
    await renderPage();

    expect(screen.getByRole("button", { name: "Concluir" })).toBeDisabled();
    expect(screen.getByText(/apenas para consulta/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Adicionar nota" })).not.toBeInTheDocument();
  });

  it("shows the empty state when nothing is pending", async () => {
    setup(makeShareLink({ scope: "project", project_id: PROJECT }), []);
    await renderPage();

    expect(screen.getByTestId("guest-empty")).toHaveTextContent("Não há tarefas pendentes");
  });

  it("calls notFound() for an unknown token", async () => {
    setup();
    await expect(renderPage(generateShareToken())).rejects.toThrow("NEXT_NOT_FOUND");
    expect(notFound).toHaveBeenCalled();
  });

  /**
   * A revoked or expired link is gone, not a 200 page. Both call `notFound()`
   * (a real 404), like an unknown token; `share/not-found.tsx` carries the copy.
   */
  it("calls notFound() for a revoked link", async () => {
    setup(
      makeShareLink({ scope: "project", project_id: PROJECT, revoked_at: "2026-09-01T00:00:00Z" }),
    );

    await expect(renderPage()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(notFound).toHaveBeenCalled();
  });

  it("calls notFound() for an expired link", async () => {
    setup(
      makeShareLink({ scope: "project", project_id: PROJECT, expires_at: "2026-09-15T00:00:00Z" }),
    );

    await expect(renderPage()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(notFound).toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------------------- */
/* Notes on the guest page                                           */
/* -------------------------------------------------------------------------- */

describe("share page — notes", () => {
  it("shows the notes section, the project's notes and a composer for a can_notes link", async () => {
    setup(
      makeShareLink({ scope: "project", project_id: PROJECT, can_notes: true }),
      [makeShareTask({ project_id: PROJECT, title: "Medir a sala" })],
      [
        makeProjectNote({
          project_id: PROJECT,
          body_md: "Cliente prefere carvalho.",
          category: "decision",
          tags: ["material"],
          created_at: "2026-09-16T09:00:00.000Z",
          updated_at: "2026-09-16T09:00:00.000Z",
        }),
      ],
    );
    await renderPage();

    const section = screen.getByTestId("guest-notes");
    expect(section).toHaveTextContent("Notas");
    expect(screen.getAllByTestId("guest-note")).toHaveLength(1);
    expect(screen.getByTestId("guest-note")).toHaveTextContent("Cliente prefere carvalho.");
    expect(screen.getByTestId("guest-note")).toHaveTextContent("Decisão");
    expect(screen.getByTestId("guest-note")).toHaveTextContent("#material");
    expect(screen.getByTestId("guest-note-submit")).toBeInTheDocument();
  });

  it("hides the whole notes section on a link without the grant", async () => {
    setup(
      makeShareLink({ scope: "project", project_id: PROJECT, can_notes: false }),
      [makeShareTask({ project_id: PROJECT })],
      [makeProjectNote({ project_id: PROJECT, body_md: "Nota privada." })],
    );
    await renderPage();

    expect(screen.queryByTestId("guest-notes")).not.toBeInTheDocument();
    expect(screen.queryByText("Nota privada.")).not.toBeInTheDocument();
  });

  it("says how long a three-hour link still has", async () => {
    setup(
      makeShareLink({
        scope: "project",
        project_id: PROJECT,
        can_notes: true,
        // The deps clock is 10:00; this link dies at 12:30.
        expires_at: "2026-09-16T12:30:00.000Z",
      }),
    );
    await renderPage();

    expect(screen.getByTestId("guest-expiry")).toHaveTextContent("expira em 2 h 30 min");
  });
});
