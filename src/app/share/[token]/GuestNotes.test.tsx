/**
 * The guest page's own name, the `Tu` chip and the edit/delete controls it unlocks.
 *
 * `GuestNotes` talks to the world only through `fetch`, so every case here stubs `global.fetch`
 * (the same pattern `src/actions/links.test.ts` uses) rather than mocking a Server Action.
 */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ShareNote } from "@/lib/contracts";

import { GuestNotes, visibleNoteCount } from "./GuestNotes";

const TOKEN = "guest-notes-test-token";
const NOW = new Date("2026-09-16T10:00:00.000Z").getTime();
const AUTHOR_KEY = "torrelume.share.author";

function makeNote(overrides: Partial<ShareNote> = {}): ShareNote {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    body_md: "Nota inicial",
    category: "note",
    tags: [],
    author_kind: "guest",
    author: null,
    mine: false,
    created_at: "2026-09-16T09:00:00.000Z",
    updated_at: "2026-09-16T09:00:00.000Z",
    ...overrides,
  };
}

function headerValue(init: RequestInit | undefined, name: string): string | undefined {
  const headers = init?.headers;
  if (headers === undefined) return undefined;
  return (headers as Record<string, string>)[name];
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("GuestNotes — ownership display", () => {
  it("shows a Tu chip and edit/delete only on the caller's own notes", () => {
    render(
      <GuestNotes
        token={TOKEN}
        now={NOW}
        notes={[
          makeNote({ id: "mine", mine: true, author: "Maria" }),
          makeNote({ id: "theirs", mine: false, author: "Alex" }),
        ]}
      />,
    );

    const items = screen.getAllByTestId("guest-note");
    const own = within(items[0] as HTMLElement);
    expect(own.getByTestId("guest-note-mine")).toHaveTextContent("Tu");
    expect(own.getByTestId("guest-note-edit")).toBeInTheDocument();
    expect(own.getByTestId("guest-note-delete")).toBeInTheDocument();

    const theirs = within(items[1] as HTMLElement);
    expect(theirs.queryByTestId("guest-note-mine")).not.toBeInTheDocument();
    expect(theirs.queryByTestId("guest-note-edit")).not.toBeInTheDocument();
    expect(theirs.queryByTestId("guest-note-delete")).not.toBeInTheDocument();
    expect(items[1]).toHaveTextContent("Alex");
  });

  it("shows 'Anónimo' for a note with no author", () => {
    render(<GuestNotes token={TOKEN} now={NOW} notes={[makeNote({ author: null })]} />);
    expect(screen.getByTestId("guest-note")).toHaveTextContent("anónimo");
  });
});

describe("GuestNotes — the name box", () => {
  it("sends the typed name as author on create and remembers it in localStorage", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => makeNote({ id: "new", body_md: "Olá", mine: true, author: "Maria" }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    render(<GuestNotes token={TOKEN} now={NOW} notes={[]} />);

    await user.type(screen.getByTestId("guest-note-author"), "Maria");
    await user.type(screen.getByLabelText("Nova nota"), "Olá");
    await user.click(screen.getByTestId("guest-note-submit"));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as { author?: string };
    expect(body.author).toBe("Maria");

    expect(window.localStorage.getItem(AUTHOR_KEY)).toBe("Maria");
    expect(await screen.findByText("Olá")).toBeInTheDocument();
  });

  it("omits author entirely when the name box is left empty", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => makeNote({ id: "anon", body_md: "Sem nome" }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    render(<GuestNotes token={TOKEN} now={NOW} notes={[]} />);
    await user.type(screen.getByLabelText("Nova nota"), "Sem nome");
    await user.click(screen.getByTestId("guest-note-submit"));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as { author?: string };
    expect(body).not.toHaveProperty("author");
  });

  it("refetches with X-Author once a stored name is found on mount, replacing the SSR list", async () => {
    window.localStorage.setItem(AUTHOR_KEY, "Maria");
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ notes: [makeNote({ id: "refetched", mine: true, author: "Maria" })] }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    render(
      <GuestNotes
        token={TOKEN}
        now={NOW}
        notes={[makeNote({ id: "stale-anonymous", body_md: "versão anónima" })]}
      />,
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain(`/api/share/${TOKEN}/notes`);
    expect(headerValue(init, "x-author")).toBe("Maria");

    expect(await screen.findByTestId("guest-note")).toHaveTextContent("Nota inicial");
    expect(screen.queryByText("versão anónima")).not.toBeInTheDocument();
  });

  it("does not refetch when this browser has no stored name", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    render(<GuestNotes token={TOKEN} now={NOW} notes={[makeNote()]} />);

    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("GuestNotes — edit and delete", () => {
  it("edits and deletes only its own note, sending X-Author on both", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(AUTHOR_KEY, "Maria");

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        return {
          ok: true,
          json: async () => makeNote({ id: "a", mine: true, author: "Maria", body_md: "Editada" }),
        };
      }
      if (init?.method === "DELETE") {
        return { ok: true, json: async () => ({ ok: true }) };
      }
      // The mount-time GET refetch under the stored identity.
      return {
        ok: true,
        json: async () => ({ notes: [makeNote({ id: "a", mine: true, author: "Maria" })] }),
      };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <GuestNotes
        token={TOKEN}
        now={NOW}
        notes={[makeNote({ id: "a", mine: true, author: "Maria" })]}
      />,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    await user.click(screen.getByTestId("guest-note-edit"));
    await user.clear(screen.getByLabelText("Editar nota"));
    await user.type(screen.getByLabelText("Editar nota"), "Editada");
    await user.click(screen.getByTestId("guest-note-save"));

    await waitFor(() => expect(screen.getByTestId("guest-note")).toHaveTextContent("Editada"));
    const patchCall = fetchMock.mock.calls.find(([, init]) => init?.method === "PATCH");
    expect(patchCall).toBeDefined();
    expect(headerValue(patchCall?.[1], "x-author")).toBe("Maria");

    await user.click(screen.getByTestId("guest-note-delete"));
    await user.click(screen.getByTestId("guest-note-delete-confirm"));

    await waitFor(() => expect(screen.queryByTestId("guest-note")).not.toBeInTheDocument());
    const deleteCall = fetchMock.mock.calls.find(([, init]) => init?.method === "DELETE");
    expect(deleteCall).toBeDefined();
    expect(headerValue(deleteCall?.[1], "x-author")).toBe("Maria");
  });
});

describe("GuestNotes — a long list", () => {
  it("draws the newest notes first and the rest on request", async () => {
    const notes = Array.from({ length: 45 }, (_, index) =>
      makeNote({ id: `n${index}`, body_md: `nota ${index}` }),
    );
    render(<GuestNotes token={TOKEN} now={NOW} notes={notes} />);
    expect(screen.getAllByTestId("guest-note")).toHaveLength(30);
    expect(screen.getByText("nota 0")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Mostrar notas mais antigas (15)" }));
    expect(screen.getAllByTestId("guest-note")).toHaveLength(45);
    expect(screen.queryByRole("button", { name: /mais antigas/ })).not.toBeInTheDocument();
  });

  it("counts characters too, so 200 huge notes never render in one request", () => {
    const huge = Array.from({ length: 200 }, (_, index) =>
      makeNote({ id: `h${index}`, body_md: "x".repeat(20_000) }),
    );
    expect(visibleNoteCount(huge, 1)).toBe(5);
    expect(visibleNoteCount([makeNote({ body_md: "x".repeat(150_000) })], 1)).toBe(1);
    expect(visibleNoteCount([], 1)).toBe(0);
  });
});
